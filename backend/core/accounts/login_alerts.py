# -*- coding: utf-8 -*-
"""
اعلان‌های امنیتی ورود به خودِ کاربر (اعلان درون‌برنامه، وب‌سوکت و پوش).

- «ورود از دستگاه تازه»: هر مرورگر/برنامه یک شناسهٔ تصادفی پنهان دارد (`device_id`، در localStorage).
  لاگ فقط HMAC آن را نگه می‌دارد (`device_key`). دستگاه آشنا = ورود موفق قبلی همین کاربر با همین کلید.
  تا LEGACY_SIGNATURE_UNTIL ورودهای پیش از آمدن شناسه با نشانهٔ مرورگر/مدل سنجیده می‌شوند.
  «پایان نشست» از «دستگاه‌های من» آن کلید را ناآشنا می‌کند (`distrust_device_keys`)؛ ورود بعدی‌اش باز اعلان دارد.
- «اولین ورود»: نخستین ورود موفق یک حساب اعلان آرام دارد تا اگر کس دیگری زودتر وارد شده بود، صاحب حساب بفهمد.
- «قفل شدن ورود»: وقتی رمز نادرستِ پیاپی به سقف ضدنفوذ رسید؛ در هر دورهٔ قفل فقط یک اعلان.

هشدار ورود (دستگاه تازه و اولین ورود) روی خودِ دستگاهی که وارد شده دیده و پاک نمی‌شود؛ هشدار دستگاه تازه
فقط روی دستگاه‌هایی دیده و پاک می‌شود که پیش از آن ورود وارد شده بودند (`notification_access`).
"""
import hashlib
import hmac
import logging
import re
from datetime import date, timedelta

from django.conf import settings
from django.core.cache import cache
from django.utils import timezone

logger = logging.getLogger(__name__)

MY_DEVICES_URL = '/app/my-devices'
NOTIFICATION_TYPE = 'new_device_login'
FIRST_LOGIN_TYPE = 'first_login'
LOCKED_TYPE = 'login_locked'
PROTECTED_TYPES = (NOTIFICATION_TYPE, FIRST_LOGIN_TYPE)
SOURCE_MODEL = 'UserLoginLog'
DEVICE_ID_HEADER = 'HTTP_X_DEVICE_ID'
UNTRUSTED_FLAG = 'untrusted_at'
_HISTORY_LIMIT = 300
_DAILY_NEW_DEVICE_CAP = 20
_DAILY_WINDOW = timedelta(hours=24)
_DEVICE_ID_RE = re.compile(r'^[A-Za-z0-9_-]{16,64}$')
_DEVICE_KEY_RE = re.compile(r'^[0-9a-f]{40}$')
# after this day the old UA/model signature no longer counts (no-id clients = new device)
LEGACY_SIGNATURE_UNTIL = date(2027, 1, 17)

OPEN, READONLY, HIDDEN = 'open', 'readonly', 'hidden'


def clean_device_id(value) -> str:
    value = str(value or '').strip()
    return value if _DEVICE_ID_RE.match(value) else ''


def request_device_id(request) -> str:
    if request is None:
        return ''
    return clean_device_id(request.META.get(DEVICE_ID_HEADER))


def device_signature(user_agent, device_model) -> tuple:
    ua = re.sub(r'[\d._]+', '', (user_agent or '').lower())
    ua = re.sub(r'\s+', ' ', ua).strip()
    return ua, (device_model or '').strip().lower()


def device_key(device_id) -> str:
    """
    The raw id never reaches the database: logs keep only an HMAC of it, so anyone reading the login
    logs cannot copy a colleague's id and log in without an alert.
    """
    device_id = clean_device_id(device_id)
    if not device_id:
        return ''
    secret = str(getattr(settings, 'SECRET_KEY', '') or '').encode('utf-8')
    return hmac.new(secret, b'login-device:' + device_id.encode('ascii'), hashlib.sha256).hexdigest()[:40]


