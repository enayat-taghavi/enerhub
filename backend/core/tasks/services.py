"""
سرویس‌های سیستم کارها (بخش ۴.۳ طرح کارها).
"""
from django.db import transaction
from django.db.models import Max, Q
from django.db.models.functions import Coalesce
from django.utils import timezone

from communications.models import Message
from communications.reminders import _sender_display, _snapshot_text, readable_message_for
from workflow.registry import REFER

from . import notify
from .access import check_assignees, tasks_allowed
from .engine_bridge import (
    TASK_ENTITY,
    TASK_WORKFLOW,
    _live,
    _module_referral,
    _pk,
    can_view_task,
    is_company_member,
    resolve_task,
    user_company_ids,
    visible_task_ids_batch,
)
from .errors import TaskError
from .files import attach_files
from .models import (
    Task,
    TaskAssignment,
    TaskAssignmentState,
    TaskEvent,
    TaskEventFileKind,
    TaskEventKind,
    TaskMessageFile,
    TaskPriority,
    TaskSource,
)

OPEN_STATES = frozenset({
    TaskAssignmentState.OPEN,
    TaskAssignmentState.IN_PROGRESS,
    TaskAssignmentState.RETURNED,
    TaskAssignmentState.SUBMITTED,
    TaskAssignmentState.INFO_REQUESTED,
})
CLOSED_STATES = frozenset({
    TaskAssignmentState.APPROVED,
    TaskAssignmentState.DONE,
    TaskAssignmentState.DECLINED,
    TaskAssignmentState.CANCELLED,
})

TASK_ACTIONS = (
    'start',
    'submit',
    'approve',
    'return',
    'ask',
    'answer',
    'comment',
    'decline',
    'cancel',
    'set_due',
)

TASK_CHANGED_MESSAGE = 'این کار در این فاصله تغییر کرده است؛ صفحه را تازه کنید.'
TEXT_OR_VOICE_MESSAGE = 'متن یا صدا را وارد کنید'
DECLINE_REASON_MESSAGE = 'دلیل را بنویسید'
TEXT_TOO_LONG_MESSAGE = 'متن بیش از اندازه بلند است'
TASKS_NOT_ALLOWED_MESSAGE = 'دسترسی شما به کارها بسته شده است'


def _not_found():
    return TaskError('کار یافت نشد', status=404, code='not_found')


def _engine_error(exc):
    return TaskError(exc.message_fa, status=exc.status, code=exc.code)


def _clean_text(value, max_length, label, required=False):
    if value is None:
        value = ''
    if not isinstance(value, str):
        raise TaskError(f'{label} نامعتبر است')
    value = value.strip()
    if required and not value:
        raise TaskError(f'{label} لازم است')
    if len(value) > max_length:
        raise TaskError(f'{label} بیش از اندازه بلند است')
    return value


def _clean_action_text(value):
    if value is None:
        return ''
    if not isinstance(value, str):
        raise TaskError('متن نامعتبر است', status=400, code='invalid_text')
    value = value.strip()
    if len(value) > Task.DESCRIPTION_MAX_LENGTH:
        raise TaskError(TEXT_TOO_LONG_MESSAGE, status=400, code='text_too_long')
    return value


def _normalize_due_at(due_at):
    if due_at is not None and timezone.is_naive(due_at):
        return timezone.make_aware(due_at)
    return due_at


def _resolve_scope(user, company_id, section_id):
    from companies.models import ProjectSection
    from workflow.recipients import company_member_pairs
    company_id = _pk(company_id)
    if company_id is None or (user.pk, company_id) not in company_member_pairs([user.pk], [company_id]):
        raise TaskError('شرکت نامعتبر است', code='invalid_company')
    section = None
    if section_id not in (None, ''):
        sid = _pk(section_id)
        section = (ProjectSection.objects.select_related('project').filter(pk=sid).first() if sid else None)
        if section is None or section.project.company_id != company_id:
            raise TaskError('بخش نامعتبر است', code='invalid_section')
    return company_id, section


