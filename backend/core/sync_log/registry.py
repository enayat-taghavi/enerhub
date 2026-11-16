"""
ثبت‌نام مشترک دفتر تغییرها (sync_registry، طرح حسابداری آفلاین‌محور بند ۳.۴).

هر ماژول در `ready()` خودش مدل‌هایش را ثبت می‌کند:

    register(Model, 'doc_type', scope='finance', viewset=ListViewSet, company_of=..., section_of=..., owner_of=...)

- ثبت تغییر در همان تراکنشِ ذخیره/حذف انجام می‌شود (post_save/post_delete)؛ تراکنش برگشتی ردیفی نمی‌گذارد.
- خروجی sync/pull با `viewset` همان صفحهٔ فهرست ساخته می‌شود (همان get_queryset و همان سریالایزر)، پس
  هرگز از صفحه‌ها گشاده‌تر نیست.
- به‌روزرسانی گروهی (`queryset.update`) سیگنال ندارد؛ فراخوان باید `record_ids` را صدا بزند.
- هسته نام هیچ نوع سندی را نمی‌داند؛ doc_type دادهٔ ماژول است.
"""
import logging
from dataclasses import dataclass, field
from typing import Callable, Optional

from django.db.models.signals import post_delete, post_save

logger = logging.getLogger(__name__)


@dataclass
class SyncEntry:
    model: type
    doc_type: str
    scope: str
    viewset: type
    company_of: Callable
    section_of: Optional[Callable] = None
    owner_of: Optional[Callable] = None
    # سندهای ثبت‌شدهٔ دیگری که با تغییر این سند عوض می‌شوند (مثلاً جمع صورت‌حساب با تغییر ردیف)
    related: Optional[Callable] = None
    # تنگ‌کردن «بستهٔ کاری» بار اول روی queryset صفحه: (qs, user) → qs
    bootstrap: Optional[Callable] = None
    extra: dict = field(default_factory=dict)


_ENTRIES: dict = {}       # doc_type → SyncEntry
_BY_MODEL: dict = {}      # model → [SyncEntry] (one model may feed several doc types)
_CHILDREN: dict = {}      # model فرزند → تابع سندهای والد


def register(model, doc_type, *, scope, viewset, company_of, section_of=None, owner_of=None, related=None,
             bootstrap=None):
    if doc_type in _ENTRIES and _ENTRIES[doc_type].model is not model:
        raise ValueError(f'doc_type تکراری در دفتر تغییرها: {doc_type}')
    entry = SyncEntry(model=model, doc_type=doc_type, scope=scope, viewset=viewset, company_of=company_of,
                      section_of=section_of, owner_of=owner_of, related=related, bootstrap=bootstrap)
    _ENTRIES[doc_type] = entry
    _BY_MODEL[model] = [e for e in _BY_MODEL.get(model, []) if e.doc_type != doc_type] + [entry]
    # one receiver per model: record() already writes every doc type of that model
    key = f'{model._meta.app_label}_{model._meta.model_name}'
    post_save.connect(_on_save, sender=model, dispatch_uid=f'sync_log_save_{key}')
    post_delete.connect(_on_delete, sender=model, dispatch_uid=f'sync_log_delete_{key}')
    return entry


def register_child(model, parents_of):
    """مدل فرزند (ردیف فاکتور، پرداخت…): هر ذخیره یا حذفش سندهای والدِ ثبت‌شده را «تغییرکرده» ثبت می‌کند."""
    _CHILDREN[model] = parents_of
    key = f'{model._meta.app_label}_{model._meta.model_name}'
    post_save.connect(_on_child_change, sender=model, dispatch_uid=f'sync_log_child_save_{key}')
    post_delete.connect(_on_child_change, sender=model, dispatch_uid=f'sync_log_child_delete_{key}')


def entries_for_scope(scope):
    return [e for e in _ENTRIES.values() if e.scope == scope]


def entry_for(doc_type):
    return _ENTRIES.get(doc_type)


def _call(fn, instance):
    if fn is None:
        return None
    try:
        return fn(instance)
    except Exception:  # سند نیمه‌حذف یا رابطهٔ خالی؛ فقط کلید دامنه خالی می‌ماند
        logger.debug('sync_log: scope key failed for %r', instance, exc_info=True)
        return None


def _row(entry, instance, action):
    from .models import SyncChange
    try:
        company_id = int(_call(entry.company_of, instance) or 0)
    except (TypeError, ValueError):
        company_id = 0
    if not company_id:
        # سند بی‌شرکت به هیچ کاربری نمی‌رسد (مثل رویداد زنده، ص۲)
        logger.warning('sync_log: %s/%s بی‌شرکت ثبت نشد', entry.doc_type, instance.pk)
        return None
    return SyncChange(company_id=company_id, doc_type=entry.doc_type, doc_id=instance.pk, action=action,
                      section_id=_call(entry.section_of, instance), owner_id=_call(entry.owner_of, instance))


def _related_rows(entry, instance, seen):
    rows = []
    for other in (_call(entry.related, instance) or ()):
        if other is None or other.pk is None:
            continue
        for other_entry in _BY_MODEL.get(type(other), ()):
            if (other_entry.doc_type, other.pk) in seen:
                continue
            seen.add((other_entry.doc_type, other.pk))
            row = _row(other_entry, other, 'upsert')
            if row is not None:
                rows.append(row)
    return rows


def record(instance, action='upsert'):
    """تغییر یک سند ثبت‌شده (و سندهای وابسته‌اش) را در تراکنش جاری در دفتر می‌نویسد."""
    from .models import SyncChange
    entries = _BY_MODEL.get(type(instance), ())
    if not entries or instance.pk is None:
        return
    seen = {(entry.doc_type, instance.pk) for entry in entries}
    rows = []
    for entry in entries:
        row = _row(entry, instance, action)
        if row is not None:
            rows.append(row)
        rows.extend(_related_rows(entry, instance, seen))
    if rows:
        SyncChange.objects.bulk_create(rows)
        # گام ۹: نشانهٔ زندهٔ «دفتر جلو رفت» برای هر شرکت پس از commit
        from .live import note
        for row in rows:
            note(row.company_id, row.id)


def record_ids(model, ids):
    """پس از `queryset.update(...)` (بی‌سیگنال): همان سندها را «تغییرکرده» ثبت می‌کند."""
    ids = [i for i in ids if i is not None]
    if not ids or model not in _BY_MODEL:
        return
    for instance in model.objects.filter(pk__in=ids):
        record(instance)


def _on_save(sender, instance, raw=False, **kwargs):
    if raw:
        return
    record(instance)


def _on_delete(sender, instance, **kwargs):
    record(instance, action='delete')


def _on_child_change(sender, instance, raw=False, **kwargs):
    if raw:
        return
    parents_of = _CHILDREN.get(sender)
    for parent in (_call(parents_of, instance) or ()):
        if parent is not None and parent.pk is not None:
            record(parent)
