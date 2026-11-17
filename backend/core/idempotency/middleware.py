"""
لایهٔ مشترک کلید یکتایی (طرح حسابداری آفلاین‌محور، بند ۳.۳).

هر درخواست تغییر (POST/PUT/PATCH/DELETE) زیر /api/ که سرتیتر Idempotency-Key دارد و کاربرش شناخته است:
  - بار اول: کار و ثبت پاسخ در یک تراکنش انجام می‌شود؛
  - بار دوم با همان کلید و همان درخواست: همان پاسخ قبلی برمی‌گردد (سرتیتر Idempotent-Replay)، بدون انجام دوباره؛
  - همان کلید با درخواست دیگر (روش، مسیر، شرکت یا بدنهٔ متفاوت): 409 با کد idempotency_conflict؛
  - درخواست هم‌زمان با همان کلید: درج دوم روی قید یکتا منتظر می‌ماند تا اولی تمام شود، سپس پاسخ اولی را می‌گیرد.
پاسخ 5xx هیچ چیز نگه نمی‌دارد (تراکنش برمی‌گردد) تا ارسال دوباره واقعاً اجرا شود. پاسخ‌های «دوباره بفرست»
(401، 403، 408، 425، 429) هم ذخیره نمی‌شوند، چون کاربر پس از نوسازی نشست یا دسترسی باید بتواند همان کار را بفرستد.
این میان‌افزار پس از AuditContextMiddleware می‌نشیند که کاربر JWT و دسترسی سرتیتر X-Company-ID را پیش‌تر سنجیده است.
"""
import hashlib
import hmac
import json
import logging
from datetime import timedelta

from django.conf import settings
from django.db import IntegrityError, transaction
from django.http import HttpResponse, JsonResponse
from django.utils import timezone

logger = logging.getLogger(__name__)

UNSAFE_METHODS = frozenset({'POST', 'PUT', 'PATCH', 'DELETE'})
KEY_MIN_LEN = 8
KEY_MAX_LEN = 100
NOT_STORED_STATUSES = frozenset({401, 403, 408, 425, 429})
REPLAY_HEADER = 'Idempotent-Replay'
RETENTION = timedelta(days=180)


def _applies(request) -> bool:
    if request.method not in UNSAFE_METHODS:
        return False
    path = request.path or ''
    if not path.startswith('/api/'):
        return False
    lowered = path.lower()
    return '/auth/' not in lowered and '/token' not in lowered


def _body_fingerprint(request) -> str:
    content_type = (request.META.get('CONTENT_TYPE') or '').split(';')[0].strip().lower()
    if content_type.startswith('multipart/'):
        # بدنهٔ چندبخشی خوانده نمی‌شود (فایل بزرگ، مرز تصادفی هر ارسال)؛ روش، مسیر و شرکت کافی است.
        return 'multipart'
    raw = request.body or b''
    if content_type == 'application/json' and raw:
        try:
            return json.dumps(json.loads(raw), sort_keys=True, ensure_ascii=False, separators=(',', ':'))
        except (ValueError, UnicodeDecodeError):
            pass
    return raw.decode('utf-8', errors='replace')


def _fingerprint_payload(request) -> bytes:
    # X-Active-Role/X-Active-App عمداً بیرون‌اند: کاربر ممکن است میان دو تلاش صف نقش فعالش را عوض کند و
    # آن نباید کار صف را به «تعارض» (۴۰۹ ⇒ صندوق خطا) بفرستد.
    company = (request.META.get('HTTP_X_COMPANY_ID') or '').strip()
    warehouse = (request.META.get('HTTP_X_WAREHOUSE_ID') or '').strip()
    parts = [request.method, request.get_full_path(), company, warehouse, _body_fingerprint(request)]
    return '\n'.join(parts).encode('utf-8')


def request_fingerprint(request) -> str:
    """
    HMAC-SHA256 با کلید سرور: بدنه‌ای کوتاه و قابل حدس (کد تأیید پنج‌رقمی، رمز) از روی درهم ذخیره‌شده
    بازسازی نمی‌شود.
    """
    key = settings.SECRET_KEY.encode('utf-8')
    return hmac.new(key, _fingerprint_payload(request), hashlib.sha256).hexdigest()


def legacy_request_fingerprint(request) -> str:
    """
    درهم sha256 بی‌کلید نسخه‌های پیشین. فقط برای مقایسه با ردیف‌های قدیمی خوانده می‌شود و دیگر ذخیره نمی‌شود،
    تا کاری که پیش از به‌روزرسانی در صف آفلاین مانده با ارسال دوباره ۴۰۹ نگیرد و از صف حذف نشود.
    پس از گذشت RETENTION از استقرار نسخهٔ HMAC، هیچ ردیف قدیمی نمانده و این تابع برداشتنی است.
    """
    return hashlib.sha256(_fingerprint_payload(request)).hexdigest()