def _create_task_with_snapshot(*, msg=None, snapshot='', **task_kwargs):
    """ساخت ردیف کار و کپی عکس پیام و پیوست‌هایش در یک تراکنش (مشترک بین مسیر قدیم و جدید)."""
    if msg is not None:
        if Message.objects.select_for_update().filter(pk=msg.pk).values_list('pk', flat=True).first() is None:
            raise TaskError('پیام یافت نشد', status=404, code='not_found')
        task_kwargs.update(
            source_message=msg,
            conversation_id=msg.conversation_id,
            message_text=snapshot[:Task.SNAPSHOT_MAX_LENGTH],
            sender_name=_sender_display(msg.sender),
            message_sent_at=msg.created_at,
        )
    task = Task.objects.create(**task_kwargs)
    if msg is not None:
        TaskMessageFile.objects.bulk_create([
            TaskMessageFile(
                task=task,
                source_attachment=att,
                file=att.file.name,
                file_name=att.file_name,
                file_size=att.file_size,
                content_type=att.content_type,
                thumbnail=att.thumbnail.name if att.thumbnail else None,
            )
            for att in msg.attachments.filter(is_deleted=False).order_by('pk')
            if att.file
        ])
    return task


def create_task(
    user,
    *,
    company_id,
    section_id=None,
    title='',
    description='',
    priority='normal',
    due_at=None,
    assignee_ids,
    needs_approval=True,
    message_id=None,
    files=(),
):
    """
    ساخت کار مستقل (از منو یا از پیام) همراه با تخصیص‌ها، رویداد ساخت، پیوست‌ها و نمونهٔ گردش موتور.
    """
    from workflow import engine
    from workflow.errors import WorkflowError

    if not _live(user):
        raise _not_found()
    if user.is_superuser:
        raise TaskError(engine.SUPERUSER_VIEW_ONLY_FA, status=403, code='superuser_view_only')
    if not tasks_allowed(user):
        raise TaskError(TASKS_NOT_ALLOWED_MESSAGE, status=403, code='tasks_not_allowed')

    company_id, section = _resolve_scope(user, company_id, section_id)

    if message_id not in (None, ''):
        msg = readable_message_for(user, message_id)
        if msg is None:
            raise TaskError('پیام یافت نشد', status=404, code='not_found')
        snapshot = _snapshot_text(msg)
        source = TaskSource.CHAT
        title = _clean_text(title, Task.TITLE_MAX_LENGTH, 'عنوان') or snapshot[:Task.TITLE_MAX_LENGTH].strip()
        if not title:
            raise TaskError('عنوان لازم است')
    else:
        msg = None
        snapshot = ''
        source = TaskSource.MENU
        title = _clean_text(title, Task.TITLE_MAX_LENGTH, 'عنوان', required=True)

    description = _clean_text(description, Task.DESCRIPTION_MAX_LENGTH, 'توضیح')
    priority = priority or TaskPriority.NORMAL
    if priority not in TaskPriority.values:
        raise TaskError('اولویت نامعتبر است')
    due_at = _normalize_due_at(due_at)
    if due_at is not None and due_at <= timezone.now():
        raise TaskError('مهلت باید در آینده باشد', status=400, code='invalid_due_at')

    clean_assignees = check_assignees(user, company_id, assignee_ids)
    stored_needs_approval = False if clean_assignees == [user.pk] else bool(needs_approval)

    try:
        with transaction.atomic():
            task = _create_task_with_snapshot(
                msg=msg,
                snapshot=snapshot,
                company_id=company_id,
                section=section,
                created_by=user,
                title=title,
                description=description,
                priority=priority,
                source=source,
                needs_approval=stored_needs_approval,
                due_at=due_at,
            )
            created_event = TaskEvent.objects.create(
                task=task,
                assignment=None,
                actor=user,
                kind=TaskEventKind.CREATED,
                text=description,
                round=1,
            )
            attach_files(user, task, created_event, files)
            instance = engine.open_for_referral(TASK_WORKFLOW, task, user)
            with _module_referral():
                wf_tasks = engine.refer(
                    user,
                    instance.pk,
                    clean_assignees,
                    kind=REFER,
                    instruction=description,
                    due_at=due_at,
                )
            for wf_task in wf_tasks:
                TaskAssignment.objects.create(
                    task=task,
                    assignee_id=wf_task.target_user_id,
                    state=TaskAssignmentState.OPEN,
                    holder='assignee',
                    round=1,
                    revision=0,
                    current_wf_task_id=wf_task.pk,
                    root_wf_task_id=wf_task.pk,
                    due_at=due_at,
                )
            notify.broadcast_task_changed(task, action='created')
    except WorkflowError as exc:
        raise _engine_error(exc)
    return task


