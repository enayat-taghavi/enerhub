"""
API پرتال مشترکین (api/portal/).

- ورود: درخواست کد و تأیید کد بی‌توکن‌اند و سقف درخواست جدا برای هر IP دارند؛ سقف‌های روزانه‌ی پیامک در login.py.
- بقیه‌ی مسیرها فقط با نشست مشترک (SubscriberTokenAuthentication)؛ JWT کارمند اینجا پذیرفته نیست.
- همه‌ی پاسخ‌ها no-store هستند تا داده‌ی مشترک در کش مرورگر یا واسطه نماند.
"""
from django.urls import reverse
from django.utils import timezone
from rest_framework import status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import BaseThrottle, SimpleRateThrottle
from rest_framework.views import APIView

from accounts.audit_utils import log_audit_event
from energy import conf, services
from energy.karvar import KarvarError
from energy.karvar.normalize import normalize_mobile, normalize_otp
from energy.views import karvar_error_response
from settings_core.mobile_release import get_apk_dir, is_safe_filename
from settings_core.mobile_views import MobileFileDownloadView

from . import enrollment
from .auth import IsSubscriber, SubscriberTokenAuthentication
from .login import CODE_LENGTH, LoginError, network_of, request_code, verify_code
from .models import SubscriberAccount, SubscriberSession
from .pow import make_challenge


def client_ip(request):
    """
    IP با همان قاعده‌ی سقف‌های DRF (NUM_PROXIES=1: آخرین نشانی X-Forwarded-For که پروکسی جلویی افزوده؛ نشانی
    جعلی کاربر در ابتدای سرآیند اثری ندارد). IPv6 به بلوک /64 گروه می‌شود.
    """
    return network_of(BaseThrottle().get_ident(request))


# ---------------------------------------------------------------- سقف درخواست

class _PortalThrottle(SimpleRateThrottle):
    """سطل جدا برای هر scope: مشترک واردشده با شناسه‌ی حسابش، بقیه با شبکه‌ی IP."""

    def get_cache_key(self, request, view):
        user = getattr(request, 'user', None)
        ident = f'sub{user.pk}' if isinstance(user, SubscriberAccount) else (client_ip(request) or 'unknown')
        return self.cache_format % {'scope': self.scope, 'ident': ident}


class RequestCodeThrottle(_PortalThrottle):
    scope, rate = 'portal_request_code', '5/min'


class ChallengeThrottle(_PortalThrottle):
    scope, rate = 'portal_challenge', '30/min'


class VerifyCodeThrottle(_PortalThrottle):
    scope, rate = 'portal_verify_code', '20/min'


class PortalReadThrottle(_PortalThrottle):
    scope, rate = 'portal_read', '120/min'


class SubmitThrottle(_PortalThrottle):
    scope, rate = 'portal_submit', '5/min'


class SubmitDayThrottle(_PortalThrottle):
    """هر تلاش ثبت (حتی ناموفق مثل MOBILE_MISMATCH) یک تماس با کاروران است."""
    scope, rate = 'portal_submit_day', '20/day'


class KarvarOtpThrottle(_PortalThrottle):
    scope, rate = 'portal_karvar_otp', '10/min'


class PortalApkThrottle(_PortalThrottle):
    scope, rate = 'portal_apk', '30/hour'


# ---------------------------------------------------------------- پایه

class PortalAPIView(APIView):
    authentication_classes = [SubscriberTokenAuthentication]
    permission_classes = [IsSubscriber]
    throttle_classes = [PortalReadThrottle]

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response['Cache-Control'] = 'no-store'
        return response


def login_error_response(exc: LoginError):
    response = Response(exc.as_dict(), status=exc.http)
    if exc.http == 429 and exc.extra.get('retry_after'):
        response['Retry-After'] = str(exc.extra['retry_after'])
    return response


def _bad(code, message):
    return Response({'code': code, 'detail': message}, status=status.HTTP_400_BAD_REQUEST)


def _mobile(request):
    raw = request.data.get('mobile') if hasattr(request.data, 'get') else None
    if not isinstance(raw, str) or len(raw) > 20:
        return None
    try:
        return normalize_mobile(raw) or None
    except ValueError:
        return None


# ---------------------------------------------------------------- پیکربندی و اپ

def _portal_apk_published() -> bool:
    name = conf.get('PORTAL_ANDROID_APK_FILE') or ''
    return is_safe_filename(name) and name.endswith('.apk') and (get_apk_dir() / name).is_file()


