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
from .karvar.normalize import normalize_keyno, normalize_mobile, province_code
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

SYNC_CHUNK_SIZE = 500
MAX_KEY_LIST_PAGES = 2000
REMOTE_PENDING_RACE_GRACE = timedelta(seconds=60)


def _safe_keyno(value) -> str:
    try:
        return normalize_keyno(value)
    except ValueError:
        return ''


def _safe_mobile(value) -> str:
    if value in (None, ''):
        return ''
    try:
        return normalize_mobile(value)
    except ValueError:
        return ''


def _parse_unix_ts(value, fallback):
    if value in (None, ''):
        return fallback
    try:
        ts = int(value)
    except (TypeError, ValueError):
        return fallback
    if ts <= 0:
        return fallback
    try:
        return datetime.fromtimestamp(ts, tz=dt_timezone.utc)
    except (OverflowError, OSError, ValueError):
        return fallback


def _key_list_items(client, account, status: str, now, user=None) -> dict[str, dict]:
    """همه‌ی صفحه‌های key-list یک وضعیت: شماره‌ی اشتراک یکسان‌شده ← اطلاعات کاروران."""
    out, page = {}, 1
    is_verified = status == 'verified'
    while True:
        data = _call(account, user, 'key-list', '', client.key_list, status, page, 500)
        rows = data.get('data') or []
        for row in rows:
            if not isinstance(row, dict):
                continue
            keyno = _safe_keyno(row.get('KeyNo'))
            if not keyno or keyno in out:
                continue
            requested_at = _parse_unix_ts(row.get('RequestTime'), now)
            out[keyno] = {
                'is_verified': is_verified,
                'name': str(row.get('Name') or '').strip()[:200],
                'city_name': str(row.get('CityName') or '').strip()[:100],
                'mobile': _safe_mobile(row.get('MobNo')),
                'requested_at': requested_at,
                'verified_at': _parse_unix_ts(row.get('AcceptTime'), now) if is_verified else None,
            }
        pagination = data.get('pagination') or {}
        try:
            total_pages = int(pagination.get('total_pages')) if pagination.get('total_pages') is not None else None
        except (TypeError, ValueError):
            total_pages = None
        if (not rows or not pagination.get('has_next_page')
                or (total_pages is not None and page >= total_pages)
                or page >= MAX_KEY_LIST_PAGES):
            return out
        page += 1


def _sync_subscription_metadata(sub: Subscription, keyno: str, item: dict) -> None:
    """پر کردن مشخصات اشتراک از key-list بدون پاک کردن داده‌ی ذخیره‌شده."""
    updates = []
    if sub.province_code is None:
        pcode = province_code(keyno)
        if pcode is not None:
            sub.province_code = pcode
            updates.append('province_code')
    for field in ('name', 'city_name', 'mobile'):
        value = item[field]
        if value and getattr(sub, field) != value:
            setattr(sub, field, value)
            updates.append(field)
    if updates:
        sub.save(update_fields=[*updates, 'updated_at'])


def _sync_chunk(account: KarvarAccount, chunk: list[str], remote_items: dict[str, dict], now) -> int:
    """هم‌خوان‌سازی یک دسته از شماره‌های اشتراک درون تراکنش با قفل ردیف Subscription."""
    changed = 0
    reconcile_cutoff = now - timedelta(days=RECONCILE_DAYS)
    with transaction.atomic():
        existing_subs = set(
            Subscription.objects.filter(company_id=account.company_id, keyno__in=chunk)
            .values_list('keyno', flat=True)
        )
        new_subs = [
            Subscription(
                company_id=account.company_id,
                keyno=keyno,
                province_code=province_code(keyno),
                name=remote_items[keyno]['name'],
                city_name=remote_items[keyno]['city_name'],
                mobile=remote_items[keyno]['mobile'],
            )
            for keyno in chunk if keyno not in existing_subs
        ]
        if new_subs:
            Subscription.objects.bulk_create(new_subs, ignore_conflicts=True)

        subs_by_keyno = {
            sub.keyno: sub
            for sub in Subscription.objects.select_for_update().filter(
                company_id=account.company_id, keyno__in=chunk
            )
        }
        reqs_by_sub: dict[int, list[EnrollmentRequest]] = {}
        for req in (
            EnrollmentRequest.objects.filter(
                company_id=account.company_id,
                subscription_id__in=[sub.pk for sub in subs_by_keyno.values()],
            )
            .order_by('-requested_at', '-id')
        ):
            reqs_by_sub.setdefault(req.subscription_id, []).append(req)

        to_create: list[EnrollmentRequest] = []
        for keyno in chunk:
            sub = subs_by_keyno.get(keyno)
            if sub is None:
                continue
            item = remote_items[keyno]
            _sync_subscription_metadata(sub, keyno, item)
            reqs = reqs_by_sub.get(sub.pk, [])

            if item['is_verified']:
                pending_req = next((r for r in reqs if r.status == EnrollmentRequest.STATUS_PENDING), None)
                has_verified = any(r.status == EnrollmentRequest.STATUS_VERIFIED for r in reqs)
                if has_verified and pending_req is None:
                    continue
                target_req = pending_req
                if target_req is None and reqs:
                    latest = reqs[0]
                    if (latest.status in (EnrollmentRequest.STATUS_EXPIRED, EnrollmentRequest.STATUS_VOIDED)
                            and latest.requested_at >= reconcile_cutoff):
                        target_req = latest
                if target_req is not None:
                    changed += EnrollmentRequest.objects.filter(pk=target_req.pk).exclude(
                        status=EnrollmentRequest.STATUS_VERIFIED
                    ).update(
                        status=EnrollmentRequest.STATUS_VERIFIED,
                        verified_at=item['verified_at'],
                        last_error_code='',
                        updated_at=now,
                    )
                else:
                    to_create.append(EnrollmentRequest(
                        company_id=account.company_id,
                        subscription=sub,
                        status=EnrollmentRequest.STATUS_VERIFIED,
                        channel='staff',
                        created_by=None,
                        mobile=item['mobile'] or sub.mobile,
                        requested_at=item['requested_at'],
                        expires_at=item['requested_at'] + REQUEST_LIFETIME,
                        verified_at=item['verified_at'],
                        remaining_attempts=MAX_ATTEMPTS,
                        last_sent_at=item['requested_at'],
                        last_error_code='',
                    ))
            else:
                if any(r.status in (EnrollmentRequest.STATUS_VERIFIED, EnrollmentRequest.STATUS_PENDING) for r in reqs):
                    continue
                if any(r.requested_at >= item['requested_at'] - REMOTE_PENDING_RACE_GRACE for r in reqs):
                    continue
                to_create.append(EnrollmentRequest(
                    company_id=account.company_id,
                    subscription=sub,
                    status=EnrollmentRequest.STATUS_PENDING,
                    channel='staff',
                    created_by=None,
                    mobile=item['mobile'] or sub.mobile,
                    requested_at=item['requested_at'],
                    expires_at=item['requested_at'] + REQUEST_LIFETIME,
                    verified_at=None,
                    remaining_attempts=MAX_ATTEMPTS,
                    last_sent_at=item['requested_at'],
                    last_error_code='',
                ))

        if to_create:
            EnrollmentRequest.objects.bulk_create(to_create)
            changed += len(to_create)
    return changed


