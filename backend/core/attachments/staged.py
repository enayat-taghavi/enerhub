"""
بارگذاری ادامه‌پذیر (طرح حسابداری آفلاین‌محور، بند ۳.۲، گام ۵-الف).

- `create_staged`: ساخت ردیف `StagedUpload` (یا برگرداندن همان ردیف برای همان مالک و همان upload_id)؛
- `append_chunk`: نوشتن یک تکه با `Content-Range`؛ فقط تکهٔ پشت سرِ آخرین بایت دریافتی پذیرفته می‌شود؛
- `take_staged_file`: برداشتن فایل کامل در همان تراکنشِ ذخیرهٔ کار اصلی (مالک + شرکت فعال + کامل)؛
- `StagedFileFieldsMixin`: ویوست‌هایی که فیلد فایل دارند به‌جای فایل `<فیلد>_upload_id` هم می‌پذیرند؛
- `purge_staged_uploads`: قدم زمان‌بند؛ بارگذاری برداشته‌نشده پس از ۳۰ روز و رونوشت برداشته‌شده پس از یک روز پاک می‌شود.

شرکت هر بارگذاری از سرتیتر X-Company-ID همان درخواست است که AuditContextMiddleware دسترسی کاربر به آن را
پیش‌تر سنجیده است؛ برداشتن فقط در همان شرکت ممکن است.
"""
import hashlib
import os
import re
import uuid
from datetime import timedelta
from types import SimpleNamespace

from django.conf import settings
from django.core.files.base import ContentFile
from django.db import IntegrityError, transaction
from django.http import QueryDict
from django.utils import timezone
from rest_framework import serializers

from common.serializer_fields import ALLOWED_DOCUMENT_EXTENSIONS, validate_uploaded_document
from communications.previews import AUDIO_EXTENSIONS

from .models import StagedUpload

UPLOAD_ID_SUFFIX = '_upload_id'
CHUNK_MAX_BYTES = 1024 * 1024  # کلاینت تکه‌های ۵۱۲ کیلوبایتی می‌فرستد؛ سقف سرور کمی بازتر است
UNTAKEN_RETENTION = timedelta(days=30)
TAKEN_RETENTION = timedelta(days=1)
PURGE_BATCH = 200
STAGED_DIR = 'staged_uploads'

_SHA_RE = re.compile(r'^[0-9a-f]{64}$')
_RANGE_RE = re.compile(r'^bytes (\d+)-(\d+)/(\d+)$')


class StagedUploadError(Exception):
    """خطای قابل گزارش به کلاینت: status و بدنهٔ پاسخ."""

    def __init__(self, status, code, detail, **extra):
        super().__init__(detail)
        self.status = status
        self.body = {'detail': detail, 'code': code, **extra}


def request_company_id(request):
    """شرکت فعال درخواست فقط از سرتیتر X-Company-ID (دسترسی آن را میان‌افزار پیش‌تر سنجیده است)."""
    raw = (request.META.get('HTTP_X_COMPANY_ID') or '').strip()
    return int(raw) if raw.isdigit() else None


def parse_upload_id(value):
    try:
        return uuid.UUID(str(value).strip())
    except (TypeError, ValueError, AttributeError):
        return None


def _abs_path(name):
    return os.path.join(str(settings.MEDIA_ROOT), name)


def serialize(obj):
    return {
        'upload_id': str(obj.upload_id), 'name': obj.original_name, 'size': obj.size, 'sha256': obj.sha256,
        'received_bytes': obj.received_bytes, 'status': obj.status,
    }


def owned_queryset(request):
    """فقط بارگذاری‌های خود کاربر و در شرکت فعال همین درخواست."""
    return StagedUpload.objects.filter(owner=request.user, company_id=request_company_id(request))


def create_staged(request, data):
    """خروجی: (ردیف، تازه ساخته شد؟). همان upload_id با نام/حجم/چکیدهٔ دیگر ⇒ ۴۰۹."""
    upload_id = parse_upload_id(data.get('upload_id'))
    if upload_id is None:
        raise StagedUploadError(400, 'upload_id_invalid', 'شناسهٔ بارگذاری نامعتبر است.')
    name = os.path.basename(str(data.get('name') or '').replace('\\', '/')).strip()[:255]
    try:
        size = int(data.get('size'))
    except (TypeError, ValueError):
        size = 0
    sha256 = str(data.get('sha256') or '').strip().lower()
    if not name or size < 1 or not _SHA_RE.match(sha256):
        raise StagedUploadError(400, 'upload_meta_invalid', 'نام، حجم یا چکیدهٔ فایل نامعتبر است.')
    allowed = tuple(dict.fromkeys((*ALLOWED_DOCUMENT_EXTENSIONS, *AUDIO_EXTENSIONS)))
    try:
        # همان سقف حجم و پسوندهای مجاز پیوست‌ها یا صدا، پیش از فرستادن حتی یک تکه
        validate_uploaded_document(SimpleNamespace(name=name, size=size), allowed_exts=allowed)
    except serializers.ValidationError as exc:
        detail = exc.detail[0] if isinstance(exc.detail, list) and exc.detail else str(exc.detail)
        raise StagedUploadError(400, 'upload_file_rejected', str(detail))

    company_id = request_company_id(request)
    existing = StagedUpload.objects.filter(owner=request.user, upload_id=upload_id).first()
    if existing is None:
        rel = f'{STAGED_DIR}/{request.user.pk}/{upload_id}.part'
        try:
            with transaction.atomic():
                obj = StagedUpload.objects.create(
                    owner=request.user, company_id=company_id, upload_id=upload_id, original_name=name, size=size,
                    sha256=sha256, file=rel,
                )
        except IntegrityError:
            existing = StagedUpload.objects.filter(owner=request.user, upload_id=upload_id).first()
            if existing is None:
                raise
        else:
            path = _abs_path(rel)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            open(path, 'wb').close()
            return obj, True
    if (existing.company_id != company_id or existing.original_name != name or existing.size != size
            or existing.sha256 != sha256):
        raise StagedUploadError(409, 'upload_id_conflict', 'این شناسهٔ بارگذاری پیش‌تر برای فایل دیگری به کار رفته است.')
    return existing, False