def available_actions(user, task, assignment, *, member_checked=None, can_act_current=None) -> list:
    """
    فهرست اقدام‌های مجاز کاربر روی این تخصیص، به ترتیب جدول بخش ۴.۳ طرح کارها.
    """
    from workflow import engine

    if task is None or assignment is None or not _live(user) or user.is_superuser:
        return []
    if assignment.state not in OPEN_STATES:
        return []
    is_member = member_checked if member_checked is not None else is_company_member(user, task.company_id)
    if not is_member:
        return []

    is_creator = (user.pk == task.created_by_id)
    is_assignee = (user.pk == assignment.assignee_id)
    if can_act_current is None:
        can_act_val = bool(
            assignment.current_wf_task_id
            and engine.can_act_referral(user, assignment.current_wf_task_id)
        )
    else:
        can_act_val = bool(can_act_current)
    is_assignee_side = (assignment.holder == 'assignee') and can_act_val
    is_creator_side = (assignment.holder == 'creator') and can_act_val

    actions = []
    if is_assignee_side and assignment.state in (TaskAssignmentState.OPEN, TaskAssignmentState.RETURNED):
        actions.append('start')
    if is_assignee_side and assignment.state in (
        TaskAssignmentState.OPEN,
        TaskAssignmentState.IN_PROGRESS,
        TaskAssignmentState.RETURNED,
    ):
        actions.append('submit')
    if is_creator_side and assignment.state == TaskAssignmentState.SUBMITTED:
        actions.append('approve')
        actions.append('return')
    if (
        is_assignee_side
        and assignment.assignee_id != task.created_by_id
        and assignment.state in (
            TaskAssignmentState.OPEN,
            TaskAssignmentState.IN_PROGRESS,
            TaskAssignmentState.RETURNED,
        )
    ):
        actions.append('ask')
    if is_creator_side and assignment.state == TaskAssignmentState.INFO_REQUESTED:
        actions.append('answer')
    if is_creator_side or is_assignee_side or is_creator or is_assignee:
        actions.append('comment')
    if is_assignee_side and assignment.state in (
        TaskAssignmentState.OPEN,
        TaskAssignmentState.IN_PROGRESS,
        TaskAssignmentState.RETURNED,
    ):
        actions.append('decline')
    if is_creator:
        actions.append('cancel')
        actions.append('set_due')
    return actions


def _can_attempt_for_state_conflict(user, task, assignment, action):
    """آیا کاربر از نظر نقش حق این اقدام را دارد (و تنها مشکل، تغییر وضعیت/دارنده است)؟"""
    from workflow import engine

    if action in ('approve', 'return', 'answer'):
        if user.pk == task.created_by_id:
            return True
        return bool(
            assignment.holder == 'creator'
            and assignment.current_wf_task_id
            and engine.can_act_referral(user, assignment.current_wf_task_id)
        )
    if action in ('start', 'submit', 'ask', 'decline'):
        if user.pk == assignment.assignee_id:
            return True
        return bool(
            assignment.holder == 'assignee'
            and assignment.current_wf_task_id
            and engine.can_act_referral(user, assignment.current_wf_task_id)
        )
    return False


def _apply_cancel_assignment(user, task, assignment, current_wf, *, text, now):
    from workflow import engine
    from workflow.models import WorkflowStep

    if current_wf is not None:
        if assignment.holder == 'assignee':
            engine.cancel_referral(user, current_wf, reason=text, by_module=True)
        else:
            engine.complete_referral(
                user,
                current_wf,
                action=WorkflowStep.DONE,
                reply=text or 'لغو شد',
                notify_done=False,
            )
    assignment.state = TaskAssignmentState.CANCELLED
    assignment.holder = ''
    assignment.current_wf_task_id = None
    assignment.closed_at = now
    assignment.revision += 1
    assignment.save(update_fields=[
        'state', 'holder', 'current_wf_task_id', 'closed_at', 'revision', 'updated_at',
    ])
    notify.notify_cancelled(task, assignment, actor_id=user.pk)
    return TaskEventKind.CANCELLED, text, (current_wf.pk if current_wf is not None else None)


def _apply_set_due_assignment(user, assignment, current_wf, *, due_at):
    from workflow import engine
    from workflow.serializers import _shamsi_dt

    if current_wf is not None and assignment.holder == 'assignee':
        engine.set_referral_due(user, current_wf, due_at, by_module=True)
    old_due = assignment.due_at
    assignment.due_at = due_at
    assignment.revision += 1
    assignment.save(update_fields=['due_at', 'revision', 'updated_at'])
    old_shamsi = _shamsi_dt(old_due) or 'بدون مهلت'
    new_shamsi = _shamsi_dt(due_at)
    event_text = f'{old_shamsi} → {new_shamsi}'
    return TaskEventKind.DUE_CHANGED, event_text, (current_wf.pk if current_wf is not None else None)