def login_metadata(device_id):
    key = device_key(device_id)
    return {'device_key': key} if key else None


def _log_device_key(metadata) -> str:
    value = (metadata or {}).get('device_key') if isinstance(metadata, dict) else ''
    value = str(value or '')
    return value if _DEVICE_KEY_RE.match(value) else ''


def _is_untrusted(metadata) -> bool:
    return isinstance(metadata, dict) and bool(metadata.get(UNTRUSTED_FLAG))


def distrust_device_keys(user, keys) -> int:
    """
    «پایان نشست» یک دستگاه: ورودهای موفق قبلی با همان کلید دیگر آن دستگاه را آشنا نمی‌کنند، پس ورود
    دوباره‌اش باز اعلان «ورود از دستگاه تازه» می‌دهد و تا آن ورود هشدارها را نمی‌بندد. ورودهای بی‌کلید
    (کلاینت قدیمی، دورهٔ گذار) نشانه‌گذاری نمی‌شوند. خطا هرگز پایان نشست را نمی‌شکند.
    """
    keys = {k for k in (keys or ()) if _DEVICE_KEY_RE.match(str(k or ''))}
    if not keys:
        return 0
    try:
        from .models import UserLoginLog
        stamp = timezone.now().isoformat()
        marked = 0
        for log in (UserLoginLog.objects.filter(user=user, status='SUCCESS', metadata__device_key__in=keys)
                    .only('pk', 'metadata')):
            if _is_untrusted(log.metadata):
                continue
            log.metadata = {**log.metadata, UNTRUSTED_FLAG: stamp}
            log.save(update_fields=['metadata'])
            marked += 1
        return marked
    except Exception:
        logger.exception('[login_alerts] distrust failed (user=%s)', getattr(user, 'pk', None))
        return 0


def legacy_signature_allowed() -> bool:
    until = getattr(settings, 'LOGIN_ALERT_LEGACY_UNTIL', LEGACY_SIGNATURE_UNTIL)
    if isinstance(until, str):
        try:
            until = date.fromisoformat(until.strip())
        except ValueError:
            until = LEGACY_SIGNATURE_UNTIL
    if not isinstance(until, date):
        until = LEGACY_SIGNATURE_UNTIL
    return timezone.localdate() <= until


def is_known_device(history, *, key, user_agent, device_model, legacy_allowed=None) -> bool:
    """history: [(user_agent, device_model, metadata)] از ورودهای موفق قبلی؛ key = device_key()."""
    if key:
        same_key = [meta for _, _, meta in history if _log_device_key(meta) == key]
        if any(not _is_untrusted(meta) for meta in same_key):
            return True
        if same_key:
            # نشست این دستگاه را کاربر بسته بود (distrust_device_keys): باز تازه است، نشانهٔ قدیمی هم نجاتش نمی‌دهد
            return False
    if legacy_allowed is None:
        legacy_allowed = legacy_signature_allowed()
    if not legacy_allowed:
        return False
    # دورهٔ گذار (تا LEGACY_SIGNATURE_UNTIL): فقط ورودهای پیش از شناسه با نشانهٔ مرورگر/مدل
    signature = device_signature(user_agent, device_model)
    with_key = {device_signature(ua, dm) for ua, dm, meta in history if _log_device_key(meta)}
    without_key = {device_signature(ua, dm) for ua, dm, meta in history if not _log_device_key(meta)}
    if not key:
        return signature in without_key
    return signature in without_key and signature not in with_key


def _device_text(device_model, ip_address) -> str:
    label = (device_model or '').strip()[:80] or 'دستگاه ناشناخته'
    where = f' (نشانی {ip_address})' if ip_address else ''
    return f'«{label}»{where}'


