"""
منطق ثبت اشتراک در کاروران برای یک شرکت؛ پنل کارکنان (و بعداً پرتال مشترکین) فقط از این‌جا استفاده می‌کنند.

هر تماس کاروران از _call می‌گذرد که آن را بدون داده‌ی محرمانه در KarvarCallLog ثبت می‌کند.
وضعیت محلی درخواست همیشه از پاسخ کاروران پیروی می‌کند؛ هیچ ردیفی حذف نمی‌شود.
"""
import time
from datetime import datetime, timedelta, timezone as dt_timezone

from django.db import IntegrityError, transaction
from django.db.models import F, Q
from django.utils import timezone

from . import conf
from .karvar import KarvarError, build_client
from .karvar.normalize import normalize_keyno, province_code
from .models import EnrollmentRequest, KarvarAccount, KarvarCallLog, Subscription

REQUEST_LIFETIME = timedelta(days=3)
MAX_ATTEMPTS = 5
MAX_SMS = 5
RESEND_GAP_SECONDS = 120
RECONCILE_DAYS = 30


def _encrypt(value):
    from settings_core.google_drive_client import encrypt_secret
    return encrypt_secret(value)


def _decrypt(value):
    from settings_core.google_drive_client import decrypt_secret
    return decrypt_secret(value)


# ---------------------------------------------------------------- حساب

def save_account(company, user, username: str, password: str = '', is_active: bool = True) -> KarvarAccount:
    """ثبت یا ویرایش حساب کاروران؛ رمز خالی یعنی «رمز قبلی بماند»."""
    account, _created = KarvarAccount.objects.get_or_create(company=company, defaults={'username': username})
    account.username = username
    account.is_active = is_active
    if password:
        account.password_encrypted = _encrypt(password)
    account.updated_by = user
    account.save()
    return account


def get_account(company_id) -> KarvarAccount:
    account = KarvarAccount.objects.filter(company_id=company_id, is_active=True).first()
    if account is None or not account.password_encrypted:
        raise KarvarError('NOT_CONFIGURED')
    return account


def _client(account: KarvarAccount):
    password = _decrypt(account.password_encrypted)
    if not password:
        raise KarvarError('NOT_CONFIGURED')
    return build_client(account.username, password, cache_key=f'acc{account.pk}')


def _call(account, user, method: str, keyno: str, func, *args, **kwargs):
    started = time.monotonic()
    log = KarvarCallLog(company_id=account.company_id, user=user if getattr(user, 'pk', None) else None,
                        method=method, keyno=keyno or '')
    try:
        result = func(*args, **kwargs)
        log.ok, log.http_status = True, 200
        return result
    except KarvarError as exc:
        log.http_status, log.error_code = exc.http_status or 0, exc.code
        raise
    finally:
        log.duration_ms = int((time.monotonic() - started) * 1000)
        log.save()


def test_account(account: KarvarAccount, user) -> KarvarAccount:
    """آزمون اتصال با متد ورود؛ نتیجه روی حساب می‌ماند. خطا را بالا نمی‌اندازد."""
    try:
        client = _client(account)
        _call(account, user, 'login', '', client.login)
        account.last_check_ok, account.last_error_code = True, ''
    except KarvarError as exc:
        account.last_check_ok, account.last_error_code = False, exc.code
    account.last_check_at = timezone.now()
    account.save(update_fields=['last_check_at', 'last_check_ok', 'last_error_code', 'updated_at'])
    return account


# ---------------------------------------------------------------- درخواست‌ها

def _expire_stale(subscription, now):
    """درخواست در انتظاری که مهلت سه‌روزه‌اش گذشته، منقضی می‌شود (تا یکتایی درخواست در انتظار نشکند)."""
    subscription.requests.filter(status=EnrollmentRequest.STATUS_PENDING, expires_at__lte=now).update(
        status=EnrollmentRequest.STATUS_EXPIRED, updated_at=now)