class PortalConfigView(PortalAPIView):
    """
    پیکربندی عمومی پرتال مشترکین. پیوند اپ اندروید فقط نشانی دانلود خود پرتال است و فقط وقتی APK منتشر شده؛
    نشانی دلخواه از تنظیمات پذیرفته نمی‌شود تا صفحه‌ی ورود هرگز مشترک را به فایل بیرونی نفرستد.
    """
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [PortalReadThrottle]

    def get(self, request):
        url = reverse('portal_android_apk') if _portal_apk_published() else ''
        return Response({'android_download_url': url})


class PortalApkDownloadView(MobileFileDownloadView):
    """
    دریافت APK پرتال مشترکین (MEDIA_ROOT/mobile/apk/<PORTAL_ANDROID_APK_FILE>) روی دامنه‌ی پرتال، که فقط
    api/portal/ را می‌پذیرد. بررسی نام و مسیر همان نمای دانلود هسته است؛ سقف جدا چون هر پاسخ چند مگابایت است.
    """
    throttle_classes = [PortalApkThrottle]

    def get(self, request):
        return super().get(request, 'apk', conf.get('PORTAL_ANDROID_APK_FILE') or '')


# ---------------------------------------------------------------- ورود

class ChallengeView(PortalAPIView):
    """معمای محاسباتی تازه برای درخواست کد (pow.py)؛ چیزی ذخیره نمی‌شود."""
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [ChallengeThrottle]

    def post(self, request):
        return Response(make_challenge().as_dict())