def _sync_task_closed_state(task, now):
    has_open = TaskAssignment.objects.filter(task_id=task.pk, state__in=OPEN_STATES).exists()
    if not has_open and not task.is_closed:
        task.is_closed = True
        if task.closed_at is None:
            task.closed_at = now
        task.save(update_fields=['is_closed', 'closed_at', 'updated_at'])
    else:
        task.save(update_fields=['updated_at'])


def act(user, task_id, assignment_id, action, *, text='', due_at=None, revision=None, files=()):
    """
    اقدام روی یک تخصیص کار مطابق ماشین وضعیت بخش ۴.۳.
    قفل به ترتیب: نمونهٔ گردش، کار، ردیف تخصیص، و کار موتور.
    """
    from workflow import engine
    from workflow.errors import WorkflowError
    from workflow.models import WorkflowInstance, WorkflowStep, WorkflowTask

    if action not in TASK_ACTIONS:
        raise TaskError('اقدام نامعتبر است', status=400, code='invalid_action')

    text = _clean_action_text(text)
    due_at = _normalize_due_at(due_at)

    if action != 'comment':
        if revision is None or isinstance(revision, bool):
            raise TaskError('شمارهٔ ویرایش لازم است', status=400, code='revision_required')
        try:
            revision = int(revision)
        except (TypeError, ValueError):
            raise TaskError('شمارهٔ ویرایش نامعتبر است', status=400, code='invalid_revision')

    if not _live(user):
        raise _not_found()
    if user.is_superuser:
        raise TaskError(engine.SUPERUSER_VIEW_ONLY_FA, status=403, code='superuser_view_only')
    if not can_view_task(user, task_id):
        raise _not_found()

    files_list = list(files or ())
    now = timezone.now()

    try:
        with transaction.atomic():
            inst = (
                WorkflowInstance.objects.select_for_update()
                .filter(workflow_key=TASK_WORKFLOW, entity_kind=TASK_ENTITY, entity_id=task_id)
                .first()
            )
            task = Task.objects.select_for_update().filter(pk=task_id).first()
            if task is None or not is_company_member(user, task.company_id):
                raise _not_found()
            assignment = (
                TaskAssignment.objects.select_for_update()
                .filter(pk=assignment_id, task_id=task.pk)
                .first()
            )
            if assignment is None:
                raise TaskError('تخصیص کار یافت نشد', status=404, code='not_found')

            if assignment.state not in OPEN_STATES:
                raise TaskError(TASK_CHANGED_MESSAGE, status=409, code='task_changed')

            if action != 'comment' and assignment.revision != revision:
                raise TaskError(TASK_CHANGED_MESSAGE, status=409, code='task_changed')

            if action == 'ask' and assignment.assignee_id == task.created_by_id:
                raise TaskError('این اقدام مجاز نیست', status=400, code='action_not_allowed')

            allowed = available_actions(user, task, assignment)
            if action not in allowed:
                if _can_attempt_for_state_conflict(user, task, assignment, action):
                    raise TaskError(TASK_CHANGED_MESSAGE, status=409, code='task_changed')
                raise TaskError('شما اجازهٔ این اقدام را ندارید', status=403, code='action_not_allowed')

            has_voice = any(item.get('kind') == TaskEventFileKind.VOICE for item in files_list)
            if action in ('return', 'ask', 'answer') and not text and not has_voice:
                raise TaskError(TEXT_OR_VOICE_MESSAGE, status=400, code='reason_required')
            if action == 'decline' and not text:
                raise TaskError(DECLINE_REASON_MESSAGE, status=400, code='reason_required')
            if action == 'comment' and not text and not files_list:
                raise TaskError('متن یا فایل را وارد کنید', status=400, code='reason_required')
            if action == 'set_due' and (due_at is None or due_at <= now):
                raise TaskError('مهلت باید در آینده باشد', status=400, code='invalid_due_at')

            current_wf = (
                WorkflowTask.objects.select_for_update()
                .select_related('instance')
                .filter(pk=assignment.current_wf_task_id)
                .first()
                if assignment.current_wf_task_id
                else None
            )

            holder_user_id = assignment.assignee_id if assignment.holder == 'assignee' else task.created_by_id
            if action in ('cancel', 'set_due'):
                behalf_id = None
            elif action == 'comment':
                behalf_id = None if user.pk in (task.created_by_id, assignment.assignee_id) else holder_user_id
            else:
                behalf_id = holder_user_id if user.pk != holder_user_id else None

            event_text = text
            event_wf_id = current_wf.pk if current_wf is not None else None

            if action == 'start':
                engine.start_referral(user, current_wf)
                assignment.state = TaskAssignmentState.IN_PROGRESS
                assignment.holder = 'assignee'
                if assignment.started_at is None:
                    assignment.started_at = now
                assignment.revision += 1
                assignment.save(update_fields=['state', 'holder', 'started_at', 'revision', 'updated_at'])
                event_kind = TaskEventKind.STARTED

            elif action == 'submit':
                needs_approval = bool(task.needs_approval and assignment.assignee_id != task.created_by_id)
                if needs_approval:
                    new_wf = engine.refer(
                        user,
                        inst,
                        [task.created_by_id],
                        kind=REFER,
                        instruction=text,
                        parent_task=current_wf,
                    )[0]
                    engine.complete_referral(
                        user,
                        current_wf,
                        action=WorkflowStep.DONE,
                        reply=text,
                        notify_done=False,
                    )
                    assignment.state = TaskAssignmentState.SUBMITTED
                    assignment.holder = 'creator'
                    assignment.current_wf_task_id = new_wf.pk
                    assignment.submitted_at = now
                    assignment.revision += 1
                    assignment.save(update_fields=[
                        'state', 'holder', 'current_wf_task_id', 'submitted_at', 'revision', 'updated_at',
                    ])
                    event_wf_id = new_wf.pk
                else:
                    engine.complete_referral(
                        user,
                        current_wf,
                        action=WorkflowStep.DONE,
                        reply=text,
                    )
                    assignment.state = TaskAssignmentState.DONE
                    assignment.holder = ''
                    assignment.current_wf_task_id = None
                    assignment.submitted_at = now
                    assignment.closed_at = now
                    assignment.revision += 1
                    assignment.save(update_fields=[
                        'state', 'holder', 'current_wf_task_id', 'submitted_at', 'closed_at',
                        'revision', 'updated_at',
                    ])
                event_kind = TaskEventKind.SUBMITTED

            elif action == 'approve':
                engine.complete_referral(
                    user,
                    current_wf,
                    action=WorkflowStep.DONE,
                    reply=text,
                    notify_done=False,
                )
                assignment.state = TaskAssignmentState.APPROVED
                assignment.holder = ''
                assignment.current_wf_task_id = None
                assignment.closed_at = now
                assignment.revision += 1
                assignment.save(update_fields=[
                    'state', 'holder', 'current_wf_task_id', 'closed_at', 'revision', 'updated_at',
                ])
                event_kind = TaskEventKind.APPROVED
                notify.notify_approved(task, assignment)

            elif action == 'return':
                target_due = (
                    due_at
                    if due_at is not None
                    else (assignment.due_at if assignment.due_at and assignment.due_at > now else None)
                )
                new_wf = engine.refer(
                    user,
                    inst,
                    [assignment.assignee_id],
                    kind=REFER,
                    instruction=text,
                    due_at=target_due,
                    parent_task=current_wf,
                )[0]
                engine.complete_referral(
                    user,
                    current_wf,
                    action=WorkflowStep.DONE,
                    reply=text,
                    notify_done=False,
                )
                assignment.state = TaskAssignmentState.RETURNED
                assignment.holder = 'assignee'
                assignment.current_wf_task_id = new_wf.pk
                assignment.round += 1
                assignment.revision += 1
                if due_at is not None:
                    assignment.due_at = due_at
                assignment.save(update_fields=[
                    'state', 'holder', 'current_wf_task_id', 'round', 'revision', 'due_at', 'updated_at',
                ])
                event_kind = TaskEventKind.RETURNED
                event_wf_id = new_wf.pk

            elif action == 'ask':
                new_wf = engine.refer(
                    user,
                    inst,
                    [task.created_by_id],
                    kind=REFER,
                    instruction=text,
                    parent_task=current_wf,
                )[0]
                engine.complete_referral(
                    user,
                    current_wf,
                    action=WorkflowStep.DONE,
                    reply=text,
                    notify_done=False,
                )
                assignment.state = TaskAssignmentState.INFO_REQUESTED
                assignment.holder = 'creator'
                assignment.current_wf_task_id = new_wf.pk
                assignment.revision += 1
                assignment.save(update_fields=[
                    'state', 'holder', 'current_wf_task_id', 'revision', 'updated_at',
                ])
                event_kind = TaskEventKind.ASKED
                event_wf_id = new_wf.pk

            elif action == 'answer':
                target_due = (
                    due_at
                    if due_at is not None
                    else (assignment.due_at if assignment.due_at and assignment.due_at > now else None)
                )
                new_wf = engine.refer(
                    user,
                    inst,
                    [assignment.assignee_id],
                    kind=REFER,
                    instruction=text,
                    due_at=target_due,
                    parent_task=current_wf,
                )[0]
                engine.complete_referral(
                    user,
                    current_wf,
                    action=WorkflowStep.DONE,
                    reply=text,
                    notify_done=False,
                )
                assignment.state = (
                    TaskAssignmentState.IN_PROGRESS
                    if assignment.started_at is not None
                    else TaskAssignmentState.OPEN
                )
                assignment.holder = 'assignee'
                assignment.current_wf_task_id = new_wf.pk
                assignment.revision += 1
                if due_at is not None:
                    assignment.due_at = due_at
                assignment.save(update_fields=[
                    'state', 'holder', 'current_wf_task_id', 'revision', 'due_at', 'updated_at',
                ])
                event_kind = TaskEventKind.ANSWERED
                event_wf_id = new_wf.pk

            elif action == 'comment':
                event_kind = TaskEventKind.COMMENT
                is_assignee_side_actor = (
                    (user.pk == assignment.assignee_id)
                    or (assignment.holder == 'assignee' and user.pk != task.created_by_id)
                )
                notify.notify_comment(
                    task,
                    assignment,
                    actor_id=user.pk,
                    is_assignee_side=is_assignee_side_actor,
                    text=text,
                )

            elif action == 'decline':
                engine.decline_referral(user, current_wf, reason=text)
                assignment.state = TaskAssignmentState.DECLINED
                assignment.holder = ''
                assignment.current_wf_task_id = None
                assignment.closed_at = now
                assignment.revision += 1
                assignment.save(update_fields=[
                    'state', 'holder', 'current_wf_task_id', 'closed_at', 'revision', 'updated_at',
                ])
                event_kind = TaskEventKind.DECLINED

            elif action == 'cancel':
                event_kind, event_text, event_wf_id = _apply_cancel_assignment(
                    user, task, assignment, current_wf, text=text, now=now,
                )

            else:  # set_due
                event_kind, event_text, event_wf_id = _apply_set_due_assignment(
                    user, assignment, current_wf, due_at=due_at,
                )

            event = TaskEvent.objects.create(
                task=task,
                assignment=assignment,
                actor=user,
                on_behalf_of_id=behalf_id,
                kind=event_kind,
                text=event_text,
                round=assignment.round,
                wf_task_id=event_wf_id,
            )
            attach_files(user, task, event, files_list)
            _sync_task_closed_state(task, now)
            notify.broadcast_task_changed(task)
    except WorkflowError as exc:
        raise _engine_error(exc)
    return task


