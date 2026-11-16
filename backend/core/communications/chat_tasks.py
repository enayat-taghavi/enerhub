"""
کار ساخته‌شده از پیام چت (چ۶ طرح کارها و یادآوری‌های چت).

- گردش `communications.chat_task` فقط ارجاع است (referral_only) و «کار برای خودم» را می‌پذیرد
  (allow_self_target). هر گیرنده یک شاخهٔ کار ارجاع در موتور دارد؛ «کارهای من» همان کارتابل موتور است.
- ساخت در یک تراکنش: ChatTask و پیوست‌ها ← open_for_referral ← refer(kind=refer) برای ۱ تا ۲۰ گیرنده.
  ارجاع ریشه فقط از همین مسیر (قلاب can_refer با ContextVar، مثل دبیرخانه) و فقط به دست سازنده.
- سازنده: کسی که پیام را می‌خواند (پیام پنهان‌شده برای او ← 404) و عضو فعال شرکت انتخاب‌شده است؛ مدیر کل نمی‌سازد.
  گیرندهٔ بیرون از شرکت ← 400 (قاعدهٔ موتور).
- دیدن کار: فقط سازنده (با عضویت فعال در شرکت)، گیرنده‌ها و جانشین معتبر؛ بقیه و مدیر کل ← 404 (تصمیم ۹).
  گیرنده‌ای که عضو گفتگو نیست فقط عکس متن و پیوست‌های کار را می‌بیند.
- پیوست کار همان فایل پیام است (ChatTaskAttachment) و در chat_file_in_use شمرده می‌شود.
- فقط آنلاین (تصمیم ۴)؛ صف آفلاین ندارد.
"""
from contextlib import contextmanager
from contextvars import ContextVar

from django.db import transaction
from django.db.models import Q

from workflow.registry import REFER, WorkflowSpec

from .models import ChatTask, ChatTaskAttachment, ChatTaskPriority, Message

CHAT_TASK_WORKFLOW = 'communications.chat_task'
CHAT_TASK_ENTITY = 'communications_chat_task'
CHAT_TASK_ROUTE = '/app/my-tasks?chatTask={id}'
SUMMARY_TEXT_LENGTH = 200

STATUS_OPEN = 'open'
STATUS_IN_PROGRESS = 'in_progress'
STATUS_DONE = 'done'
STATUS_DECLINED = 'declined'
STATUS_CANCELLED = 'cancelled'

ACTIONS = ('start', 'done', 'decline', 'cancel', 'set_due')


class ChatTaskError(Exception):
    """خطای قابل نمایش به کاربر؛ status کد HTTP و code کد خطای موتور یا این ماژول است."""

    def __init__(self, message, status=400, code='invalid'):
        super().__init__(message)
        self.status = status
        self.code = code


def _not_found():
    return ChatTaskError('کار یافت نشد', status=404, code='not_found')


# ─── تعریف گردش و قلاب‌ها ────────────────────────────────────────────────────────

def _state_change(obj, state, instance):
    """نمونهٔ فقط‌ارجاع مرحله ندارد؛ وضعیت نمایشی از شاخه‌ها ساخته می‌شود."""
    return None


def _summary(task):
    text = ' '.join((task.message_text or '').split())
    if len(text) > SUMMARY_TEXT_LENGTH:
        text = text[:SUMMARY_TEXT_LENGTH - 1] + '…'
    return {
        'title': task.title,
        'priority': task.priority,
        'chat_task_id': task.pk,
        'conversation_id': task.conversation_id,
        'message_id': task.source_message_id,
        'sender_name': task.sender_name,
        'message_text': text,
    }


CHAT_TASK_WORKFLOW_SPEC = WorkflowSpec(
    key=CHAT_TASK_WORKFLOW,
    version=1,
    entity_kind=CHAT_TASK_ENTITY,
    title_fa='کار چت',
    steps=(),
    on_state_change=_state_change,
    summary=_summary,
    route=CHAT_TASK_ROUTE,
    section_field=None,
    company_field='company',
    referral_only=True,
    allow_self_target=True,
)

_ROOT_REFERRAL = ContextVar('chat_task_root_referral', default=False)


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


def can_refer_chat_task(user, entity_id) -> bool:
    """قلاب can_refer: فقط سازنده و فقط درون مسیر ساخت همین ماژول (نه API عمومی ارجاع گردش)."""
    pk = _pk(entity_id)
    if not _ROOT_REFERRAL.get() or pk is None or not _live(user) or user.is_superuser:
        return False
    return ChatTask.objects.filter(pk=pk, created_by_id=user.pk).exists()