def _same_request(record, request, fingerprint) -> bool:
    stored = record.body_hash or ''
    if hmac.compare_digest(stored, fingerprint):
        return True
    return hmac.compare_digest(stored, legacy_request_fingerprint(request))


def _replay_denied(request):
    """
    پاسخ تکراری بدون اجرای نما برمی‌گردد؛ پس همان بررسی توکنِ DRF (دامنهٔ برنامهٔ توکن و تغییر رمز پس از
    صدور توکن) این‌جا دوباره انجام می‌شود. خطا ⇒ همان 401/403، و ردیف ذخیره‌شده دست نمی‌خورد.
    """
    from rest_framework.exceptions import APIException
    from accounts.authentication import CustomJWTAuthentication
    try:
        if CustomJWTAuthentication().authenticate(request) is None:
            return JsonResponse({'detail': 'ورود لازم است.', 'code': 'not_authenticated'}, status=401)
    except APIException as exc:
        detail = exc.detail if isinstance(exc.detail, (str, list, dict)) else str(exc.detail)
        return JsonResponse({'detail': detail, 'code': exc.get_codes() if hasattr(exc, 'get_codes') else ''},
                            status=exc.status_code, safe=False)
    return None


def _storable(response) -> bool:
    """پاسخ جریانی یا فایل دانلودی نگه داشته نمی‌شود (بازپخش خالی یا سنگین می‌شد)."""
    if getattr(response, 'streaming', False):
        return False
    return 'attachment' not in (response.get('Content-Disposition') or '').lower()


def _company_id(request):
    raw = (request.META.get('HTTP_X_COMPANY_ID') or '').strip()
    return int(raw) if raw.isdigit() else None


def _replay(record):
    response = HttpResponse(
        bytes(record.response_body or b''),
        status=record.response_status,
        content_type=record.response_content_type or 'application/json',
    )
    response[REPLAY_HEADER] = 'true'
    return response


def _conflict():
    return JsonResponse(
        {
            'detail': 'این کلید یکتایی پیش‌تر برای درخواست دیگری به کار رفته است.',
            'code': 'idempotency_conflict',
        },
        status=409,
    )


class IdempotencyMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        raw_key = request.META.get('HTTP_IDEMPOTENCY_KEY')
        if not raw_key or not _applies(request):
            return self.get_response(request)
        user = getattr(request, 'user', None)
        if not user or not getattr(user, 'is_authenticated', False):
            return self.get_response(request)

        key = raw_key.strip()
        if not (KEY_MIN_LEN <= len(key) <= KEY_MAX_LEN):
            return JsonResponse(
                {'detail': 'کلید یکتایی درخواست نامعتبر است.', 'code': 'idempotency_key_invalid'},
                status=400,
            )

        from idempotency.models import IdempotencyRecord

        fingerprint = request_fingerprint(request)
        try:
            with transaction.atomic():
                # نگه‌داری ۱۸۰ روز (بند ۳.۳): کلید کهنه‌تر دیگر بازپخش نمی‌شود
                IdempotencyRecord.objects.filter(
                    user=user, key=key, created_at__lt=timezone.now() - RETENTION
                ).delete()
                record, created = IdempotencyRecord.objects.select_for_update().get_or_create(
                    user=user,
                    key=key,
                    defaults={
                        'method': request.method,
                        'path': request.path[:500],
                        'company_id': _company_id(request),
                        'body_hash': fingerprint,
                        'response_status': 0,
                    },
                )
                if not created:
                    if not _same_request(record, request, fingerprint):
                        return _conflict()
                    return _replay_denied(request) or _replay(record)

                response = self.get_response(request)
                status = getattr(response, 'status_code', 500)
                if status >= 500:
                    # هیچ اثری نماند؛ ارسال دوباره همان کار را از نو اجرا می‌کند.
                    transaction.set_rollback(True)
                    return response
                if status in NOT_STORED_STATUSES or not _storable(response):
                    record.delete()
                    return response
                record.response_status = status
                record.response_body = bytes(response.content)
                record.response_content_type = (response.get('Content-Type') or '')[:200]
                record.save(update_fields=['response_status', 'response_body', 'response_content_type'])
                return response
        except IntegrityError:
            # مسابقهٔ نادر بیرون از get_or_create: ردیف برنده را بخوان و پاسخش را برگردان.
            record = IdempotencyRecord.objects.filter(user=user, key=key).first()
            if record is None:
                logger.warning('Idempotency race without a winner for user %s key %s', user.pk, key)
                return JsonResponse(
                    {'detail': 'درخواست هم‌زمان؛ دوباره بفرستید.', 'code': 'idempotency_in_progress'},
                    status=429,
                    headers={'Retry-After': '2'},
                )
            if not _same_request(record, request, fingerprint):
                return _conflict()
            return _replay_denied(request) or _replay(record)