def task_act(user, task_id, action, *, text='', due_at=None):
    """
    اقدام سطح کار (`cancel` و `set_due`) روی تمام تخصیص‌های باز کار در یک تراکنش.
    """
    from workflow import engine
    from workflow.errors import WorkflowError
    from workflow.models import WorkflowInstance, WorkflowTask

    if action not in ('cancel', 'set_due'):
        raise TaskError('اقدام نامعتبر است', status=400, code='invalid_action')

    text = _clean_action_text(text)
    due_at = _normalize_due_at(due_at)
    now = timezone.now()
    if action == 'set_due' and (due_at is None or due_at <= now):
        raise TaskError('مهلت باید در آینده باشد', status=400, code='invalid_due_at')

    if not _live(user):
        raise _not_found()
    if user.is_superuser:
        raise TaskError(engine.SUPERUSER_VIEW_ONLY_FA, status=403, code='superuser_view_only')
    if not can_view_task(user, task_id):
        raise _not_found()

    try:
        with transaction.atomic():
            WorkflowInstance.objects.select_for_update().filter(
                workflow_key=TASK_WORKFLOW,
                entity_kind=TASK_ENTITY,
                entity_id=task_id,
            ).first()
            task = Task.objects.select_for_update().filter(pk=task_id).first()
            if task is None or not is_company_member(user, task.company_id):
                raise _not_found()
            if task.created_by_id != user.pk:
                raise TaskError('فقط سازندهٔ کار اجازهٔ این اقدام را دارد', status=403, code='not_creator')

            open_assignments = list(
                TaskAssignment.objects.select_for_update()
                .filter(task_id=task.pk, state__in=OPEN_STATES)
                .order_by('id')
            )
            if not open_assignments:
                raise TaskError(TASK_CHANGED_MESSAGE, status=409, code='task_changed')

            wf_ids = [a.current_wf_task_id for a in open_assignments if a.current_wf_task_id]
            wf_map = {
                wt.pk: wt
                for wt in WorkflowTask.objects.select_for_update()
                .select_related('instance')
                .filter(pk__in=wf_ids)
            }

            for asg in open_assignments:
                current_wf = wf_map.get(asg.current_wf_task_id)
                if action == 'cancel':
                    event_kind, event_text, event_wf_id = _apply_cancel_assignment(
                        user, task, asg, current_wf, text=text, now=now,
                    )
                else:
                    event_kind, event_text, event_wf_id = _apply_set_due_assignment(
                        user, asg, current_wf, due_at=due_at,
                    )
                TaskEvent.objects.create(
                    task=task,
                    assignment=asg,
                    actor=user,
                    kind=event_kind,
                    text=event_text,
                    round=asg.round,
                    wf_task_id=event_wf_id,
                )

            if action == 'cancel':
                task.is_closed = True
                if task.closed_at is None:
                    task.closed_at = now
                task.save(update_fields=['is_closed', 'closed_at', 'updated_at'])
            else:
                task.due_at = due_at
                task.save(update_fields=['due_at', 'updated_at'])
            notify.broadcast_task_changed(task)
    except WorkflowError as exc:
        raise _engine_error(exc)
    return task