def _check_submit_allowed(company, user, keyno):
    """
    پیش از هر submit-key (که به مشترک واقعی پیامک می‌فرستد و اشتراک را سه روز قفل می‌کند):
    - درخواست در انتظارِ منقضی‌نشده‌ی همین شرکت برای همین اشتراک: بی‌تماس با کاروران رد می‌شود؛
    - سقف روزانه‌ی هر کاربر و هر شرکت (KARVAR_DAILY_USER_CAP، KARVAR_DAILY_COMPANY_CAP).
    """
    now = timezone.now()
    if EnrollmentRequest.objects.filter(company=company, subscription__keyno=keyno,
                                        status=EnrollmentRequest.STATUS_PENDING, expires_at__gt=now).exists():
        raise KarvarError('PENDING_REQUEST_EXISTS', 409)
    since = now - timedelta(days=1)
    recent = EnrollmentRequest.objects.filter(company=company, requested_at__gte=since)
    if recent.count() >= int(conf.get('KARVAR_DAILY_COMPANY_CAP')):
        raise KarvarError('DAILY_LIMIT_EXCEEDED', 429)
    if getattr(user, 'pk', None) and recent.filter(created_by=user).count() >= int(conf.get('KARVAR_DAILY_USER_CAP')):
        raise KarvarError('DAILY_LIMIT_EXCEEDED', 429)


def submit(company, user, keyno, mobile=None, channel='staff', on_created=None) -> EnrollmentRequest:
    """
    استعلام و ثبت اولیه (submit-key)؛ در موفقیت اشتراک و درخواست در انتظار ساخته یا به‌روز می‌شود.
    on_created(req) در همان تراکنش ساخت درخواست اجرا می‌شود (پرتال پیوند مالکیت را با آن می‌نویسد).
    """
    try:
        normalized = normalize_keyno(keyno)
    except ValueError:
        raise KarvarError('INVALID_KEYNO', 400) from None
    if not normalized:
        raise KarvarError('KEYNO_REQUIRED', 400)
    account = get_account(company.pk)
    _check_submit_allowed(company, user, normalized)
    client = _client(account)
    details = _call(account, user, 'submit-key', normalized, client.submit_key, normalized, mobile)

    now = timezone.now()
    with transaction.atomic():
        subscription, _ = Subscription.objects.select_for_update().get_or_create(
            company=company, keyno=normalized)
        subscription.province_code = province_code(normalized)
        # مقدار خالی کاروران داده‌ی ذخیره‌شده را پاک نمی‌کند
        for field, key, size in (('name', 'name', 200), ('city_name', 'cityName', 100), ('address', 'address', 0),
                                 ('usage_type', 'usageType', 20), ('mobile', 'mobile', 11)):
            value = str(details.get(key) or '').strip()
            if value:
                setattr(subscription, field, value[:size] if size else value)
        subscription.save()
        _expire_stale(subscription, now)
        # کاروران درخواست قبلی در انتظار را پذیرفته و جایگزین کرده است (منقضی یا باطل در سمت آن)
        subscription.requests.filter(status=EnrollmentRequest.STATUS_PENDING).update(
            status=EnrollmentRequest.STATUS_VOIDED, last_error_code='REPLACED', updated_at=now)
        try:
            req = EnrollmentRequest.objects.create(
                company=company, subscription=subscription, channel=channel,
                created_by=user if getattr(user, 'pk', None) else None,
                mobile=subscription.mobile, requested_at=now, expires_at=now + REQUEST_LIFETIME,
                last_sent_at=now, remaining_attempts=MAX_ATTEMPTS)
            if on_created is not None:
                on_created(req)
            return req
        except IntegrityError:
            raise KarvarError('REQUEST_STATE_CHANGED', 409) from None