def resolve_chat_task(entity_id):
    pk = _pk(entity_id)
    return ChatTask.objects.filter(pk=pk).first() if pk else None


def chat_task_company_id(entity_id):
    pk = _pk(entity_id)
    return ChatTask.objects.filter(pk=pk).values_list('company_id', flat=True).first() if pk else None


def can_view_chat_task(user, entity_id) -> bool:
    """
    قلاب can_view (تصمیم ۹): سازنده با عضویت فعال امروز در شرکت کار، گیرندهٔ یکی از شاخه‌ها (باز یا بسته، با
    عضویت فعال)، دارندهٔ امروزِ کار باز (جانشین معتبر)، یا کسی که به جانشینی اقدام کرده. مدیر کل هم نه.
    هرگز None برنمی‌گرداند تا قاعدهٔ عمومی دیدن (مجوز بخش یا مدیر کل) جای آن ننشیند.
    """
    from workflow import engine
    from workflow.recipients import company_member_pairs
    pk = _pk(entity_id)
    if pk is None or not _live(user):
        return False
    row = ChatTask.objects.filter(pk=pk).values_list('created_by_id', 'company_id').first()
    if row is None:
        return False
    creator_id, company_id = row
    # هر راه دیدن فقط با عضویت فعال امروز در شرکت کار (کسی که از شرکت رفته نمی‌بیند)
    if (user.pk, company_id) not in company_member_pairs([user.pk], [company_id]):
        return False
    if creator_id == user.pk:
        return True
    return (engine.task_grants_view(user, CHAT_TASK_ENTITY, pk)
            or engine.referral_grants_view(user, CHAT_TASK_ENTITY, pk))


def register():
    """از CommunicationsConfig.ready: گردش و قلاب‌ها از راه رجیستری سکو."""
    from platform_core.registry import contribute
    contribute('workflows', CHAT_TASK_WORKFLOW_SPEC)
    contribute(f'entity_resolver:{CHAT_TASK_ENTITY}', resolve_chat_task)
    contribute(f'can_refer:{CHAT_TASK_ENTITY}', can_refer_chat_task)
    contribute(f'can_view:{CHAT_TASK_ENTITY}', can_view_chat_task)
    contribute(f'company_of:{CHAT_TASK_ENTITY}', chat_task_company_id)
    contribute('superuser_view_only_kinds', CHAT_TASK_ENTITY)
    contribute('superuser_blind_kinds', CHAT_TASK_ENTITY)


# ─── ساخت ────────────────────────────────────────────────────────────────────

def _engine_error(exc):
    return ChatTaskError(exc.message_fa, status=exc.status, code=exc.code)


def _clean_text(value, max_length, label, required=False):
    if value is None:
        value = ''
    if not isinstance(value, str):
        raise ChatTaskError(f'{label} نامعتبر است')
    value = value.strip()
    if required and not value:
        raise ChatTaskError(f'{label} لازم است')
    if len(value) > max_length:
        raise ChatTaskError(f'{label} بیش از اندازه بلند است')
    return value


def _resolve_scope(user, company_id, section_id):
    from companies.models import ProjectSection
    from workflow.recipients import company_member_pairs
    company_id = _pk(company_id)
    if company_id is None or (user.pk, company_id) not in company_member_pairs([user.pk], [company_id]):
        raise ChatTaskError('شرکت نامعتبر است', code='invalid_company')
    section = None
    if section_id not in (None, ''):
        sid = _pk(section_id)
        section = (ProjectSection.objects.select_related('project').filter(pk=sid).first() if sid else None)
        if section is None or section.project.company_id != company_id:
            raise ChatTaskError('بخش نامعتبر است', code='invalid_section')
    return company_id, section