def _waiting_me_task_ids_qs(user):
    from workflow.models import WorkflowTaskRecipient
    from workflow.recipients import valid_rows_q

    today = timezone.localdate()
    wf_ids = WorkflowTaskRecipient.objects.filter(
        user_id=user.pk,
        task__is_open=True,
    ).filter(valid_rows_q(today)).values('task_id')
    return TaskAssignment.objects.filter(
        state__in=OPEN_STATES,
        current_wf_task_id__in=wf_ids,
    ).values('task_id')


def tasks_for(
    user,
    box='waiting_me',
    *,
    q='',
    page=1,
    page_size=30,
    conversation_id=None,
    company_id=None,
    priority=None,
):
    """
    فهرست کارهای قابل مشاهده برای کاربر بر اساس کارتابل، جستجو، صفحه، شرکت، اولویت یا گفتگو.
    خروجی: (list[Task], total_count)
    """
    if not _live(user) or user.is_superuser:
        return [], 0
    company_ids = user_company_ids(user)
    if not company_ids:
        return [], 0

    base_qs = Task.objects.filter(company_id__in=company_ids)

    if company_id not in (None, ''):
        cid = None if isinstance(company_id, bool) else _pk(company_id)
        if cid is None:
            raise TaskError('شرکت نامعتبر است', status=400, code='invalid_company')
        if cid not in company_ids:
            return [], 0
        base_qs = base_qs.filter(company_id=cid)

    if priority not in (None, ''):
        if priority not in (TaskPriority.NORMAL, TaskPriority.URGENT):
            raise TaskError('اولویت نامعتبر است', status=400, code='invalid_priority')
        base_qs = base_qs.filter(priority=priority)

    q_str = (q or '').strip()
    if len(q_str) >= 2:
        from django.contrib.auth import get_user_model
        from django.db.models import Value
        from django.db.models.functions import Concat

        User = get_user_model()
        matched_user_ids = User.objects.annotate(
            full_name=Concat('first_name', Value(' '), 'last_name')
        ).filter(
            Q(first_name__icontains=q_str)
            | Q(last_name__icontains=q_str)
            | Q(full_name__icontains=q_str)
        ).values('pk')
        creator_assignee_match_ids = TaskAssignment.objects.filter(
            task__created_by_id=user.pk,
            assignee_id__in=matched_user_ids,
        ).values('task_id')
        base_qs = base_qs.filter(
            Q(title__icontains=q_str)
            | Q(description__icontains=q_str)
            | Q(company__name__icontains=q_str)
            | Q(section__name__icontains=q_str)
            | Q(created_by_id__in=matched_user_ids)
            | Q(pk__in=creator_assignee_match_ids)
        )

    if conversation_id not in (None, ''):
        try:
            cid = int(conversation_id)
        except (TypeError, ValueError):
            raise TaskError('شناسه گفتگو نامعتبر است', status=400, code='invalid_conversation')
        qs = list(
            base_qs.filter(conversation_id=cid)
            .annotate(last_activity=Coalesce(Max('events__created_at'), 'updated_at'))
            .order_by('-last_activity', '-pk')
            .select_related('company', 'section', 'created_by')
            .prefetch_related('assignments__assignee', 'message_files')[:200]
        )
        vis_ids = visible_task_ids_batch(user, qs)
        visible = [t for t in qs if t.pk in vis_ids]
        return visible, len(visible)

    box = box or 'waiting_me'
    if box not in ('waiting_me', 'created', 'assigned', 'closed', 'all'):
        raise TaskError('فیلتر نامعتبر است', status=400, code='invalid_box')

    waiting_ids = _waiting_me_task_ids_qs(user)
    assigned_open_ids = TaskAssignment.objects.filter(
        assignee_id=user.pk,
        state__in=OPEN_STATES,
    ).values('task_id')
    assigned_any_ids = TaskAssignment.objects.filter(
        assignee_id=user.pk,
    ).values('task_id')

    q_waiting = Q(pk__in=waiting_ids)
    q_created = Q(created_by_id=user.pk, is_closed=False)
    q_assigned = Q(pk__in=assigned_open_ids)
    q_closed = Q(is_closed=True) & (Q(created_by_id=user.pk) | Q(pk__in=assigned_any_ids))

    if box == 'waiting_me':
        filtered = base_qs.filter(q_waiting)
    elif box == 'created':
        filtered = base_qs.filter(q_created)
    elif box == 'assigned':
        filtered = base_qs.filter(q_assigned)
    elif box == 'closed':
        filtered = base_qs.filter(q_closed)
    else:
        filtered = base_qs.filter(q_waiting | q_created | q_assigned | q_closed)

    count = filtered.count()
    try:
        page_num = max(1, int(page or 1))
    except (TypeError, ValueError):
        page_num = 1
    try:
        size = min(100, max(1, int(page_size or 30)))
    except (TypeError, ValueError):
        size = 30
    offset = (page_num - 1) * size

    if box == 'closed':
        ordered = filtered.order_by('-closed_at', '-pk')
    else:
        ordered = filtered.annotate(
            last_activity=Coalesce(Max('events__created_at'), 'updated_at')
        ).order_by('-last_activity', '-pk')

    rows = list(
        ordered.select_related('company', 'section', 'created_by')
        .prefetch_related('assignments__assignee', 'message_files')[offset:offset + size]
    )
    vis_ids = visible_task_ids_batch(user, rows)
    visible = [t for t in rows if t.pk in vis_ids]
    return visible, count