def _update_if_pending(req: EnrollmentRequest, now, **fields) -> bool:
    """
    فقط درخواستی که هنوز در انتظار است تغییر می‌کند؛ درخواست تأییدشده (مثلاً با هم‌خوان‌سازی هم‌زمان) هرگز
    بازنویسی نمی‌شود. نسخه‌ی حافظه از پایگاه داده تازه می‌شود.
    """
    fields['updated_at'] = now
    changed = EnrollmentRequest.objects.filter(pk=req.pk, status=EnrollmentRequest.STATUS_PENDING).update(**fields)
    req.refresh_from_db()
    return bool(changed)


def _apply_terminal_error(req: EnrollmentRequest, exc: KarvarError, now):
    """وضعیت محلی را با خطای پایانی کاروران هم‌خوان می‌کند."""
    fields = {'last_error_code': exc.code}
    if exc.code == 'MAX_ATTEMPTS_EXCEEDED':
        fields.update(status=EnrollmentRequest.STATUS_VOIDED, remaining_attempts=0)
    elif exc.code == 'OTP_EXPIRED':
        fields['status'] = EnrollmentRequest.STATUS_EXPIRED
    elif exc.code == 'ALREADY_ACTIVE':
        # ۴۰۹: همین شرکت قبلاً فعال کرده؛ ۴۰۳: کارور دیگر
        if exc.http_status == 409:
            fields.update(status=EnrollmentRequest.STATUS_VERIFIED, verified_at=req.verified_at or now)
        else:
            fields['status'] = EnrollmentRequest.STATUS_VOIDED
    elif exc.code == 'REQUEST_NOT_FOUND':
        fields['status'] = (EnrollmentRequest.STATUS_EXPIRED if req.expires_at <= now
                            else EnrollmentRequest.STATUS_VOIDED)
    elif exc.code == 'INVALID_OTP' and exc.remaining_attempts is not None:
        fields['remaining_attempts'] = max(0, int(exc.remaining_attempts))
    _update_if_pending(req, now, **fields)


def _require_pending(req: EnrollmentRequest):
    if req.status != EnrollmentRequest.STATUS_PENDING:
        raise KarvarError('REQUEST_NOT_FOUND', 404)


def verify(req: EnrollmentRequest, user, otp) -> EnrollmentRequest:
    """تأیید کد (verify-otp). کد تأیید ذخیره یا ثبت نمی‌شود."""
    _require_pending(req)
    account = get_account(req.company_id)
    client = _client(account)
    keyno = req.subscription.keyno
    now = timezone.now()
    try:
        _call(account, user, 'verify-otp', keyno, client.verify_otp, keyno, otp)
    except KarvarError as exc:
        _apply_terminal_error(req, exc, now)
        raise
    _update_if_pending(req, now, status=EnrollmentRequest.STATUS_VERIFIED, verified_at=now, last_error_code='')
    return req


def resend(req: EnrollmentRequest, user) -> dict:
    """ارسال دوباره‌ی همان کد (resend-otp)؛ فاصله‌ی ۱۲۰ ثانیه و سقف ۵ پیامک پیش از تماس هم سنجیده می‌شود."""
    _require_pending(req)
    now = timezone.now()
    if req.resend_count + 1 >= MAX_SMS:
        raise KarvarError('RESEND_LIMIT_EXCEEDED', 429)
    waited = (now - req.last_sent_at).total_seconds()
    if waited < RESEND_GAP_SECONDS:
        raise KarvarError('RESEND_TOO_SOON', 429, retry_after=int(RESEND_GAP_SECONDS - waited) or 1)
    account = get_account(req.company_id)
    client = _client(account)
    keyno = req.subscription.keyno
    try:
        result = _call(account, user, 'resend-otp', keyno, client.resend_otp, keyno)
    except KarvarError as exc:
        _apply_terminal_error(req, exc, now)
        raise
    _update_if_pending(req, now, resend_count=F('resend_count') + 1, last_sent_at=now, last_error_code='')
    return result


# ---------------------------------------------------------------- هم‌خوان‌سازی (فقط خواندن از کاروران)