def parse_content_range(header):
    m = _RANGE_RE.match((header or '').strip())
    if not m:
        raise StagedUploadError(400, 'content_range_invalid', 'سرتیتر Content-Range نامعتبر است.')
    start, end, total = (int(g) for g in m.groups())
    if end < start:
        raise StagedUploadError(400, 'content_range_invalid', 'سرتیتر Content-Range نامعتبر است.')
    return start, end, total


def _file_sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as fh:
        for block in iter(lambda: fh.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def append_chunk(request, upload_id, content_range, chunk):
    """
    یک تکه را می‌نویسد و ردیف تازه را برمی‌گرداند. تکهٔ تکراریِ پیش‌تر دریافت‌شده یا بارگذاری کامل ⇒ همان وضعیت
    (بی‌اثر، برای ارسال دوباره پس از پاسخ گم‌شده). تکهٔ نه‌پشت‌سرِ دریافتی ⇒ ۴۱۶ با received_bytes.
    """
    start, end, total = parse_content_range(content_range)
    mismatch = False
    with transaction.atomic():
        obj = owned_queryset(request).select_for_update().filter(upload_id=upload_id).first()
        if obj is None:
            raise StagedUploadError(404, 'upload_not_found', 'بارگذاری پیدا نشد.')
        if total != obj.size:
            raise StagedUploadError(400, 'content_range_invalid', 'حجم کل با بارگذاری یکی نیست.')
        if obj.status != StagedUpload.STATUS_RECEIVING or end < obj.received_bytes:
            return obj
        if start != obj.received_bytes:
            raise StagedUploadError(416, 'range_mismatch', 'این تکه پشت سر آخرین بخش دریافتی نیست.',
                                    received_bytes=obj.received_bytes)
        length = end - start + 1
        if end >= obj.size or length > CHUNK_MAX_BYTES or len(chunk) != length:
            raise StagedUploadError(400, 'chunk_invalid', 'اندازهٔ تکه با Content-Range یکی نیست.')
        path = _abs_path(obj.file.name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        mode = 'r+b' if os.path.exists(path) else 'wb'
        with open(path, mode) as fh:
            # بایت‌های نوشته‌شدهٔ تلاش ناتمام قبلی (پس از received_bytes) کنار می‌روند
            fh.truncate(start)
            fh.seek(start)
            fh.write(chunk)
        obj.received_bytes = end + 1
        if obj.received_bytes == obj.size:
            if _file_sha256(path) != obj.sha256:
                # فایل خراب: از اول؛ کلاینت نسخهٔ کامل خودش را دارد
                with open(path, 'r+b') as fh:
                    fh.truncate(0)
                obj.received_bytes = 0
                mismatch = True
            else:
                obj.status = StagedUpload.STATUS_COMPLETE
        obj.save(update_fields=['received_bytes', 'status', 'updated_at'])
    if mismatch:
        # پس از تراکنش پرتاب می‌شود تا صفر شدن received_bytes با فایل خالی‌شده هم‌خوان بماند
        raise StagedUploadError(409, 'sha256_mismatch', 'چکیدهٔ فایل دریافتی یکی نیست؛ بارگذاری از اول.',
                                received_bytes=0)
    return obj


def take_staged_file(request, upload_id, field='file', *, allowed_exts=None, max_size_bytes=None):
    """
    فایل کامل بارگذاری (مالک = کاربر درخواست، در شرکت فعال درخواست) را برمی‌دارد و ردیف را «برداشته‌شده» می‌کند.
    باید درون تراکنش ذخیرهٔ کار اصلی صدا زده شود تا با شکست کار، برداشتن هم برگردد.
    خطا: ValidationError روی همان فیلد (۴۰۰).
    """
    if not transaction.get_connection().in_atomic_block:
        raise RuntimeError('take_staged_file must run inside the business transaction')
    uid = parse_upload_id(upload_id)
    obj = owned_queryset(request).select_for_update().filter(upload_id=uid).first() if uid else None
    if obj is None:
        raise serializers.ValidationError({field: ['فایل بارگذاری‌شده پیدا نشد.'], 'code': 'upload_not_found'})
    if obj.status == StagedUpload.STATUS_RECEIVING:
        raise serializers.ValidationError({field: ['بارگذاری فایل هنوز کامل نشده است.'], 'code': 'upload_incomplete'})
    if obj.status == StagedUpload.STATUS_TAKEN:
        raise serializers.ValidationError({field: ['این فایل پیش‌تر به سند دیگری پیوست شده است.'],
                                           'code': 'upload_taken'})
    with open(_abs_path(obj.file.name), 'rb') as fh:
        content = ContentFile(fh.read(), name=obj.original_name)
    if content.size != obj.size:
        raise serializers.ValidationError({field: ['فایل بارگذاری‌شده ناقص است.'], 'code': 'upload_incomplete'})
    kwargs = {}
    if allowed_exts is not None:
        kwargs['allowed_exts'] = allowed_exts
    if max_size_bytes is not None:
        kwargs['max_size_bytes'] = max_size_bytes
    validate_uploaded_document(content, **kwargs)
    obj.status = StagedUpload.STATUS_TAKEN
    obj.taken_at = timezone.now()
    obj.save(update_fields=['status', 'taken_at', 'updated_at'])
    return content


def _mutable_copy(data):
    if isinstance(data, QueryDict):
        copy = QueryDict(mutable=True)
        for key, values in data.lists():
            copy.setlist(key, values)
        return copy
    return dict(data)


class StagedFileFieldsMixin:
    """
    ویوست با فیلد فایل: اگر بدنه به‌جای فایل `<فیلد>_upload_id` داشته باشد، فایل بارگذاری موقت در همان تراکنش
    ساخت/ویرایش برداشته و جای فیلد گذاشته می‌شود. پاسخ ۴xx (برگشتی، نه پرتاب‌شده) هم تراکنش را برمی‌گرداند تا
    بارگذاری برای ارسال دوباره آزاد بماند.
    """
    staged_file_fields = ()

    def _with_staged_files(self, handler, request, *args, **kwargs):
        data = request.data
        ids = {}
        if hasattr(data, 'get'):
            for name in self.staged_file_fields:
                value = data.get(name + UPLOAD_ID_SUFFIX)
                if value not in (None, ''):
                    ids[name] = value
        if not ids:
            return handler(request, *args, **kwargs)
        with transaction.atomic():
            replaced = _mutable_copy(data)
            for name, value in ids.items():
                if request.FILES.get(name):
                    raise serializers.ValidationError({name: ['فقط یکی از فایل یا شناسهٔ بارگذاری را بفرستید.']})
                replaced[name] = take_staged_file(request, value, field=name)
                replaced.pop(name + UPLOAD_ID_SUFFIX, None)
            request._full_data = replaced
            response = handler(request, *args, **kwargs)
            if response.status_code >= 400:
                transaction.set_rollback(True)
            return response

    def create(self, request, *args, **kwargs):
        return self._with_staged_files(super().create, request, *args, **kwargs)

    def update(self, request, *args, **kwargs):
        return self._with_staged_files(super().update, request, *args, **kwargs)


def take_from_request(request, field, *, allowed_exts=None, max_size_bytes=None):
    """برای APIView ساده: فایل خود درخواست، وگرنه `<فیلد>_upload_id` (درون تراکنش صدازننده)، وگرنه None."""
    upload = request.FILES.get(field)
    upload_id = request.data.get(field + UPLOAD_ID_SUFFIX) if hasattr(request.data, 'get') else None
    if upload and upload_id:
        raise serializers.ValidationError({field: ['فقط یکی از فایل یا شناسهٔ بارگذاری را بفرستید.']})
    if upload:
        if allowed_exts is not None or max_size_bytes is not None:
            kwargs = {}
            if allowed_exts is not None:
                kwargs['allowed_exts'] = allowed_exts
            if max_size_bytes is not None:
                kwargs['max_size_bytes'] = max_size_bytes
            validate_uploaded_document(upload, **kwargs)
        return upload
    if upload_id in (None, ''):
        return None
    return take_staged_file(
        request, upload_id, field=field, allowed_exts=allowed_exts, max_size_bytes=max_size_bytes
    )


def purge_staged_uploads(now=None, today=None):
    """قدم زمان‌بند: پاک کردن بارگذاری برداشته‌نشدهٔ کهنه و رونوشت برداشته‌شده (فایل اصلی روی سند مانده است)."""
    now = now or timezone.now()
    stale = (StagedUpload.objects.exclude(status=StagedUpload.STATUS_TAKEN)
             .filter(created_at__lt=now - UNTAKEN_RETENTION))
    taken = StagedUpload.objects.filter(status=StagedUpload.STATUS_TAKEN, taken_at__lt=now - TAKEN_RETENTION)
    removed = 0
    for qs in (stale, taken):
        for obj in list(qs.order_by('pk')[:PURGE_BATCH]):
            name = obj.file.name
            obj.delete()
            if name:
                try:
                    os.remove(_abs_path(name))
                except FileNotFoundError:
                    pass
            removed += 1
    return removed
