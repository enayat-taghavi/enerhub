"""
API پرتال مشترکین (api/portal/).

- ورود: درخواست کد و تأیید کد بی‌توکن‌اند و سقف درخواست جدا برای هر IP دارند؛ سقف‌های روزانه‌ی پیامک در login.py.
- بقیه‌ی مسیرها فقط با نشست مشترک (SubscriberTokenAuthentication)؛ JWT کارمند اینجا پذیرفته نیست.
- همه‌ی پاسخ‌ها no-store هستند تا داده‌ی مشترک در کش مرورگر یا واسطه نماند.
"""
from django.utils import timezone
from rest_framework import status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import BaseThrottle, SimpleRateThrottle
from rest_framework.views import APIView

from energy.karvar.normalize import normalize_mobile, normalize_otp

from .auth import IsSubscriber, SubscriberTokenAuthentication
from .login import CODE_LENGTH, LoginError, network_of, request_code, verify_code
from .models import SubscriberAccount, SubscriberSession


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


class VerifyCodeThrottle(_PortalThrottle):
    scope, rate = 'portal_verify_code', '20/min'


class PortalReadThrottle(_PortalThrottle):
    scope, rate = 'portal_read', '120/min'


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


# ---------------------------------------------------------------- ورود

class RequestCodeView(PortalAPIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [RequestCodeThrottle]

    def post(self, request):
        mobile = _mobile(request)
        if mobile is None:
            return _bad('INVALID_MOBILE', 'شماره‌ی موبایل درست نیست؛ مثل ۰۹۱۲۳۴۵۶۷۸۹.')
        try:
            sent = request_code(mobile, client_ip(request))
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