def create_chat_task(user, message_id, *, company_id, targets, title='', description='', priority='',
                     section_id=None, due_at=None):
    """
    ساخت کار از پیام در یک تراکنش؛ هر خطای موتور (گیرندهٔ بیرون از شرکت، مهلت گذشته، …) کل ساخت را برمی‌گرداند.
    خروجی ChatTask.
    """
    from workflow import engine
    from workflow.errors import WorkflowError
    from .reminders import _sender_display, _snapshot_text, readable_message_for
    if not _live(user):
        raise _not_found()
    if user.is_superuser:
        raise ChatTaskError(engine.SUPERUSER_VIEW_ONLY_FA, status=403, code='superuser_view_only')
    msg = readable_message_for(user, message_id)
    if msg is None:
        raise ChatTaskError('پیام یافت نشد', status=404, code='not_found')
    company_id, section = _resolve_scope(user, company_id, section_id)
    snapshot = _snapshot_text(msg)
    title = _clean_text(title, ChatTask.TITLE_MAX_LENGTH, 'عنوان') or snapshot[:ChatTask.TITLE_MAX_LENGTH].strip()
    if not title:
        raise ChatTaskError('عنوان لازم است')
    description = _clean_text(description, ChatTask.DESCRIPTION_MAX_LENGTH, 'توضیح')
    priority = priority or ChatTaskPriority.NORMAL
    if priority not in ChatTaskPriority.values:
        raise ChatTaskError('اولویت نامعتبر است')
    if not isinstance(targets, (list, tuple)):
        raise ChatTaskError('گیرندگان نامعتبرند', code='invalid_targets')
    try:
        with transaction.atomic():
            # قفل پیام: حذف گروهی هم‌زمان (که پیام‌ها را قفل می‌کند) پیش از ثبت پیوست‌های کار فایلی پاک نکند
            if Message.objects.select_for_update().filter(pk=msg.pk).values_list('pk', flat=True).first() is None:
                raise ChatTaskError('پیام یافت نشد', status=404, code='not_found')
            task = ChatTask.objects.create(
                company_id=company_id, section=section, created_by=user, title=title, description=description,
                priority=priority, source_message=msg, conversation_id=msg.conversation_id,
                message_text=snapshot[:ChatTask.SNAPSHOT_MAX_LENGTH], sender_name=_sender_display(msg.sender),
                message_sent_at=msg.created_at,
            )
            ChatTaskAttachment.objects.bulk_create([
                ChatTaskAttachment(
                    chat_task=task, source_attachment=att, file=att.file.name, file_name=att.file_name,
                    file_size=att.file_size, content_type=att.content_type,
                    thumbnail=att.thumbnail.name if att.thumbnail else None,
                )
                for att in msg.attachments.filter(is_deleted=False).order_by('pk') if att.file
            ])
            instance = engine.open_for_referral(CHAT_TASK_WORKFLOW, task, user)
            with _module_referral():
                engine.refer(user, instance.pk, list(targets), kind=REFER, instruction=description, due_at=due_at)
    except WorkflowError as exc:
        raise _engine_error(exc)
    return task


# ─── دیدن و فهرست ────────────────────────────────────────────────────────────────

def _branches(task_ids):
    """{chat_task_id: [شاخه‌های ارجاع]} با یک پرس‌وجو."""
    from workflow.models import WorkflowTask
    out = {}
    qs = (WorkflowTask.objects.filter(instance__workflow_key=CHAT_TASK_WORKFLOW, instance__entity_id__in=task_ids,
                                      track=WorkflowTask.TRACK_REFERRAL)
          .select_related('instance', 'target_user', 'referred_by').order_by('opened_at', 'id'))
    for wt in qs:
        out.setdefault(wt.instance.entity_id, []).append(wt)
    return out


def display_status(branches) -> str:
    """وضعیت نمایشی: باز، در حال انجام، انجام‌شده، ردشده، لغوشده (از شاخه‌ها)."""
    from workflow.models import WorkflowTask
    open_ = [b for b in branches if b.is_open]
    if open_:
        return STATUS_IN_PROGRESS if any(b.started_at for b in open_) else STATUS_OPEN
    outcomes = {b.outcome for b in branches}
    if WorkflowTask.ACTED in outcomes:
        return STATUS_DONE
    if WorkflowTask.DECLINED in outcomes:
        return STATUS_DECLINED
    return STATUS_CANCELLED


def visible_chat_task(user, pk):
    task = resolve_chat_task(pk)
    if task is None or not can_view_chat_task(user, task.pk):
        raise _not_found()
    return task


def _visible_ids(user, ids):
    return [i for i in ids if can_view_chat_task(user, i)]


