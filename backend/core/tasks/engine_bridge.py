"""
پل ارتباطی سیستم کارها با موتور گردش کار هسته (بخش ۴.۳ طرح کارها).
"""
from contextlib import contextmanager
from contextvars import ContextVar

from workflow.registry import WorkflowSpec

from .models import Task

TASK_WORKFLOW = 'tasks.task'
TASK_ENTITY = 'tasks_task'
TASK_ROUTE = '/app/tasks/{id}'

# نام‌های پیشین برای سازگاری موقت
CHAT_TASK_WORKFLOW = TASK_WORKFLOW
CHAT_TASK_ENTITY = TASK_ENTITY
CHAT_TASK_ROUTE = TASK_ROUTE


def _state_change(obj, state, instance):
    """نمونهٔ فقط‌ارجاع مرحله ندارد؛ وضعیت نمایشی از تخصیص‌ها ساخته می‌شود."""
    return None


def _summary(task):
    # متن و فرستندهٔ پیام منبع در خلاصهٔ موتور (کارتابل همه) نمی‌آید: فقط اعضای همان گفتگو آن را می‌بینند
    # (تصمیم کاربر، 19 Nov 2026). صفحهٔ کار آن را با can_see_source_message نشان می‌دهد.
    return {
        'title': task.title,
        'priority': task.priority,
        'task_id': task.pk,
        'chat_task_id': task.pk,  # برای سازگاری
        'source': getattr(task, 'source', 'chat'),
        'conversation_id': task.conversation_id,
        'message_id': task.source_message_id,
    }


TASK_WORKFLOW_SPEC = WorkflowSpec(
    key=TASK_WORKFLOW,
    version=1,
    entity_kind=TASK_ENTITY,
    title_fa='کار',
    steps=(),
    on_state_change=_state_change,
    summary=_summary,
    route=TASK_ROUTE,
    section_field=None,
    company_field='company',
    referral_only=True,
    allow_self_target=True,
)

CHAT_TASK_WORKFLOW_SPEC = TASK_WORKFLOW_SPEC

_ROOT_REFERRAL = ContextVar('task_root_referral', default=False)


@contextmanager
def _module_referral():
    token = _ROOT_REFERRAL.set(True)
    try:
        yield
    finally:
        _ROOT_REFERRAL.reset(token)


def _pk(value):
    try:
        pk = int(value)
    except (TypeError, ValueError):
        return None
    return pk if pk > 0 else None


def _live(user):
    return bool(user) and getattr(user, 'is_active', False) and getattr(user, 'pk', None)


def can_refer_task(user, entity_id) -> bool:
    """قلاب can_refer: فقط سازنده و فقط درون مسیر ساخت همین ماژول."""
    pk = _pk(entity_id)
    if not _ROOT_REFERRAL.get() or pk is None or not _live(user) or user.is_superuser:
        return False
    return Task.objects.filter(pk=pk, created_by_id=user.pk).exists()


can_refer_chat_task = can_refer_task


def resolve_task(entity_id):
    pk = _pk(entity_id)
    return Task.objects.filter(pk=pk).first() if pk else None


resolve_chat_task = resolve_task


def task_company_id(entity_id):
    pk = _pk(entity_id)
    return Task.objects.filter(pk=pk).values_list('company_id', flat=True).first() if pk else None


chat_task_company_id = task_company_id


def is_company_member(user, company_id) -> bool:
    """آیا کاربر عضو فعال امروز در این شرکت است (همان قاعدهٔ company_member_pairs)."""
    from workflow.recipients import company_member_pairs
    cid = _pk(company_id)
    if cid is None or not _live(user):
        return False
    return (user.pk, cid) in company_member_pairs([user.pk], [cid])


def user_company_ids(user) -> set:
    """شناسهٔ شرکت‌هایی که کاربر در آن‌ها انتساب فعال دارد (همان قاعدهٔ company_member_pairs)."""
    if not _live(user):
        return set()
    from companies.models import SectionAssignment
    out = set()
    for c, pc, sc in SectionAssignment.objects.filter(
        user_id=user.pk, is_active=True,
    ).values_list('company_id', 'project__company_id', 'section__project__company_id'):
        cid = c or pc or sc
        if cid:
            out.add(cid)
    return out


def can_view_task(user, entity_id) -> bool:
    """
    قلاب can_view: سازنده با عضویت فعال امروز در شرکت کار، یا دسترسی از راه کار یا ارجاع موتور.
    مدیر کل هرگز دسترسی ندارد؛ هرگز None برنمی‌گرداند.
    """
    from workflow import engine
    from workflow.recipients import company_member_pairs
    pk = _pk(entity_id)
    if pk is None or not _live(user):
        return False
    row = Task.objects.filter(pk=pk).values_list('created_by_id', 'company_id').first()
    if row is None:
        return False
    creator_id, company_id = row
    if (user.pk, company_id) not in company_member_pairs([user.pk], [company_id]):
        return False
    if creator_id == user.pk:
        return True
    return bool(engine.task_grants_view(user, TASK_ENTITY, pk)
                or engine.referral_grants_view(user, TASK_ENTITY, pk)
                or engine.task_grants_view(user, 'communications_chat_task', pk)
                or engine.referral_grants_view(user, 'communications_chat_task', pk))


