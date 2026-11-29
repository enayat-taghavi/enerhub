import logging
import threading
from dataclasses import dataclass
from typing import Callable, Optional

logger = logging.getLogger(__name__)

# همان نام گروه NotificationConsumer (notifications/consumers.py)؛ اینجا تکرار شده تا realtime به channels وابسته نشود
SUPERUSER_GROUP = 'superuser_notifications'
GLOBAL_GROUP = 'global_notifications'


def org_structure_target_groups(company_id=None, global_scope=False, notify_superusers=False):
    """
    گروه‌های مقصد رویداد ساختار سازمانی (درس ا۱ طرح ۲.۲): رویداد شرکتی فقط به کانال همان شرکت می‌رود.
    کانال عمومی فقط با global_scope=True (دادهٔ واقعاً سراسری، مثل طرف‌حساب بی‌شرکت).
    رویدادِ بی‌شرکت و بی‌global_scope به هیچ کانالی نمی‌رود، تا خطای فراخوان به نشت داده نینجامد.
    """
    groups = []
    if company_id:
        groups.append(f'company_{company_id}_notifications')
    elif global_scope:
        groups.append(GLOBAL_GROUP)
    if notify_superusers:
        groups.append(SUPERUSER_GROUP)
    return groups


def broadcast_org_structure_updated(entity_type, action, entity_id=None, name=None, *, company_id=None,
                                    project_id=None, client_tab_id=None, sender_id=None,
                                    global_scope=False, notify_superusers=False):
    """
    ارسال بلادرنگ رویداد تغییرات ساختار سازمانی (شرکت، دسترسی شرکت، پروژه، بخش، انتساب، طرف‌حساب) به وب‌سوکت شرکتی.
    همهٔ پارامترهای پس از name فقط با نام پذیرفته می‌شوند تا شناسهٔ شرکت به‌اشتباه جای پروژه ننشیند (ا۱).
    notify_superusers: رویداد ساخت شرکت که هنوز کسی عضو کانال شرکتی‌اش نیست، به مدیران کل سامانه هم می‌رسد.
    """
    groups = org_structure_target_groups(company_id, global_scope, notify_superusers)
    if not groups:
        logger.warning(f"[WebSocket] org_structure_updated بدون شرکت ارسال نشد: {entity_type}/{action}")
        return
    try:
        from channels.layers import get_channel_layer
        from asgiref.sync import async_to_sync
        channel_layer = get_channel_layer()
        if channel_layer is not None:
            payload = {
                'type': 'send_notification',
                'type_str': 'org_structure_updated',
                'entity_type': entity_type,
                'action': action,            # 'create' | 'update' | 'delete'
                'entity_id': entity_id,
                'name': name,
                'project_id': project_id,
                'company_id': company_id,
                'client_tab_id': client_tab_id,
                'sender_id': sender_id,
                'message': f"ساختار سازمانی ({entity_type}) به‌روزرسانی شد."
            }
            for group in groups:
                async_to_sync(channel_layer.group_send)(group, payload)
    except Exception as e:
        logger.warning(f"[WebSocket] Error broadcasting org_structure_updated: {e}")


# ─── رویداد عمومی «سند تغییر کرد» (ص۶ طرح ۲.۵، طرح تغییر زنده Documents/Live_Updates) ───
#
# خبرهای یک تراکنش جمع می‌شوند و پس از commit می‌روند، برای هر (شرکت، نوع سند، زبانه، فرستنده):
# یک سند همان قالب قدیمی را دارد (doc_id/action/status/section_id)؛ چند سند یک پیام با `docs`
# (هر پیام تا LIVE_DOCS_CHUNK سند) و `doc_id=None`، `action='bulk'`. تراکنش برگشتی هیچ پیامی نمی‌فرستد.
# هرگز به global_notifications نمی‌رود.

LIVE_DOCS_CHUNK = 200
# در ادغام خبرهای یک سند، تغییر مهم‌تر می‌ماند: حذف > ساخت > تغییر وضعیت > ویرایش
_ACTION_RANK = {'deleted': 4, 'created': 3, 'status_changed': 2, 'updated': 1}

_live_local = threading.local()