def sync_company(account: KarvarAccount, user=None) -> int:
    """
    وضعیت درخواست‌ها و اشتراک‌های شرکت را با key-list هم‌خوان می‌کند (فقط خواندن از کاروران)؛ شمار ردیف‌های تغییرکرده.
    - اشتراک‌های تأییدشده یا در انتظارِ کاروران که هنوز در سامانه نیستند نیز وارد می‌شوند تا در فهرست درخواست‌ها و
      گزارش پوشش دیده شوند؛
    - آخرین درخواست محلی (در انتظار، یا منقضی/باطل در ۳۰ روز اخیر) اگر در فهرست تأییدشده‌ها باشد تأیید می‌شود؛
    - درخواست در انتظاری که در کاروران دیگر در انتظار نیست و مهلتش گذشته منقضی می‌شود.
    هر نوشتن شرطی یا درون قفل ردیف است تا تغییر هم‌زمان (تأیید کارمند) بازنویسی نشود.
    """
    now = timezone.now()
    client = _client(account)
    verified_map = _key_list_items(client, account, 'verified', now, user=user)
    pending_map = {
        k: v for k, v in _key_list_items(client, account, 'pending', now, user=user).items()
        if k not in verified_map
    }

    changed = 0
    expired_candidates = EnrollmentRequest.objects.filter(
        company_id=account.company_id,
        status=EnrollmentRequest.STATUS_PENDING,
        expires_at__lte=now,
    ).select_related('subscription')
    for req in expired_candidates:
        keyno = req.subscription.keyno
        if keyno not in verified_map and keyno not in pending_map:
            changed += int(_update_if_pending(req, now, status=EnrollmentRequest.STATUS_EXPIRED))

    existing_verified = set(
        EnrollmentRequest.objects.filter(
            company_id=account.company_id,
            status=EnrollmentRequest.STATUS_VERIFIED,
            subscription__keyno__in=verified_map.keys(),
        ).values_list('subscription__keyno', flat=True)
    ) if verified_map else set()
    blank_sub_keynos = set(
        Subscription.objects.filter(
            company_id=account.company_id,
            keyno__in=verified_map.keys(),
        ).filter(Q(name='') | Q(city_name='') | Q(mobile='')).values_list('keyno', flat=True)
    ) if verified_map else set()
    need_verified = [
        k for k, item in verified_map.items()
        if k not in existing_verified
        or (k in blank_sub_keynos and (item['name'] or item['city_name'] or item['mobile']))
    ]

    existing_open_or_done = set(
        EnrollmentRequest.objects.filter(
            company_id=account.company_id,
            status__in=(EnrollmentRequest.STATUS_PENDING, EnrollmentRequest.STATUS_VERIFIED),
            subscription__keyno__in=pending_map.keys(),
        ).values_list('subscription__keyno', flat=True)
    ) if pending_map else set()
    need_pending = [k for k in pending_map if k not in existing_open_or_done]

    remote_items = {**pending_map, **verified_map}
    todo_keynos = list(dict.fromkeys([*need_verified, *need_pending]))
    for idx in range(0, len(todo_keynos), SYNC_CHUNK_SIZE):
        changed += _sync_chunk(account, todo_keynos[idx:idx + SYNC_CHUNK_SIZE], remote_items, now)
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