class RequestCodeView(PortalAPIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [RequestCodeThrottle]

    def post(self, request):
        mobile = _mobile(request)
        if mobile is None:
            return _bad('INVALID_MOBILE', 'شماره‌ی موبایل درست نیست؛ مثل ۰۹۱۲۳۴۵۶۷۸۹.')
        try:
            sent = request_code(mobile, client_ip(request), request.data.get('pow'))
        except LoginError as exc:
            return login_error_response(exc)
        return Response({'expires_in': sent.expires_in, 'resend_in': sent.resend_in})


class VerifyCodeView(PortalAPIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [VerifyCodeThrottle]

    def post(self, request):
        mobile = _mobile(request)
        if mobile is None:
            return _bad('INVALID_MOBILE', 'شماره‌ی موبایل درست نیست؛ مثل ۰۹۱۲۳۴۵۶۷۸۹.')
        raw = request.data.get('code') if hasattr(request.data, 'get') else None
        try:
            code = normalize_otp(raw) if isinstance(raw, str) and len(raw) <= 20 else ''
        except ValueError:
            code = ''
        if len(code) != CODE_LENGTH:
            return _bad('INVALID_CODE', f'کد {CODE_LENGTH} رقمی پیامک را وارد کنید.')
        try:
            token, session, account = verify_code(mobile, code, client_ip(request),
                                                  request.META.get('HTTP_USER_AGENT', ''))
        except LoginError as exc:
            return login_error_response(exc)
        return Response({'token': token, 'expires_at': session.expires_at, 'account': {'mobile': account.mobile}})


# ---------------------------------------------------------------- نشست

class LogoutView(PortalAPIView):
    def post(self, request):
        SubscriberSession.objects.filter(pk=request.auth.pk, revoked_at__isnull=True).update(
            revoked_at=timezone.now())
        return Response(status=status.HTTP_204_NO_CONTENT)


class MeView(PortalAPIView):
    def get(self, request):
        account = request.user
        return Response({'mobile': account.mobile, 'created_at': account.created_at})


# ---------------------------------------------------------------- ثبت اشتراک (ه۳)

PORTAL_CLOSED = {'error': 'PORTAL_CLOSED', 'message': 'ثبت اشتراک از پرتال فعلاً ممکن نیست؛ کمی بعد دوباره تلاش کنید.'}


def _audit(request, action, event, req=None, company_id=None, extra=None):
    details = {'event': event, 'channel': 'subscriber', 'account': request.user.pk}
    details.update(extra or {})
    log_audit_event('energy', action, user=None, company_id=company_id or (req.company_id if req else None),
                    target_model='EnrollmentRequest' if req else None,
                    target_object_id=str(req.pk) if req else None,
                    target_repr=str(req.subscription)[:200] if req else None,
                    ip_address=client_ip(request), details=details)


def _karvar_error(request, exc, event, req=None, company_id=None, extra=None):
    if exc.code == 'NOT_CONFIGURED':
        return Response(PORTAL_CLOSED, status=status.HTTP_503_SERVICE_UNAVAILABLE)
    body = exc.as_dict()
    if req is not None:
        req.refresh_from_db()
        body['request'] = enrollment.request_item(req, True)
    _audit(request, 'UPDATE', event, req=req, company_id=company_id, extra={'error': exc.code, **(extra or {})})
    response = Response(body, status=karvar_error_response(exc).status_code)
    if exc.retry_after:
        response['Retry-After'] = str(exc.retry_after)
    return response


def _text(request, name, limit):
    raw = request.data.get(name) if hasattr(request.data, 'get') else None
    return raw.strip() if isinstance(raw, str) and len(raw) <= limit else None


class SubscriptionListView(PortalAPIView):
    """GET: اشتراک‌های من. POST {keyno}: ثبت اشتراک با موبایل تأییدشده‌ی خود مشترک."""

    def get_throttles(self):
        if self.request.method == 'POST':
            return [SubmitThrottle(), SubmitDayThrottle()]
        return super().get_throttles()

    def get(self, request):
        return Response({'results': enrollment.my_subscriptions(request.user)})

    def post(self, request):
        keyno = _text(request, 'keyno', 30)
        if not keyno:
            return Response({'error': 'KEYNO_REQUIRED', 'message': 'شماره‌ی اشتراک گاز را وارد کنید.'},
                            status=status.HTTP_400_BAD_REQUEST)
        try:
            req = enrollment.submit(request.user, keyno)
        except enrollment.PortalClosed:
            return Response(PORTAL_CLOSED, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        except enrollment.CannotRegister as exc:
            # پاسخ یکسان برای مشترک؛ کد واقعی و شماره‌ی اشتراک فقط در ممیزی
            company = enrollment.portal_company()
            _audit(request, 'UPDATE', 'PORTAL_SUBMIT_FAILED', company_id=company.pk if company else None,
                   extra={'error': exc.args[0], 'keyno': keyno[:30]})
            return Response({'error': 'CANNOT_REGISTER', 'message': enrollment.CANNOT_REGISTER_MESSAGE},
                            status=status.HTTP_400_BAD_REQUEST)
        except KarvarError as exc:
            # ثبت ناموفق هم با شرکت پرتال در ممیزی می‌آید (بی موبایل و بی کد)
            company = enrollment.portal_company()
            return _karvar_error(request, exc, 'PORTAL_SUBMIT_FAILED', company_id=company.pk if company else None,
                                 extra={'keyno': keyno[:30]})
        _audit(request, 'CREATE', 'PORTAL_SUBMIT', req=req)
        return Response(enrollment.request_item(req, True), status=status.HTTP_201_CREATED)


class PortalRequestView(PortalAPIView):
    def get(self, request, pk):
        req = enrollment.own_request(request.user, pk)
        if req is None:
            return Response({'error': 'REQUEST_NOT_FOUND', 'message': 'این درخواست پیدا نشد.'}, status=404)
        return Response(enrollment.request_item(req, True))


class PortalVerifyView(PortalAPIView):
    throttle_classes = [KarvarOtpThrottle]

    def post(self, request, pk):
        req = enrollment.own_request(request.user, pk)
        if req is None:
            return Response({'error': 'REQUEST_NOT_FOUND', 'message': 'این درخواست پیدا نشد.'}, status=404)
        otp = _text(request, 'otp', 10)
        if not otp:
            return Response({'error': 'OTP_REQUIRED', 'message': 'کد پیامک شرکت گاز را وارد کنید.'},
                            status=status.HTTP_400_BAD_REQUEST)
        try:
            services.verify(req, None, otp)
        except KarvarError as exc:
            return _karvar_error(request, exc, 'PORTAL_VERIFY_FAILED', req=req)
        _audit(request, 'APPROVE', 'PORTAL_VERIFY', req=req)
        return Response(enrollment.request_item(req, True))


class PortalResendView(PortalAPIView):
    throttle_classes = [KarvarOtpThrottle]

    def post(self, request, pk):
        req = enrollment.own_request(request.user, pk)
        if req is None:
            return Response({'error': 'REQUEST_NOT_FOUND', 'message': 'این درخواست پیدا نشد.'}, status=404)
        try:
            services.resend(req, None)
        except KarvarError as exc:
            return _karvar_error(request, exc, 'PORTAL_RESEND_FAILED', req=req)
        _audit(request, 'UPDATE', 'PORTAL_RESEND', req=req)
        req.refresh_from_db()
        return Response(enrollment.request_item(req, True))