def _doc_flush_pending(conn):
    """آیا _flush_documents هنوز در صف پس از commit همین اتصال است (تراکنش برنگشته)."""
    for entry in getattr(conn, 'run_on_commit', None) or ():
        try:
            if entry[1] is _flush_documents:
                return True
        except (TypeError, IndexError):
            continue
    return False


def _doc_buffer():
    from django.db import transaction
    buf = getattr(_live_local, 'docs', None)
    # تراکنش پیشین برگشت (فراخوانش دور ریخته شد): خبرهایش فرستاده نمی‌شوند
    if buf is not None and not _doc_flush_pending(transaction.get_connection()):
        buf = None
    if buf is None:
        buf = _live_local.docs = {}
    return buf


def _merge_doc(prev, action, status, section_id):
    if prev is None:
        return {'action': action, 'status': status, 'section_id': section_id}
    keep = prev['action'] if _ACTION_RANK.get(prev['action'], 0) >= _ACTION_RANK.get(action, 0) else action
    return {
        'action': keep,
        'status': status if status is not None else prev['status'],
        'section_id': section_id if section_id is not None else prev['section_id'],
    }


def document_changed_messages(buffer):
    """[(group, payload)] از بافر یک تراکنش؛ تابع خالص برای آزمون."""
    out = []
    for (company_id, doc_type, client_tab_id, sender_id), docs in buffer.items():
        group = f'company_{company_id}_notifications'
        base = {
            'type': 'send_notification',
            'type_str': 'document_changed',
            'doc_type': doc_type,
            'company_id': company_id,
            'client_tab_id': client_tab_id,
            'sender_id': sender_id,
        }
        items = list(docs.items())
        if len(items) == 1:
            doc_id, d = items[0]
            out.append((group, {**base, 'doc_id': doc_id, 'action': d['action'], 'status': d['status'],
                                'section_id': d['section_id']}))
            continue
        for start in range(0, len(items), LIVE_DOCS_CHUNK):
            chunk = items[start:start + LIVE_DOCS_CHUNK]
            out.append((group, {**base, 'doc_id': None, 'action': 'bulk', 'status': None, 'section_id': None,
                                'docs': [{'doc_id': i, 'action': d['action'], 'status': d['status'],
                                          'section_id': d['section_id']} for i, d in chunk]}))
    assert not any(group == GLOBAL_GROUP for group, _ in out)
    return out


def _flush_documents():
    buf = getattr(_live_local, 'docs', None)
    _live_local.docs = None
    if not buf:
        return
    try:
        from channels.layers import get_channel_layer
        from asgiref.sync import async_to_sync
        channel_layer = get_channel_layer()
        if channel_layer is None:
            return
        for group, payload in document_changed_messages(buf):
            async_to_sync(channel_layer.group_send)(group, payload)
    except Exception as e:  # خبر زنده نباید ذخیرهٔ اصلی را بشکند
        logger.warning(f"[WebSocket] Error broadcasting document_changed: {e}")


def broadcast_document_changed(doc_type, doc_id, *, company_id, section_id=None, status=None, action='updated',
                               client_tab_id=None, sender_id=None):
    """
    رویداد عمومی «سند تغییر کرد» برای هر نوع سند ماژول‌ها؛ doc_type دادهٔ ماژول است و هسته نامی از آن نمی‌داند.
    فقط به کانال همان شرکت می‌رود؛ سند بی‌شرکت به هیچ کانالی نمی‌رود (ص۲). پی‌لود فقط شناسه و وضعیت دارد، نه دادهٔ سند؛
    صفحه ردیف را درجا به‌روز می‌کند یا بی‌صدا دوباره می‌خواند (با دامنهٔ دسترسی خود کاربر).
    ارسال پس از commit تراکنش، تا تراکنش برگشتی رویداد دروغ نفرستد؛ چند خبرِ یک سند در یک تراکنش یکی می‌شوند.
    """
    if not company_id:
        logger.warning(f"[WebSocket] document_changed بدون شرکت ارسال نشد: {doc_type}/{doc_id}")
        return
    if client_tab_id is None:
        # شناسهٔ زبانهٔ درخواست جاری (X-Client-Tab-Id) تا زبانهٔ فرستنده رویداد خودش را نادیده بگیرد (ص۱)
        from accounts.middleware import get_current_client_tab_id
        client_tab_id = get_current_client_tab_id()
    from django.db import transaction
    buf = _doc_buffer()
    docs = buf.setdefault((int(company_id), doc_type, client_tab_id, sender_id), {})
    docs[doc_id] = _merge_doc(docs.get(doc_id), action, status, section_id)
    # هر خبر یک فراخوان پس از commit دارد؛ اولی همه را می‌فرستد و بقیه چیزی نمی‌یابند
    transaction.on_commit(_flush_documents)


