"""
API پنل کارکنان برای ثبت اشتراک در کاروران (api/energy/).

- قلمرو: همیشه شرکت جاری درخواست (X-Company-ID که میان‌افزار هسته دسترسی به آن را تأیید کرده)؛ هر کاربر فقط
  درخواست‌های شرکت خودش را می‌بیند و مجوز بخشی باید در همان شرکت داشته باشد (codes_in_company).
- سقف درخواست: هر مسیر کلاس سقف خودش را دارد؛ مسیرهای پیامک‌دار و کاروران سخت‌گیرتر.
- ممیزی: هر دیدن، ثبت، تأیید، ارسال دوباره و تغییر حساب در لاگ ممیزی می‌رود؛ رمز، توکن و کد تأیید هرگز.
"""
from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle
from rest_framework.views import APIView

from accounts.audit_utils import log_audit_event
from accounts.scoped_permissions import codes_in_company
from accounts.views_domains.helpers import OptionalPageNumberPagination
from common.tenant_scope import get_current_tenant_company_id
from companies.models import Company

from . import services
from .karvar import KarvarError, backend_name
from .karvar.normalize import normalize_keyno, province_name
from .models import EnrollmentRequest, KarvarAccount

PERM_REGISTER = 'register_energy_subscription'
PERM_VIEW = 'view_energy_requests'
PERM_SETTINGS = 'manage_energy_settings'
SYNC_COOLDOWN_SECONDS = 60


# ---------------------------------------------------------------- سقف درخواست (ثابت در کلاس؛ تنظیمات هسته دست نمی‌خورد)

class _EnergyThrottle(UserRateThrottle):
    def get_cache_key(self, request, view):
        ident = request.user.pk if request.user and request.user.is_authenticated else self.get_ident(request)
        return self.cache_format % {'scope': self.scope, 'ident': ident}


class SubmitThrottle(_EnergyThrottle):
    scope, rate = 'energy_submit', '20/min'


class VerifyThrottle(_EnergyThrottle):
    scope, rate = 'energy_verify', '30/min'


class ResendThrottle(_EnergyThrottle):
    scope, rate = 'energy_resend', '10/min'


class AccountThrottle(_EnergyThrottle):
    scope, rate = 'energy_account', '10/min'


class ReadThrottle(_EnergyThrottle):
    scope, rate = 'energy_read', '120/min'


class EnergyPagination(OptionalPageNumberPagination):
    """صفحه‌بندی همیشه روشن: داده‌ی مشترکین هرگز یکجا برنمی‌گردد."""
    max_page_size = 100

    def paginate_queryset(self, queryset, request, view=None):
        return PageNumberPagination.paginate_queryset(self, queryset, request, view=view)


# ---------------------------------------------------------------- قلمرو و مجوز

def current_company(request) -> Company:
    company_id = get_current_tenant_company_id(request)
    company = Company.objects.filter(pk=company_id, is_active=True).first() if company_id else None
    if company is None:
        raise PermissionDenied('شرکت جاری مشخص نیست.')
    return company


def require_company_perm(request, company, code):
    if code not in codes_in_company(request.user, company.pk):
        raise PermissionDenied('مجوز این کار را در این شرکت ندارید.')


def require_settings_perm(request, company):
    """مدیریت حساب کاروران مجوز بخشی در همان شرکت است (نه سراسری)، تا عضو دو شرکت حساب دیگری را عوض نکند."""
    if PERM_SETTINGS not in codes_in_company(request.user, company.pk):
        raise PermissionDenied('مجوز مدیریت حساب کاروران این شرکت را ندارید.')


def karvar_error_response(exc: KarvarError):
    # خطای کاروران یا شبکه ۵۰۳ است نه ۵۰۲: کلادفلر به‌جای پاسخ ۵۰۲/۵۰۴ مبدأ صفحه‌ی خطای خودش را می‌دهد و کد و
    # پیام فارسی ما به مرورگر نمی‌رسد (کاربر فقط «سرور در دسترس نیست» می‌دید). ۵۰۳ با کد را رابط همان‌طور نشان می‌دهد.
    http = exc.http_status if exc.http_status and 400 <= exc.http_status < 500 else 503
    if exc.code == 'NOT_CONFIGURED':
        http = 409
    return Response(exc.as_dict(), status=http)


def audit(request, action, company, event, target=None, extra=None):
    details = {'event': event}
    details.update(extra or {})
    log_audit_event(
        'energy', action, user=request.user, company_id=company.pk,
        target_model=type(target).__name__ if target is not None else None,
        target_object_id=str(target.pk) if target is not None else None,
        target_repr=str(getattr(target, 'subscription', target) or '')[:200] if target is not None else None,
        details=details)


# ---------------------------------------------------------------- سریال‌سازها

