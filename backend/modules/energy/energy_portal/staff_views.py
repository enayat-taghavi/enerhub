"""
API کارکنان برای حساب پیامک پرتال (api/energy/portal-sms/؛ JWT کارمند، نه نشست مشترک).

- فقط در شرکت پرتال (ENERGY_PORTAL_COMPANY) و فقط با مجوز تنظیمات انرژی در همان شرکت. در شرکت دیگر پاسخ
  available=false است تا صفحه‌ی پنل این بخش را نشان ندهد.
- کلید API هرگز برنمی‌گردد (فقط has_key). کلید خالی در ذخیره یعنی «کلید قبلی بماند».
- «بررسی اتصال» فقط account/info کاوه‌نگار را می‌خواند (کلید و مانده‌ی اعتبار)؛ هیچ پیامکی نمی‌رود.
- هر ذخیره و بررسی در ممیزی می‌آید، بی‌کلید.
"""
import re

from django.db import transaction
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.audit_utils import log_audit_event
from energy.views import AccountThrottle, ReadThrottle, current_company, require_settings_perm

from .enrollment import portal_company
from .models import PortalSmsAccount
from .sms import decrypt_key, encrypt_key, sms_account

TEMPLATE_RE = re.compile(r'^[A-Za-z0-9_-]{1,100}$')
API_KEY_RE = re.compile(r'^[A-Za-z0-9+/=_-]{16,200}$')


class SmsAccountSerializer(serializers.ModelSerializer):
    has_key = serializers.SerializerMethodField()

    class Meta:
        model = PortalSmsAccount
        fields = ('provider', 'template', 'is_active', 'has_key', 'last_check_at', 'last_check_ok',
                  'remain_credit', 'last_error_code', 'last_error_at', 'updated_at')

    def get_has_key(self, obj):
        return bool(obj.api_key_encrypted)


class SmsAccountInputSerializer(serializers.Serializer):
    template = serializers.CharField(max_length=100, trim_whitespace=True)
    api_key = serializers.CharField(max_length=200, required=False, allow_blank=True, trim_whitespace=True,
                                    write_only=True)
    is_active = serializers.BooleanField(required=False, default=True)

    def validate_template(self, value):
        if not TEMPLATE_RE.match(value):
            raise ValidationError('نام الگو فقط حرف و رقم انگلیسی، خط تیره و زیرخط است.')
        return value

    def validate_api_key(self, value):
        if value and not API_KEY_RE.match(value):
            raise ValidationError('کلید API درست نیست؛ آن را کامل و بی‌فاصله از پنل کاوه‌نگار کپی کنید.')
        return value


def _company_for_sms(request):
    """شرکت جاری، اگر همان شرکت پرتال باشد و کاربر مجوز تنظیمات داشته باشد؛ وگرنه None."""
    company = current_company(request)
    require_settings_perm(request, company)
    target = portal_company()
    return company if target is not None and target.pk == company.pk else None


def _payload(account):
    if account is None:
        return {'available': True, 'configured': False}
    return {'available': True, 'configured': True, **SmsAccountSerializer(account).data}


def _audit(request, company, action, account, event, extra):
    log_audit_event('energy', action, user=request.user, company_id=company.pk,
                    target_model='PortalSmsAccount', target_object_id=str(account.pk),
                    target_repr='حساب پیامک پرتال', details={'event': event, **extra})


class PortalSmsAccountView(APIView):
    permission_classes = [IsAuthenticated]

    def get_throttles(self):
        return [AccountThrottle() if self.request.method != 'GET' else ReadThrottle()]

    def get(self, request):
        company = _company_for_sms(request)
        if company is None:
            return Response({'available': False})
        return Response(_payload(sms_account()))

    def put(self, request):
        company = _company_for_sms(request)
        if company is None:
            return Response({'available': False}, status=409)
        data = SmsAccountInputSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        api_key = data.validated_data.get('api_key') or ''
        with transaction.atomic():
            # قفل ردیف: دو ذخیره‌ی هم‌زمان کلید تازه‌ی دیگری را با رونوشت کهنه بازنویسی نکنند
            _row, created = PortalSmsAccount.objects.get_or_create(pk=1)
            account = PortalSmsAccount.objects.select_for_update().get(pk=1)
            if not api_key and not account.api_key_encrypted:
                raise ValidationError({'api_key': 'کلید API کاوه‌نگار را وارد کنید.'})
            before = None if created else {'template': account.template, 'is_active': account.is_active}
            account.template = data.validated_data['template']
            account.is_active = data.validated_data.get('is_active', True)
            fields = ['template', 'is_active', 'updated_by', 'updated_at']
            if api_key:
                account.api_key_encrypted = encrypt_key(api_key)
                # کلید تازه یعنی نتیجه‌ی بررسی قبلی دیگر معتبر نیست
                account.last_check_at = account.last_check_ok = account.remain_credit = None
                fields += ['api_key_encrypted', 'last_check_at', 'last_check_ok', 'remain_credit']
            account.updated_by = request.user
            account.save(update_fields=fields)
        _audit(request, company, 'CREATE' if created else 'UPDATE', account, 'PORTAL_SMS_ACCOUNT_SAVE',
               {'before': before, 'template': account.template, 'is_active': account.is_active,
                'key_changed': bool(api_key)})
        return Response(_payload(account))


class PortalSmsAccountTestView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [AccountThrottle]

    def post(self, request):
        from .kavenegar import KavenegarClient, KavenegarError
        company = _company_for_sms(request)
        if company is None:
            return Response({'available': False}, status=409)
        account = sms_account()
        api_key = decrypt_key(account)
        if account is None or not api_key:
            return Response({'code': 'NOT_CONFIGURED', 'detail': 'اول کلید API را ذخیره کنید.'}, status=409)
        now = timezone.now()
        # نتیجه فقط روی همان کلیدی می‌نشیند که بررسی شد (اگر در این میان کلید عوض شد، چیزی نوشته نمی‌شود)
        same_key = PortalSmsAccount.objects.filter(pk=account.pk, api_key_encrypted=account.api_key_encrypted)
        try:
            credit = KavenegarClient(api_key).remain_credit()
        except KavenegarError as exc:
            same_key.update(last_check_at=now, last_check_ok=False, last_error_code=exc.code, last_error_at=now)
            ok, error = False, exc.code
        else:
            same_key.update(last_check_at=now, last_check_ok=True, remain_credit=credit)
            ok, error = True, ''
        account.refresh_from_db()
        _audit(request, company, 'UPDATE', account, 'PORTAL_SMS_ACCOUNT_TEST', {'ok': ok, 'error': error})
        return Response(_payload(account))