def counts(user) -> dict:
    """تعداد کارهای منتظر من، کارهای باز سپرده‌شده و کارهای باز سپرده‌شده به من."""
    if not _live(user) or user.is_superuser:
        return {'waiting_me': 0, 'open_created': 0, 'open_assigned': 0}
    company_ids = user_company_ids(user)
    if not company_ids:
        return {'waiting_me': 0, 'open_created': 0, 'open_assigned': 0}
    base_qs = Task.objects.filter(company_id__in=company_ids)
    waiting_ids = _waiting_me_task_ids_qs(user)
    assigned_open_ids = TaskAssignment.objects.filter(
        assignee_id=user.pk,
        state__in=OPEN_STATES,
    ).values('task_id')
    return {
        'waiting_me': base_qs.filter(pk__in=waiting_ids).count(),
        'open_created': base_qs.filter(created_by_id=user.pk, is_closed=False).count(),
        'open_assigned': base_qs.filter(pk__in=assigned_open_ids).count(),
    }


def visible_task(user, pk):
    task = resolve_task(pk)
    if task is None or not can_view_task(user, task.pk):
        raise _not_found()
    return task


def message_file_in_use(name) -> bool:
    """
    بررسی ارجاع فایل چت در پیوست‌های پیام کارها.
    ثبت‌شده در نقطهٔ گسترش chat_file_refs.
    """
    if not name:
        return False
    return TaskMessageFile.objects.filter(Q(file=name) | Q(thumbnail=name)).exists()