def chat_tasks_for(user, *, role=None, conversation_id=None):
    """
    کارهای چت دیدنی برای کاربر: role='created' ساخته‌های خودم («سپرده‌ام»)، role='received' کارهایی که گیرنده‌شان
    هستم، بی role هر دو. conversation_id برای برچسب زیر پیام‌های یک گفتگو. هر ردیف دوباره با can_view سنجیده می‌شود.
    """
    from workflow.models import WorkflowTask
    if not _live(user):
        return []
    received = WorkflowTask.objects.filter(
        instance__workflow_key=CHAT_TASK_WORKFLOW, track=WorkflowTask.TRACK_REFERRAL,
    ).filter(Q(target_user_id=user.pk) | Q(recipients__user_id=user.pk)).values('instance__entity_id')
    if role == 'created':
        q = Q(created_by_id=user.pk)
    elif role == 'received':
        q = Q(pk__in=received)
    else:
        q = Q(created_by_id=user.pk) | Q(pk__in=received)
    qs = ChatTask.objects.filter(q)
    if conversation_id is not None:
        qs = qs.filter(conversation_id=conversation_id)
    ids = list(qs.order_by('-created_at', '-pk').values_list('pk', flat=True)[:200])
    ids = _visible_ids(user, ids)
    by_id = {t.pk: t for t in ChatTask.objects.filter(pk__in=ids).select_related('created_by')
             .prefetch_related('attachments')}
    return [by_id[i] for i in ids if i in by_id]


# ─── اقدام‌ها ─────────────────────────────────────────────────────────────────

def _branch_of(task, branch_id):
    from workflow.models import WorkflowTask
    bid = _pk(branch_id)
    branch = WorkflowTask.objects.filter(
        pk=bid, track=WorkflowTask.TRACK_REFERRAL, instance__workflow_key=CHAT_TASK_WORKFLOW,
        instance__entity_id=task.pk,
    ).first() if bid else None
    if branch is None:
        raise ChatTaskError('شاخهٔ کار یافت نشد', status=404, code='not_found')
    return branch


def _open_branches(task, referrer_id):
    """شاخه‌های باز همین کار که این ارجاع‌دهنده ساخته (نه زیرارجاع گیرنده‌ها، که لغو یا مهلتشان با خود اوست)."""
    from workflow.models import WorkflowTask
    return list(WorkflowTask.objects.filter(
        track=WorkflowTask.TRACK_REFERRAL, instance__workflow_key=CHAT_TASK_WORKFLOW, instance__entity_id=task.pk,
        is_open=True, referred_by_id=referrer_id,
    ).order_by('id'))


def act_on_chat_task(user, task, action, *, branch_id=None, reason='', due_at=None, revision=None):
    """
    اقدام روی کار دیدنی: گیرنده «start»، «done» (پاسخ اختیاری)، «decline» (دلیل اجباری) روی شاخهٔ خودش
    (branch_id)؛ سازنده «cancel» و «set_due» روی یک شاخه یا بی branch_id روی همهٔ شاخه‌های باز (همه در یک
    تراکنش). مجوز هر اقدام را موتور می‌سنجد.
    """
    from workflow import engine
    from workflow.errors import WorkflowError
    from workflow.models import WorkflowStep
    if action not in ACTIONS:
        raise ChatTaskError('اقدام نامعتبر است', code='invalid_action')
    if not isinstance(reason, str):
        raise ChatTaskError('متن نامعتبر است')
    try:
        if action in ('start', 'done', 'decline'):
            branch = _branch_of(task, branch_id)
            if action == 'start':
                engine.start_referral(user, branch)
            elif action == 'done':
                engine.complete_referral(user, branch, action=WorkflowStep.DONE, reply=reason, revision=revision)
            else:
                engine.decline_referral(user, branch, reason=reason, revision=revision)
            return
        if user.is_superuser:
            raise ChatTaskError(engine.SUPERUSER_VIEW_ONLY_FA, status=403, code='superuser_view_only')
        if task.created_by_id != user.pk:
            raise ChatTaskError('فقط سازندهٔ کار این کار را می‌کند', status=403, code='not_referrer')
        with transaction.atomic():
            branches = [_branch_of(task, branch_id)] if branch_id not in (None, '') else _open_branches(task, user.pk)
            if not branches:
                raise ChatTaskError('کار باز نمانده است', status=409, code='task_already_done')
            for branch in branches:
                if action == 'cancel':
                    engine.cancel_referral(user, branch, reason=reason)
                else:
                    engine.set_referral_due(user, branch, due_at)
    except WorkflowError as exc:
        raise _engine_error(exc)