class RequestSerializer(serializers.ModelSerializer):
    keyno = serializers.CharField(source='subscription.keyno')
    province = serializers.SerializerMethodField()
    name = serializers.CharField(source='subscription.name')
    city_name = serializers.CharField(source='subscription.city_name')
    address = serializers.CharField(source='subscription.address')
    usage_type = serializers.CharField(source='subscription.usage_type')
    status_display = serializers.CharField(source='get_status_display')
    created_by_name = serializers.SerializerMethodField()
    next_resend_at = serializers.SerializerMethodField()

    class Meta:
        model = EnrollmentRequest
        fields = ('id', 'keyno', 'province', 'name', 'city_name', 'address', 'usage_type', 'mobile', 'status',
                  'status_display', 'channel', 'requested_at', 'expires_at', 'verified_at', 'remaining_attempts',
                  'resend_count', 'last_sent_at', 'next_resend_at', 'last_error_code', 'created_by_name')

    def get_province(self, obj):
        return province_name(obj.subscription.keyno)

    def get_created_by_name(self, obj):
        user = obj.created_by
        return (user.get_full_name() or user.username) if user else ''

    def get_next_resend_at(self, obj):
        from datetime import timedelta
        return obj.last_sent_at + timedelta(seconds=120) if obj.status == obj.STATUS_PENDING else None


class AccountSerializer(serializers.ModelSerializer):
    has_password = serializers.SerializerMethodField()
    backend = serializers.SerializerMethodField()

    class Meta:
        model = KarvarAccount
        fields = ('username', 'is_active', 'has_password', 'last_check_at', 'last_check_ok', 'last_error_code',
                  'last_synced_at', 'updated_at', 'backend')

    def get_has_password(self, obj):
        return bool(obj.password_encrypted)

    def get_backend(self, obj):
        return backend_name()


class AccountInputSerializer(serializers.Serializer):
    username = serializers.CharField(max_length=150, trim_whitespace=True)
    password = serializers.CharField(max_length=256, required=False, allow_blank=True, trim_whitespace=False,
                                     write_only=True)
    is_active = serializers.BooleanField(required=False, default=True)


# ---------------------------------------------------------------- حساب کاروران

class KarvarAccountView(APIView):
    permission_classes = [IsAuthenticated]

    def get_throttles(self):
        return [AccountThrottle() if self.request.method != 'GET' else ReadThrottle()]

    def get(self, request):
        company = current_company(request)
        require_settings_perm(request, company)
        account = KarvarAccount.objects.filter(company=company).first()
        if account is None:
            return Response({'configured': False, 'backend': backend_name()})
        return Response({'configured': True, **AccountSerializer(account).data})

    def put(self, request):
        company = current_company(request)
        require_settings_perm(request, company)
        data = AccountInputSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        existing = KarvarAccount.objects.filter(company=company).first()
        if not data.validated_data.get('password') and (existing is None or not existing.password_encrypted):
            raise ValidationError({'password': 'رمز حساب کاروران را وارد کنید.'})
        before = {'username': existing.username, 'is_active': existing.is_active} if existing else None
        account = services.save_account(company, request.user, data.validated_data['username'],
                                        data.validated_data.get('password') or '',
                                        data.validated_data.get('is_active', True))
        log_audit_event('energy', 'UPDATE' if existing else 'CREATE', user=request.user, company_id=company.pk,
                        target_model='KarvarAccount', target_object_id=str(account.pk),
                        target_repr=f'حساب کاروران {account.username}', before_state=before,
                        after_state={'username': account.username, 'is_active': account.is_active,
                                     'password_changed': bool(data.validated_data.get('password'))},
                        details={'event': 'KARVAR_ACCOUNT_SAVE'})
        return Response({'configured': True, **AccountSerializer(account).data})


class KarvarAccountTestView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [AccountThrottle]

    def post(self, request):
        company = current_company(request)
        require_settings_perm(request, company)
        account = get_object_or_404(KarvarAccount, company=company)
        services.test_account(account, request.user)
        audit(request, 'UPDATE', company, 'KARVAR_ACCOUNT_TEST', target=account,
              extra={'ok': bool(account.last_check_ok), 'error': account.last_error_code})
        return Response({'configured': True, **AccountSerializer(account).data})


# ---------------------------------------------------------------- درخواست‌های ثبت

class SubmitInputSerializer(serializers.Serializer):
    keyno = serializers.CharField(max_length=30)
    mobile = serializers.CharField(max_length=20, required=False, allow_blank=True)


