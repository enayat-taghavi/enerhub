"""
ثبت اشتراک توسط خود مشترک (مرحله‌ی ه۳).

- همه‌ی ثبت‌ها به یک شرکت کارور می‌رود: ENERGY_PORTAL_COMPANY (کد شرکت فعال با ماژول انرژی روشن). خالی یعنی بسته.
- سرور همیشه موبایل تأییدشده‌ی خود مشترک را به submit-key می‌فرستد؛ موبایل از مرورگر گرفته نمی‌شود. طبق راهنمای
  کاروران، اگر آن موبایل برای اشتراک ثبت نباشد، MOBILE_MISMATCH پیش از پیامک و پیش از قفل برمی‌گردد.
- نگهبان‌های مرحله‌ی ج (درخواست در انتظار، سقف روزانه‌ی شرکت، فاصله و سقف پیامک، ۴ در ثانیه به کاروران) در
  services همان‌اند؛ سقف روزانه‌ی هر حساب مشترک اینجا افزوده می‌شود.
- «اشتراک‌های من»: درخواست‌هایی که همین حساب از پرتال فرستاده، و درخواست‌های تأییدشده‌ای که کارمند با همین موبایل
  در شرکت پرتال ثبت کرده و موبایل فعلی اشتراک هم همان است. داده‌ی فهرست هدف (مصرف، نشانی) در پرتال نمی‌آید.
- پاسخ‌هایی که درباره‌ی اشتراک دیگران چیزی می‌گویند یکسان‌اند (HIDDEN_CODES)؛ نام و شهر فقط پس از تأیید.
"""
from datetime import timedelta

from django.utils import timezone

from companies.access import company_module_enabled
from companies.models import Company
from energy import conf, services
from energy.karvar import KarvarError
from energy.karvar.normalize import normalize_keyno
from energy.models import EnrollmentRequest

from .models import PortalEnrollment, SubscriberAccount

LIST_LIMIT = 100
# پاسخ‌هایی که درباره‌ی اشتراکِ شاید متعلق به دیگری چیزی می‌گویند (هست یا نیست، در دست کارور دیگر، در جریان،
# موبایلش چیست). در پرتال همه یک پاسخ می‌گیرند تا شماره‌ی اشتراک دیگران کاویده نشود؛ کد واقعی در ممیزی می‌ماند.
HIDDEN_CODES = ('PENDING_REQUEST_EXISTS', 'ALREADY_ACTIVE', 'SUBSCRIPTION_NOT_FOUND', 'PROVINCE_DENIED',
                'MOBILE_MISMATCH', 'NO_MOBILE_REGISTERED')
CANNOT_REGISTER_MESSAGE = ('ثبت این اشتراک از پرتال ممکن نشد. شماره را بررسی کنید؛ اگر درست است و اشتراک '
                           'به نام شماست، برای ثبت با کارشناس ما تماس بگیرید.')


class PortalClosed(Exception):
    """ثبت از پرتال پیکربندی نشده یا شرکت پرتال فعال نیست."""


class CannotRegister(Exception):
    """یکی از HIDDEN_CODES؛ args[0] کد واقعی برای ممیزی است."""


def _own_pending(account, keyno) -> bool:
    """درخواست در جریانِ خود همین حساب برای همین شماره: پیام دقیق «در انتظار» برای خودش پنهان نمی‌ماند."""
    try:
        normalized = normalize_keyno(keyno)
    except ValueError:
        return False
    return EnrollmentRequest.objects.filter(portal_link__account=account, subscription__keyno=normalized,
                                            status=EnrollmentRequest.STATUS_PENDING).exists()


def portal_company() -> Company | None:
    code = str(conf.get('ENERGY_PORTAL_COMPANY') or '').strip()
    if not code:
        return None
    company = Company.objects.filter(code=code, is_active=True).first()
    if company is None or not company_module_enabled(company, 'energy'):
        return None
    return company


def submit(account: SubscriberAccount, keyno: str) -> EnrollmentRequest:
    company = portal_company()
    if company is None:
        raise PortalClosed()
    since = timezone.now() - timedelta(hours=24)
    if account.enrollments.filter(created_at__gte=since).count() >= int(conf.get('PORTAL_SUBMIT_DAILY_PER_ACCOUNT')):
        raise KarvarError('DAILY_LIMIT_EXCEEDED', 429)
    try:
        return services.submit(company, None, keyno, mobile=account.mobile, channel='subscriber',
                               on_created=lambda req: PortalEnrollment.objects.create(account=account, request=req))
    except KarvarError as exc:
        if exc.code in HIDDEN_CODES and not _own_pending(account, keyno):
            raise CannotRegister(exc.code) from None
        raise


def own_request(account: SubscriberAccount, pk) -> EnrollmentRequest | None:
    return (EnrollmentRequest.objects.select_related('subscription')
            .filter(pk=pk, portal_link__account=account).first())


def request_item(req: EnrollmentRequest, mine: bool, now=None) -> dict:
    now = now or timezone.now()
    status = req.status
    pending = status == EnrollmentRequest.STATUS_PENDING
    if pending and req.expires_at <= now:
        status, pending = EnrollmentRequest.STATUS_EXPIRED, False
    resend_in = max(0, int(services.RESEND_GAP_SECONDS - (now - req.last_sent_at).total_seconds())) if pending else 0
    sub = req.subscription
    verified = status == EnrollmentRequest.STATUS_VERIFIED
    return {
        'id': req.pk if mine else None,
        'mine': mine,
        'keyno': sub.keyno,
        # نام و شهر فقط پس از تأیید کد کاروران (مالکیت ثابت شده) نشان داده می‌شود
        'name': sub.name if verified else '',
        'city_name': sub.city_name if verified else '',
        'status': status,
        'status_display': dict(EnrollmentRequest.STATUS_CHOICES)[status],
        'requested_at': req.requested_at,
        'expires_at': req.expires_at,
        'verified_at': req.verified_at,
        'remaining_attempts': req.remaining_attempts if pending else None,
        'resends_left': max(0, services.MAX_SMS - 1 - req.resend_count) if pending else 0,
        'resend_in': resend_in,
    }


def my_subscriptions(account: SubscriberAccount) -> list[dict]:
    """برای هر اشتراک یک ردیف: آخرین درخواست تأییدشده، وگرنه آخرین درخواست خود مشترک."""
    linked = list(EnrollmentRequest.objects.select_related('subscription')
                  .filter(portal_link__account=account).order_by('-requested_at', '-id')[:LIST_LIMIT])
    company = portal_company()
    staff = []
    if company is not None:
        staff = list(EnrollmentRequest.objects.select_related('subscription')
                     .filter(company=company, status=EnrollmentRequest.STATUS_VERIFIED, mobile=account.mobile,
                             subscription__mobile=account.mobile, portal_link__isnull=True)
                     .order_by('-requested_at', '-id')[:LIST_LIMIT])
    linked_ids = {r.pk for r in linked}
    chosen: dict[int, EnrollmentRequest] = {}
    for req in sorted(linked + staff, key=lambda r: (r.requested_at, r.pk), reverse=True):
        current = chosen.get(req.subscription_id)
        verified = req.status == EnrollmentRequest.STATUS_VERIFIED
        if current is None or (verified and current.status != EnrollmentRequest.STATUS_VERIFIED):
            chosen[req.subscription_id] = req
    now = timezone.now()
    rows = sorted(chosen.values(), key=lambda r: (r.requested_at, r.pk), reverse=True)
    return [request_item(r, r.pk in linked_ids, now) for r in rows]