def visible_task_ids_batch(user, tasks) -> set:
    """
    بررسی گروهی دیدنی‌بودن فهرست کارها با کمترین تعداد کوئری (حذف N+1).
    دقیقاً هم‌ارز `can_view_task(user, t.pk)` برای هر ردیف.
    """
    if not _live(user) or getattr(user, 'is_superuser', False) or not tasks:
        return set()
    from django.db.models import Exists, OuterRef, Q
    from django.utils import timezone
    from workflow.models import WorkflowStep, WorkflowTask, WorkflowTaskRecipient
    from workflow.recipients import company_member_pairs, valid_rows_q

    company_ids = list({t.company_id for t in tasks})
    pairs = company_member_pairs([user.pk], company_ids)
    member_cids = {cid for uid, cid in pairs if uid == user.pk}
    if not member_cids:
        return set()

    candidates = [t for t in tasks if t.company_id in member_cids]
    visible = {t.pk for t in candidates if t.created_by_id == user.pk}
    other_pks = [t.pk for t in candidates if t.created_by_id != user.pk]
    if not other_pks:
        return visible

    today = timezone.localdate()
    kinds = (TASK_ENTITY, 'communications_chat_task')
    granted_open = set(
        WorkflowTaskRecipient.objects.filter(
            user_id=user.pk,
            task__is_open=True,
            task__instance__entity_kind__in=kinds,
            task__instance__entity_id__in=other_pks,
        ).filter(valid_rows_q(today)).values_list('task__instance__entity_id', flat=True)
    )
    visible.update(granted_open)

    remaining = [pk for pk in other_pks if pk not in visible]
    if remaining:
        acted_for = WorkflowStep.objects.filter(
            task_id=OuterRef('pk'),
            actor_id=user.pk,
            on_behalf_of__isnull=False,
        )
        granted_ref = set(
            WorkflowTask.objects.filter(
                track=WorkflowTask.TRACK_REFERRAL,
                instance__entity_kind__in=kinds,
                instance__entity_id__in=remaining,
            ).filter(
                Q(target_user_id=user.pk) | Exists(acted_for)
            ).values_list('instance__entity_id', flat=True)
        )
        visible.update(granted_ref)

    return visible


can_view_chat_task = can_view_task


def can_view_task_attachment(user, attachment) -> bool:
    """
    قلاب can_view_attachment: فایل رشتهٔ یک مسئول فقط برای کسی که همان رشته را می‌بیند
    (سازنده، خود مسئول، جانشین معتبرِ کار باز)؛ فایل رویدادهای سطح کار برای همهٔ بینندگان کار.
    """
    from .models import TaskEventFile
    from .payloads import _visible_assignments
    link = (TaskEventFile.objects.filter(attachment_id=attachment.pk)
            .select_related('event__assignment', 'event__task').first())
    if link is None or link.event.assignment_id is None:
        return True
    return bool(_visible_assignments(user, link.event.task, [link.event.assignment]))


def owns_referral_task(task_id) -> bool:
    """قلاب owns_referral_task: کار موتور متعلق به یک تخصیص ماژول کارها است."""
    from django.db.models import Q
    from .models import TaskAssignment
    pk = _pk(task_id)
    if pk is None:
        return False
    return TaskAssignment.objects.filter(Q(current_wf_task_id=pk) | Q(root_wf_task_id=pk)).exists()


def register():
    """ثبت گردش کار و قلاب‌ها در رجیستری سکو."""
    from platform_core.registry import contribute
    contribute('workflows', TASK_WORKFLOW_SPEC)
    contribute(f'entity_resolver:{TASK_ENTITY}', resolve_task)
    contribute(f'can_refer:{TASK_ENTITY}', can_refer_task)
    contribute(f'can_view:{TASK_ENTITY}', can_view_task)
    contribute(f'can_view_attachment:{TASK_ENTITY}', can_view_task_attachment)
    contribute(f'company_of:{TASK_ENTITY}', task_company_id)
    contribute(f'can_attach:{TASK_ENTITY}', lambda user, entity_id: False)
    contribute(f'owns_referral_task:{TASK_ENTITY}', owns_referral_task)
    contribute('superuser_view_only_kinds', TASK_ENTITY)
    contribute('superuser_blind_kinds', TASK_ENTITY)
    # همچنین ثبت قلاب‌های سازگاری با communications_chat_task تا پیش از میگریشن 0003
    contribute('entity_resolver:communications_chat_task', resolve_task)
    contribute('can_refer:communications_chat_task', can_refer_task)
    contribute('can_view:communications_chat_task', can_view_task)
    contribute('company_of:communications_chat_task', task_company_id)
    contribute('superuser_view_only_kinds', 'communications_chat_task')
    contribute('superuser_blind_kinds', 'communications_chat_task')