class EnrollmentListView(APIView):
    permission_classes = [IsAuthenticated]

    def get_throttles(self):
        return [SubmitThrottle() if self.request.method == 'POST' else ReadThrottle()]

    def get(self, request):
        company = current_company(request)
        require_company_perm(request, company, PERM_VIEW)
        qs = EnrollmentRequest.objects.filter(company=company).select_related('subscription', 'created_by')
        status_filter = request.query_params.get('status')
        if status_filter:
            if status_filter not in dict(EnrollmentRequest.STATUS_CHOICES):
                raise ValidationError({'status': 'وضعیت نامعتبر است.'})
            qs = qs.filter(status=status_filter)
        search = (request.query_params.get('search') or '').strip()[:50]
        if search:
            try:
                keyno = normalize_keyno(search)
            except ValueError:
                keyno = ''
            q = Q(subscription__name__icontains=search)
            if keyno:
                q |= Q(subscription__keyno__startswith=keyno)
            qs = qs.filter(q)
        paginator = EnergyPagination()
        page = paginator.paginate_queryset(qs, request, view=self)
        audit(request, 'VIEW', company, 'ENROLLMENT_LIST',
              extra={'status': status_filter or 'all', 'search': bool(search), 'count': len(page)})
        return paginator.get_paginated_response(RequestSerializer(page, many=True).data)

    def post(self, request):
        company = current_company(request)
        require_company_perm(request, company, PERM_REGISTER)
        data = SubmitInputSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        try:
            req = services.submit(company, request.user, data.validated_data['keyno'],
                                  data.validated_data.get('mobile') or None)
        except KarvarError as exc:
            audit(request, 'CREATE', company, 'ENROLLMENT_SUBMIT_FAILED', extra={'error': exc.code})
            return karvar_error_response(exc)
        audit(request, 'CREATE', company, 'ENROLLMENT_SUBMIT', target=req)
        return Response(RequestSerializer(req).data, status=status.HTTP_201_CREATED)


def _request_for(request, company, pk):
    return get_object_or_404(EnrollmentRequest.objects.select_related('subscription', 'created_by'),
                             pk=pk, company=company)


class EnrollmentDetailView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [ReadThrottle]

    def get(self, request, pk):
        company = current_company(request)
        require_company_perm(request, company, PERM_VIEW)
        req = _request_for(request, company, pk)
        audit(request, 'VIEW', company, 'ENROLLMENT_VIEW', target=req)
        return Response(RequestSerializer(req).data)


class VerifyInputSerializer(serializers.Serializer):
    otp = serializers.CharField(max_length=10)


class EnrollmentVerifyView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [VerifyThrottle]

    def post(self, request, pk):
        company = current_company(request)
        require_company_perm(request, company, PERM_REGISTER)
        req = _request_for(request, company, pk)
        data = VerifyInputSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        try:
            services.verify(req, request.user, data.validated_data['otp'])
        except KarvarError as exc:
            req.refresh_from_db()
            audit(request, 'UPDATE', company, 'ENROLLMENT_VERIFY_FAILED', target=req, extra={'error': exc.code})
            body = exc.as_dict()
            body['request'] = RequestSerializer(req).data
            return Response(body, status=karvar_error_response(exc).status_code)
        audit(request, 'APPROVE', company, 'ENROLLMENT_VERIFY', target=req)
        return Response(RequestSerializer(req).data)


class EnrollmentResendView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [ResendThrottle]

    def post(self, request, pk):
        company = current_company(request)
        require_company_perm(request, company, PERM_REGISTER)
        req = _request_for(request, company, pk)
        try:
            result = services.resend(req, request.user)
        except KarvarError as exc:
            req.refresh_from_db()
            audit(request, 'UPDATE', company, 'ENROLLMENT_RESEND_FAILED', target=req, extra={'error': exc.code})
            body = exc.as_dict()
            body['request'] = RequestSerializer(req).data
            return Response(body, status=karvar_error_response(exc).status_code)
        audit(request, 'UPDATE', company, 'ENROLLMENT_RESEND', target=req)
        return Response({'request': RequestSerializer(req).data, 'remaining_resends': result['remaining_resends'],
                         'next_resend_after': result['next_resend_after']})


class EnrollmentSyncView(APIView):
    """به‌روزرسانی دستی وضعیت از key-list (فقط خواندن از کاروران)؛ هر شرکت حداکثر یک بار در دقیقه."""
    permission_classes = [IsAuthenticated]
    throttle_classes = [AccountThrottle]

    def post(self, request):
        company = current_company(request)
        require_company_perm(request, company, PERM_REGISTER)
        try:
            account = services.get_account(company.pk)
            last = account.last_synced_at
            if last and (timezone.now() - last).total_seconds() < SYNC_COOLDOWN_SECONDS:
                return Response({'changed': 0, 'skipped': True})
            KarvarAccount.objects.filter(pk=account.pk).update(last_synced_at=timezone.now())
            changed = services.sync_company(account, user=request.user)
        except KarvarError as exc:
            audit(request, 'UPDATE', company, 'ENROLLMENT_SYNC_FAILED', extra={'error': exc.code})
            return karvar_error_response(exc)
        audit(request, 'UPDATE', company, 'ENROLLMENT_SYNC', extra={'changed': changed})
        return Response({'changed': changed})