def _keynos(client, account, status: str) -> dict:
    """همه‌ی صفحه‌های key-list یک وضعیت: شماره اشتراک → AcceptTime."""
    out, page = {}, 1
    while True:
        data = _call(account, None, 'key-list', '', client.key_list, status, page, 500)
        for row in data.get('data') or []:
            out[str(row.get('KeyNo'))] = row.get('AcceptTime')
        pagination = data.get('pagination') or {}
        if not pagination.get('has_next_page') or page >= 200:
            return out
        page += 1


def sync_company(account: KarvarAccount) -> int:
    """
    وضعیت درخواست‌های شرکت را با key-list هم‌خوان می‌کند (فقط خواندن از کاروران)؛ شمار ردیف‌های تغییرکرده.
    - آخرین درخواست هر اشتراک (در انتظار، یا منقضی/باطل در ۳۰ روز اخیر) اگر در فهرست تأییدشده‌ها باشد تأیید می‌شود؛
      تأییدی که بیرون از این درخواست در کاروران ثبت شده از دست نمی‌رود.
    - درخواست در انتظاری که در کاروران دیگر در انتظار نیست و مهلتش گذشته منقضی می‌شود.
    هر نوشتن شرطی است تا تغییر هم‌زمان (تأیید کارمند) بازنویسی نشود.
    """
    now = timezone.now()
    candidates = list(
        EnrollmentRequest.objects.filter(company_id=account.company_id)
        .filter(Q(status=EnrollmentRequest.STATUS_PENDING)
                | Q(status__in=(EnrollmentRequest.STATUS_EXPIRED, EnrollmentRequest.STATUS_VOIDED),
                    requested_at__gte=now - timedelta(days=RECONCILE_DAYS)))
        .select_related('subscription').order_by('subscription_id', '-requested_at', '-id'))
    if not candidates:
        return 0
    client = _client(account)
    verified = _keynos(client, account, 'verified')
    has_pending = any(r.status == EnrollmentRequest.STATUS_PENDING for r in candidates)
    still_pending = _keynos(client, account, 'pending') if has_pending else {}
    changed, seen = 0, set()
    for req in candidates:
        latest = req.subscription_id not in seen
        seen.add(req.subscription_id)
        keyno = req.subscription.keyno
        if latest and keyno in verified:
            accept = verified[keyno]
            verified_at = datetime.fromtimestamp(int(accept), tz=dt_timezone.utc) if accept else now
            changed += EnrollmentRequest.objects.filter(pk=req.pk).exclude(
                status=EnrollmentRequest.STATUS_VERIFIED).update(
                status=EnrollmentRequest.STATUS_VERIFIED, verified_at=verified_at, last_error_code='',
                updated_at=now)
        elif (req.status == EnrollmentRequest.STATUS_PENDING and keyno not in still_pending
              and req.expires_at <= now):
            changed += int(_update_if_pending(req, now, status=EnrollmentRequest.STATUS_EXPIRED))
    return changed


def scheduler_step(now, today) -> int:
    """
    گام زمان‌بند هسته (workflow_scheduler_steps)، هر دقیقه صدا زده می‌شود؛ هر حساب فقط هر KARVAR_SYNC_MINUTES
    دقیقه یک بار هم‌خوان می‌شود. قفل ردیف حساب جلوی اجرای هم‌زمان دو زمان‌بند را می‌گیرد.
    """
    interval = timedelta(minutes=int(conf.get('KARVAR_SYNC_MINUTES')))
    total = 0
    from companies.access import company_module_enabled
    accounts = KarvarAccount.objects.filter(is_active=True, company__is_active=True)
    for account_id, company_id in accounts.values_list('id', 'company_id'):
        if not company_module_enabled(company_id, 'energy'):
            continue
        with transaction.atomic():
            account = (KarvarAccount.objects.select_for_update(skip_locked=True)
                       .filter(pk=account_id).first())
            if account is None or (account.last_synced_at and account.last_synced_at + interval > now):
                continue
            account.last_synced_at = now
            account.save(update_fields=['last_synced_at'])
        try:
            total += sync_company(account)
        except KarvarError:
            continue
    return total
