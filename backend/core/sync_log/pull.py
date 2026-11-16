"""
موتور مشترک `sync/pull` نسل دوم (بند ۳.۴ طرح حسابداری آفلاین‌محور).

- `since` = آخرین `seq` (شناسهٔ SyncChange) که کلاینت گرفته است؛ خالی یعنی «بار اول» و «بستهٔ کاری» کاربر.
- دید کاربر فقط از `viewset` ثبت‌شدهٔ هر نوع سند می‌آید (همان get_queryset و سریالایزر صفحهٔ فهرست)، برای هر
  شرکت جداگانه با همان سرتیتر X-Company-ID که صفحه‌ها می‌فرستند و بی هیچ پارامتر فیلتری از درخواست.
- فقط شرکت‌هایی که کاربر الان عضو آن‌هاست خوانده می‌شوند؛ رویدادهای دسترسی خود کاربر (owner_id) جدا می‌آیند.
- برای ترتیب تراکنش‌های هم‌زمان، مکان‌نما از ردیف‌های ۳۰ ثانیهٔ آخر جلو نمی‌رود (دوباره خوانده می‌شوند؛
  نوشتن محلی upsert است).
"""
import copy
from contextlib import contextmanager
from datetime import timedelta

from django.db.models import Q
from django.http import QueryDict
from django.utils import timezone
from rest_framework.request import Request

from companies.access import get_user_allowed_companies

from .models import SyncChange
from .registry import entries_for_scope

HOLDBACK = timedelta(seconds=30)
DEFAULT_LIMIT = 500
MAX_LIMIT = 1000
BOOTSTRAP_CAP = 500


def _company_request(request, company_id):
    """کپی درخواست با شرکت فعال `company_id` و بی کوئری‌پارامتر (تا هیچ فیلتر صفحه‌ای دامنه را جابه‌جا نکند)."""
    django_req = copy.copy(request._request)
    django_req.META = dict(django_req.META)
    django_req.META['HTTP_X_COMPANY_ID'] = str(company_id)
    django_req.GET = QueryDict('')
    django_req.__dict__.pop('headers', None)  # cached_property سرتیترها از META تازه ساخته شود
    clone = Request(django_req)
    clone._user = request.user
    clone._auth = getattr(request, 'auth', None)
    return clone


@contextmanager
def _active_company(company_id):
    """شرکت فعال (ContextVar میان‌افزار) هم برای هر شرکت عوض می‌شود تا viewsetهای TenantScopeMixin شرکت درست را ببینند."""
    from accounts.middleware import _current_company_var, set_current_company
    token = set_current_company(company_id)
    try:
        yield
    finally:
        _current_company_var.reset(token)


def _list_view(entry, company_request):
    return entry.viewset(request=company_request, action='list', args=(), kwargs={}, format_kwarg=None)


def _serialize(view, qs):
    return {row['id']: row for row in view.get_serializer(list(qs), many=True).data if 'id' in row}


def _allowed_company_ids(user, company_id):
    allowed = set(get_user_allowed_companies(user).values_list('id', flat=True))
    if company_id is not None:
        allowed &= {company_id}
    return allowed


def _held_cursor(now):
    row = (SyncChange.objects.filter(created_at__lte=now - HOLDBACK).order_by('-id').values_list('id', flat=True)[:1])
    return row[0] if row else 0


def pull_initial(request, *, scope, company_id=None):
    """بار اول: سندهای «بستهٔ کاری» هر شرکت مجاز، با سقف تعداد برای هر نوع سند."""
    now = timezone.now()
    cursor = _held_cursor(now)  # پیش از خواندن، تا تغییرهای حین خواندن دوباره بیایند
    entries = entries_for_scope(scope)
    changes, truncated = [], []
    for cid in sorted(_allowed_company_ids(request.user, company_id)):
        creq = _company_request(request, cid)
        with _active_company(cid):
            for entry in entries:
                view = _list_view(entry, creq)
                qs = view.get_queryset()
                if entry.bootstrap is not None:
                    qs = entry.bootstrap(qs, request.user)
                rows = list(qs[:BOOTSTRAP_CAP + 1])
                if len(rows) > BOOTSTRAP_CAP:
                    truncated.append({'company_id': cid, 'doc_type': entry.doc_type})
                    rows = rows[:BOOTSTRAP_CAP]
                for doc_id, data in _serialize(view, rows).items():
                    changes.append({'seq': None, 'company_id': cid, 'doc_type': entry.doc_type, 'doc_id': doc_id,
                                    'action': 'upsert', 'data': data})
    return {'server_time': now.isoformat(), 'mode': 'initial', 'changes': changes, 'access': [],
            'truncated': truncated, 'next_cursor': str(cursor), 'has_more': False,
            'total_records': len(changes), 'results': {}}


def pull_delta(request, *, scope, since, limit=DEFAULT_LIMIT, company_id=None):
    """تغییرهای بعد از `since` که کاربر الان اجازهٔ دیدنشان را دارد."""
    user = request.user
    now = timezone.now()
    entries = {e.doc_type: e for e in entries_for_scope(scope)}
    allowed = _allowed_company_ids(user, company_id)
    user_events = Q(owner_id=user.pk, action__in=SyncChange.USER_ACTIONS)
    if company_id is not None:
        user_events &= Q(company_id=company_id)
    doc_events = Q(company_id__in=allowed, doc_type__in=list(entries),
                   action__in=(SyncChange.ACTION_UPSERT, SyncChange.ACTION_DELETE))
    page = list(SyncChange.objects.filter(id__gt=since).filter(doc_events | user_events).order_by('id')[:limit + 1])
    more = len(page) > limit
    page = page[:limit]

    cursor, held = since, False
    for row in page:
        if row.created_at > now - HOLDBACK:
            held = True
            break
        cursor = row.id

    latest, access = {}, []
    for row in page:
        if row.action in SyncChange.USER_ACTIONS:
            access.append({'seq': row.id, 'company_id': row.company_id, 'action': row.action})
        else:
            latest[(row.company_id, row.doc_type, row.doc_id)] = row  # بالاترین seq هر سند می‌ماند

    upserts = {}
    for (cid, doc_type, doc_id), row in latest.items():
        if row.action == SyncChange.ACTION_UPSERT:
            upserts.setdefault(cid, {}).setdefault(doc_type, set()).add(doc_id)
    visible = {}
    for cid, by_type in upserts.items():
        creq = _company_request(request, cid)
        with _active_company(cid):
            for doc_type, ids in by_type.items():
                view = _list_view(entries[doc_type], creq)
                for doc_id, data in _serialize(view, view.get_queryset().filter(pk__in=ids)).items():
                    visible[(cid, doc_type, doc_id)] = data

    changes = []
    for key, row in sorted(latest.items(), key=lambda kv: kv[1].id):
        item = {'seq': row.id, 'company_id': row.company_id, 'doc_type': row.doc_type, 'doc_id': row.doc_id}
        if row.action == SyncChange.ACTION_DELETE:
            item['action'] = 'delete'
        elif key in visible:
            item['action'] = 'upsert'
            item['data'] = visible[key]
        else:
            # سند هست ولی کاربر دیگر آن را نمی‌بیند (وضعیت یا دامنه عوض شد): فقط شناسه، کلاینت نسخهٔ محلی را برمی‌دارد
            item['action'] = 'removed'
        changes.append(item)

    return {'server_time': now.isoformat(), 'mode': 'delta', 'changes': changes, 'access': access,
            'truncated': [], 'next_cursor': str(cursor), 'has_more': more and not held,
            'total_records': len(changes), 'results': {}}