def notify_login(user, *, login_log, user_agent, device_model, ip_address, device_id) -> str:
    """
    پس از ثبت لاگ ورود موفقِ فعلی صدا زده می‌شود. خروجی نوع اعلانِ فرستاده‌شده یا ''.
    خطا هرگز ورود را نمی‌شکند. پیام زنده (وب‌سوکت/پوش) به دستگاهِ واردشده نمی‌رسد: هنوز پاسخ ورود را
    نگرفته، پس نه وب‌سوکتی وصل کرده و نه توکن پوشی برای این کاربر ثبت کرده است.
    """
    try:
        from .models import UserLoginLog
        from notifications.services import notify_users
        history_qs = UserLoginLog.objects.filter(user=user, status='SUCCESS')
        if login_log is not None:
            history_qs = history_qs.exclude(pk=login_log.pk)
        history = list(
            history_qs.order_by('-created_at')
            .values_list('user_agent', 'device_model', 'metadata')[:_HISTORY_LIMIT]
        )
        device = _device_text(device_model, ip_address)
        if not history:
            kind = FIRST_LOGIN_TYPE
            title = 'اولین ورود به حساب'
            message = f'اولین ورود به حساب شما از {device} ثبت شد. اگر شما نبودید، رمز خود را عوض کنید.'
        elif is_known_device(history, key=device_key(device_id), user_agent=user_agent,
                             device_model=device_model):
            return ''
        else:
            kind = NOTIFICATION_TYPE
            title = 'ورود از دستگاه تازه'
            message = f'با حساب شما از {device} وارد شدند. اگر شما نبودید، رمز خود را عوض کنید.'
            from notifications.models import Notification
            recent = Notification.objects.filter(
                recipient=user, notification_type=NOTIFICATION_TYPE,
                created_at__gte=timezone.now() - _DAILY_WINDOW,
            ).count()
            if recent >= _DAILY_NEW_DEVICE_CAP:
                # سیل ورود با شناسه‌های تازه: لاگ می‌ماند، ولی اعلان و پوش بیشتری ساخته نمی‌شود
                return ''
        notify_users(
            [user.id],
            title=title,
            message=message,
            notification_type=kind,
            target_model=SOURCE_MODEL if login_log is not None else '',
            target_id=login_log.pk if login_log is not None else '',
            url=MY_DEVICES_URL,
        )
        return kind
    except Exception:
        logger.exception('[login_alerts] login notification failed (user=%s)', getattr(user, 'pk', None))
        return ''


