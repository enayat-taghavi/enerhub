"""
ورود مشترک با کد پیامکی.

- کد ۶ رقمی، ۲ دقیقه اعتبار، حداکثر ۵ تلاش؛ فقط درهم HMAC آن (کلید سرور + نمک + موبایل) ذخیره می‌شود.
- سقف‌ها از روی ردیف‌های LoginCode در پایگاه داده شمرده می‌شوند (با راه‌اندازی دوباره‌ی سرور صفر نمی‌شوند):
  فاصله‌ی دو کد برای هر موبایل، سقف روزانه‌ی هر موبایل، هر IP و کل پیامک‌ها.
- پاسخ درخواست کد برای هر موبایلی یکسان است؛ معلوم نمی‌شود حسابی با آن موبایل هست یا نه.
- حساب در اولین ورود موفق ساخته می‌شود.
"""
import hashlib
import hmac
import ipaddress
import logging
import secrets
from dataclasses import dataclass
from datetime import timedelta

from django.conf import settings
from django.db import connection, transaction
from django.utils import timezone

from accounts.audit_utils import log_audit_event
from energy import conf

from .auth import open_session
from .models import LoginCode, SubscriberAccount
from .sms import CODE_DIGITS, SmsNotConfigured, SmsSendFailed, login_code_sender

logger = logging.getLogger(__name__)
DAY = timedelta(hours=24)
CODE_LENGTH = CODE_DIGITS


class LoginError(Exception):
    """خطای قابل نمایش به مشترک؛ http و code برای پاسخ API."""

    def __init__(self, code: str, message: str, http: int = 400, **extra):
        super().__init__(message)
        self.code, self.message, self.http, self.extra = code, message, http, extra

    def as_dict(self):
        return {'code': self.code, 'detail': self.message, **self.extra}


@dataclass
class CodeSent:
    expires_in: int
    resend_in: int


def _hash(salt: str, mobile: str, code: str) -> str:
    key = settings.SECRET_KEY.encode('utf-8')
    return hmac.new(key, f'{salt}:{mobile}:{code}'.encode('utf-8'), hashlib.sha256).hexdigest()


def _lock(key: str):
    """قفل تراکنشی PostgreSQL؛ درخواست‌های هم‌زمان با همان کلید پشت هم اجرا می‌شوند."""
    if connection.vendor == 'postgresql':
        with connection.cursor() as cursor:
            cursor.execute('SELECT pg_advisory_xact_lock(hashtext(%s))', [f'energy_portal:code:{key}'])


def network_of(ip: str | None) -> str | None:
    """IPv4 همان نشانی؛ IPv6 با بلوک /64 (هر مشترک IPv6 یک /64 کامل دارد و با چرخاندن نشانی از سقف رد نشود)."""
    if not ip:
        return None
    try:
        address = ipaddress.ip_address(ip)
    except ValueError:
        return None
    if address.version == 6:
        return str(ipaddress.ip_network(f'{address}/64', strict=False).network_address)
    return str(address)