# ─── ثبت زنده: ذخیره و حذف هر مدل نام‌نویسی‌شده خودکار خبر می‌دهد (طرح تغییر زنده ۴.۱) ───

@dataclass
class LiveEntry:
    model: type
    doc_type: str
    company_of: Callable
    section_of: Optional[Callable] = None
    status_of: Optional[Callable] = None


_LIVE_BY_MODEL: dict = {}   # model → [LiveEntry]


def _live_call(fn, instance):
    if fn is None:
        return None
    try:
        return fn(instance)
    except Exception:  # سند نیمه‌حذف یا رابطهٔ خالی
        logger.debug('live: scope key failed for %r', instance, exc_info=True)
        return None


def _live_emit(instance, action):
    if instance.pk is None:
        return
    for entry in _LIVE_BY_MODEL.get(type(instance), ()):
        try:
            broadcast_document_changed(
                entry.doc_type, instance.pk,
                company_id=_live_call(entry.company_of, instance),
                section_id=_live_call(entry.section_of, instance),
                status=_live_call(entry.status_of, instance),
                action=action,
            )
        except Exception:  # خبر زنده هرگز ذخیره یا حذف کاربر را نمی‌شکند
            logger.warning('live: %s/%s خبر داده نشد', entry.doc_type, instance.pk, exc_info=True)


def _live_on_save(sender, instance, created=False, raw=False, **kwargs):
    if raw:
        return
    _live_emit(instance, 'created' if created else 'updated')


def _live_on_delete(sender, instance, **kwargs):
    _live_emit(instance, 'deleted')


def register_live(model, doc_type, *, company_of, section_of=None, status_of=None):
    """
    مدل صفحه‌دار را نام می‌نویسد: هر ذخیره/حذفش پس از commit یک document_changed امن می‌فرستد.
    یک مدل می‌تواند چند doc_type داشته باشد. `queryset.update`/`bulk_create`/`bulk_update` سیگنال ندارند:
    فراخوان باید `notify_live_ids` را صدا بزند.
    """
    from django.db.models.signals import post_delete, post_save
    entry = LiveEntry(model=model, doc_type=doc_type, company_of=company_of, section_of=section_of,
                      status_of=status_of)
    _LIVE_BY_MODEL[model] = [e for e in _LIVE_BY_MODEL.get(model, []) if e.doc_type != doc_type] + [entry]
    key = f'{model._meta.app_label}_{model._meta.model_name}'
    post_save.connect(_live_on_save, sender=model, dispatch_uid=f'live_save_{key}')
    post_delete.connect(_live_on_delete, sender=model, dispatch_uid=f'live_delete_{key}')
    return entry


def live_doc_types(model):
    return [e.doc_type for e in _LIVE_BY_MODEL.get(model, ())]


def notify_live_ids(model, ids, action='updated'):
    """
    پس از `queryset.update(...)`، `bulk_create` یا `bulk_update` (بی‌سیگنال): همان سندها خبر داده می‌شوند.
    حذف گروهی (`queryset.delete()`) سیگنال post_delete را خودش می‌فرستد و این تابع لازم ندارد.
    ردیف‌ها با `_base_manager` خوانده می‌شوند تا مدیر دامنه‌دار ردیفی را جا نیندازد.
    """
    ids = [i for i in ids if i is not None]
    if not ids or model not in _LIVE_BY_MODEL:
        return
    for instance in model._base_manager.filter(pk__in=ids):
        _live_emit(instance, action)