def notify_if_locked(user, *, ip_address) -> bool:
    """
    پس از ثبت هر ورود ناموفقِ یک کاربر موجود: اگر رمز نادرستِ پس از آخرین ورود موفق در بازهٔ قفل
    به سقف ضدنفوذ رسیده باشد، یک اعلان (در هر بازهٔ قفل فقط یکی).
    """
    if user is None or not getattr(user, 'is_active', False):
        return False
    try:
        from .models import UserLoginLog
        from notifications.models import Notification
        from notifications.services import notify_users
        cooloff = getattr(settings, 'AXES_COOLOFF_TIME', None)
        limit = int(getattr(settings, 'AXES_FAILURE_LIMIT', 5) or 5)
        if not cooloff:
            return False
        since = timezone.now() - cooloff
        last_success = (UserLoginLog.objects.filter(user=user, status='SUCCESS')
                        .order_by('-created_at').values_list('created_at', flat=True).first())
        if last_success and last_success > since:
            since = last_success
        failures = UserLoginLog.objects.filter(
            # only real password checks; attempts refused while locked never reach the password
            user=user, status='FAILED_CREDENTIALS', created_at__gt=since,
        ).count()
        if failures < limit:
            return False
        if Notification.objects.filter(recipient=user, notification_type=LOCKED_TYPE,
                                       created_at__gte=timezone.now() - cooloff).exists():
            return False
        # درخواست‌های هم‌زمان: فقط اولی کلید را می‌گیرد (پاک کردن اعلان هم قفل بعدی را زودتر باز نمی‌کند)
        if not cache.add(f'login_locked_notice:{user.pk}', 1, timeout=int(cooloff.total_seconds())):
            return False
        minutes = max(1, int(cooloff.total_seconds() // 60))
        where = f' از نشانی {ip_address}' if ip_address else ''
        notify_users(
            [user.id],
            title='تلاش ناموفق برای ورود',
            message=(f'چند بار پشت سر هم رمز نادرست برای حساب شما زده شد{where} و ورود برای {minutes} دقیقه '
                     'بسته شد. اگر شما نبودید، رمز خود را عوض کنید.'),
            notification_type=LOCKED_TYPE,
            url=MY_DEVICES_URL,
        )
        return True
    except Exception:
        logger.exception('[login_alerts] lockout notification failed (user=%s)', getattr(user, 'pk', None))
        return False


def notification_access(user, device_id, notifications=None) -> dict:
    """
    {notification_id: READONLY | HIDDEN} برای هشدارهای ورودِ این کاربر نسبت به دستگاه درخواست‌دهنده.
    نبودن یک شناسه در خروجی یعنی OPEN (فقط خوانده‌کردن؛ پاک کردنِ هشدار ورود همیشه بسته است).
    - دستگاهی که خودِ آن ورود بود: پنهان.
    - بی شناسه، یا شناسه‌ای که هیچ ورود موفق ثبت‌شده‌ای ندارد (کلاینت قدیمی، دستگاهی که پیش از آمدن شناسه
      وارد شده و هنوز با توکن قدیمی کار می‌کند، یا شناسهٔ ساختگی): دیدنی ولی بسته‌نشدنی.
    - دستگاه تازه: دستگاهی که اولین ورودش پس از آن ورود بود، پنهان؛ دستگاه‌های پیشین می‌بینند و می‌بندند.
    - اولین ورود: هر دستگاهی که ورود موفق ثبت‌شده دارد می‌بیند و می‌بندد.
    همهٔ هشدارهای کاربر سنجیده می‌شوند (بی سقف)، تا سیل ورود هشدارهای قدیمی را باز نکند.
    """
    from .models import UserLoginLog
    from notifications.models import Notification
    if notifications is None:
        notifications = list(
            Notification.objects.filter(recipient=user, notification_type__in=PROTECTED_TYPES,
                                        target_model=SOURCE_MODEL)
            .only('id', 'notification_type', 'target_model', 'target_id')
        )
    notifications = [n for n in notifications
                     if n.notification_type in PROTECTED_TYPES and n.target_model == SOURCE_MODEL
                     and str(n.target_id or '').isdigit()]
    if not notifications:
        return {}
    logs = {
        log.pk: log for log in UserLoginLog.objects.filter(
            user=user, pk__in={int(n.target_id) for n in notifications}
        ).only('pk', 'metadata', 'created_at')
    }
    key = device_key(device_id)
    first_seen = None
    if key:
        # ورودهای ناآشناشده (پایان نشست) حساب نیستند: آن دستگاه تا ورود دوباره هیچ هشداری را نمی‌بندد
        first_seen = (UserLoginLog.objects.filter(user=user, status='SUCCESS', metadata__device_key=key)
                      .exclude(metadata__has_key=UNTRUSTED_FLAG)
                      .order_by('created_at').values_list('created_at', flat=True).first())
    access = {}
    for n in notifications:
        log = logs.get(int(n.target_id))
        if log is None:
            continue
        if key and _log_device_key(log.metadata) == key:
            access[n.id] = HIDDEN
        elif first_seen is None:
            access[n.id] = READONLY
        elif n.notification_type == NOTIFICATION_TYPE and first_seen >= log.created_at:
            access[n.id] = HIDDEN
    return access


def is_protected_alert(notification) -> bool:
    return (notification.notification_type in PROTECTED_TYPES and notification.target_model == SOURCE_MODEL
            and str(notification.target_id or '').isdigit())