def request_code(mobile: str, ip: str | None) -> CodeSent:
    now = timezone.now()
    ttl = int(conf.get('PORTAL_OTP_TTL_SECONDS'))
    resend = int(conf.get('PORTAL_OTP_RESEND_SECONDS'))
    try:
        sender = login_code_sender()
    except SmsNotConfigured as exc:
        logger.error('energy_portal: login SMS not configured (%s)', exc)
        raise LoginError('SMS_UNAVAILABLE', 'ارسال پیامک فعلاً ممکن نیست؛ کمی بعد دوباره تلاش کنید.', http=503)
    code = sender.make_code()
    if not code or not code.isdigit() or len(code) != CODE_LENGTH:
        raise LoginError('SMS_UNAVAILABLE', 'ارسال پیامک فعلاً ممکن نیست؛ کمی بعد دوباره تلاش کنید.', http=503)

    ip = network_of(ip)
    with transaction.atomic():
        # ترتیب ثابت قفل‌ها (موبایل، سپس شبکه) بن‌بست نمی‌سازد؛ سقف روزانه‌ی شبکه هم با هم‌زمانی دور زده نمی‌شود
        _lock(mobile)
        if ip:
            _lock(f'ip:{ip}')
        last =LoginCode.objects.filter(mobile=mobile).order_by('-created_at').values_list('created_at', flat=True).first()
        if last is not None and (now - last).total_seconds() < resend:
            wait = int(resend - (now - last).total_seconds()) + 1
            raise LoginError('WAIT', 'کد تازه کمی بعد قابل درخواست است.', http=429, retry_after=wait)
        since = now - DAY
        if LoginCode.objects.filter(mobile=mobile, created_at__gte=since).count() >= int(
                conf.get('PORTAL_OTP_DAILY_PER_MOBILE')):
            raise LoginError('MOBILE_DAILY_LIMIT', 'سقف درخواست کد برای این موبایل امروز پر شده است.', http=429)
        if ip and LoginCode.objects.filter(ip=ip, created_at__gte=since).count() >= int(
                conf.get('PORTAL_OTP_DAILY_PER_IP')):
            raise LoginError('IP_DAILY_LIMIT', 'سقف درخواست کد از این شبکه امروز پر شده است.', http=429)
        if LoginCode.objects.filter(created_at__gte=since).count() >= int(conf.get('PORTAL_OTP_DAILY_TOTAL')):
            logger.error('energy_portal: daily total SMS cap reached')
            raise LoginError('SMS_UNAVAILABLE', 'ارسال پیامک فعلاً ممکن نیست؛ کمی بعد دوباره تلاش کنید.', http=503)
        salt = secrets.token_hex(16)
        row = LoginCode.objects.create(mobile=mobile, code_hash=_hash(salt, mobile, code), salt=salt, ip=ip,
                                       created_at=now, expires_at=now + timedelta(seconds=ttl))
    try:
        sender.send_login_code(mobile, code)
    except SmsSendFailed:
        LoginCode.objects.filter(pk=row.pk).update(expires_at=now)    # کد نرسیده پذیرفته نمی‌شود
        logger.error('energy_portal: login SMS send failed (sender=%s)', getattr(sender, 'name', '?'))
        raise LoginError('SMS_FAILED', 'ارسال پیامک ناموفق بود؛ کمی بعد دوباره تلاش کنید.', http=502)
    return CodeSent(expires_in=ttl, resend_in=resend)


def verify_code(mobile: str, code: str, ip: str | None, user_agent: str = ''):
    """کد درست ⇒ (توکن، نشست، حساب). کد نادرست شمار تلاش را بالا می‌برد؛ پس از سقف، کد باطل است."""
    now = timezone.now()
    max_attempts = int(conf.get('PORTAL_OTP_MAX_ATTEMPTS'))
    error = None
    # خطا پس از پایان تراکنش پرتاب می‌شود تا شمار تلاشِ ذخیره‌شده با آن برنگردد
    with transaction.atomic():
        row = (LoginCode.objects.select_for_update()
               .filter(mobile=mobile, used_at__isnull=True, expires_at__gt=now)
               .order_by('-created_at').first())
        if row is None:
            error = LoginError('CODE_EXPIRED', 'کد منقضی شده یا درخواست نشده است؛ کد تازه بگیرید.')
        elif row.attempts >= max_attempts:
            error = LoginError('TOO_MANY_ATTEMPTS', 'تلاش‌ها تمام شد؛ کد تازه بگیرید.')
        else:
            row.attempts += 1
            if not hmac.compare_digest(row.code_hash, _hash(row.salt, mobile, code)):
                fields = ['attempts']
                if row.attempts >= max_attempts:
                    row.expires_at = now
                    fields.append('expires_at')
                row.save(update_fields=fields)
                left = max_attempts - row.attempts
                error = (LoginError('TOO_MANY_ATTEMPTS', 'تلاش‌ها تمام شد؛ کد تازه بگیرید.') if left <= 0
                         else LoginError('WRONG_CODE', 'کد نادرست است.', attempts_left=left))
            else:
                row.used_at = now
                row.save(update_fields=['attempts', 'used_at'])
                account, created = SubscriberAccount.objects.get_or_create(mobile=mobile,
                                                                           defaults={'created_at': now})
                if not account.is_active:
                    error = LoginError('ACCOUNT_DISABLED', 'این حساب غیرفعال است.', http=403)
                else:
                    SubscriberAccount.objects.filter(pk=account.pk).update(last_login_at=now)
                    token, session = open_session(account, user_agent)
    if error is not None:
        raise error
    log_audit_event('energy', 'CREATE', user=None, target_model='SubscriberAccount',
                    target_object_id=str(account.pk), target_repr=str(account), ip_address=ip,
                    details={'event': 'PORTAL_LOGIN', 'new_account': created})
    return token, session, account
