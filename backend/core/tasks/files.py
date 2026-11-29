"""
کمک‌کننده‌های دریافت و پیوست‌کردن فایل و پیام صوتی کارها (بخش ۴.۵ طرح کارها).
"""
from rest_framework import serializers

from attachments.services import create_attachment, read_upload
from attachments.staged import take_from_request
from common.serializer_fields import MAX_DOCUMENT_SIZE_BYTES
from communications.previews import AUDIO_EXTENSIONS, voice_duration_from_name

from .engine_bridge import TASK_ENTITY
from .errors import TaskError
from .models import TaskEventFile, TaskEventFileKind

MAX_TASK_FILE_BYTES = MAX_DOCUMENT_SIZE_BYTES
TASK_FILE_FIELDS = tuple(f'file_{i}' for i in range(10))


def _validation_to_task_error(exc):
    detail = getattr(exc, 'detail', exc)
    code = 'invalid_file'
    msg = 'فایل نامعتبر است.'
    if isinstance(detail, dict):
        raw_code = detail.get('code')
        if raw_code:
            code = str(raw_code[0] if isinstance(raw_code, list) else raw_code)
        for key, val in detail.items():
            if key == 'code':
                continue
            if isinstance(val, list) and val:
                msg = str(val[0])
            else:
                msg = str(val)
            break
    elif isinstance(detail, list) and detail:
        msg = str(detail[0])
    elif detail:
        msg = str(detail)
    return TaskError(msg, status=400, code=code)


def _take_single_upload(request, field, *, allowed_exts=None):
    files = getattr(request, 'FILES', None)
    if files is not None and hasattr(files, 'getlist') and len(files.getlist(field)) > 1:
        raise TaskError('در هر فیلد فقط یک فایل مجاز است.', status=400, code='invalid_file')
    try:
        upload = take_from_request(
            request,
            field,
            allowed_exts=allowed_exts,
            max_size_bytes=MAX_TASK_FILE_BYTES,
        )
    except serializers.ValidationError as exc:
        raise _validation_to_task_error(exc) from exc
    if upload is None:
        return None, None
    try:
        meta = read_upload(
            upload,
            allowed_exts=allowed_exts,
            max_size_bytes=MAX_TASK_FILE_BYTES,
        )
    except serializers.ValidationError as exc:
        raise _validation_to_task_error(exc) from exc
    return upload, meta


def collect_files(request) -> list:
    """
    خواندن فایل صوتی (`voice`، حداکثر یک مورد) و فایل‌های پیوست (`file_0` تا `file_9`)
    از درخواست (بخش چندبخشی یا `<field>_upload_id` بارگذاری ادامه‌پذیر).
    """
    collected = []
    voice_upload, voice_meta = _take_single_upload(request, 'voice', allowed_exts=AUDIO_EXTENSIONS)
    if voice_upload is not None:
        name = (voice_meta or {}).get('original_name') or getattr(voice_upload, 'name', '')
        collected.append({
            'kind': TaskEventFileKind.VOICE,
            'upload': voice_upload,
            'duration_seconds': voice_duration_from_name(name),
            'meta': voice_meta,
        })

    for field in TASK_FILE_FIELDS:
        doc_upload, doc_meta = _take_single_upload(request, field)
        if doc_upload is not None:
            collected.append({
                'kind': TaskEventFileKind.FILE,
                'upload': doc_upload,
                'duration_seconds': None,
                'meta': doc_meta,
            })

    return collected


def attach_files(user, task, event, files):
    """
    ساخت پیوست‌های هسته (`entity_kind='tasks_task'`) و ردیف‌های `TaskEventFile` به ترتیب ورودی.
    """
    if not files:
        return []
    created = []
    for idx, item in enumerate(files):
        kind = item['kind']
        upload = item['upload']
        duration_seconds = item.get('duration_seconds')
        meta = item.get('meta')
        if kind not in (TaskEventFileKind.VOICE, TaskEventFileKind.FILE):
            raise TaskError('نوع فایل نامعتبر است.', status=400, code='invalid_file')
        allowed_exts = AUDIO_EXTENSIONS if kind == TaskEventFileKind.VOICE else None
        try:
            attachment = create_attachment(
                user,
                TASK_ENTITY,
                str(task.pk),
                upload,
                label=kind,
                order=idx,
                meta=meta,
                allowed_exts=allowed_exts,
                max_size_bytes=MAX_TASK_FILE_BYTES,
            )
        except serializers.ValidationError as exc:
            raise _validation_to_task_error(exc) from exc
        event_file = TaskEventFile.objects.create(
            event=event,
            attachment=attachment,
            kind=kind,
            duration_seconds=duration_seconds if kind == TaskEventFileKind.VOICE else None,
            order=idx,
        )
        created.append(event_file)
    return created
