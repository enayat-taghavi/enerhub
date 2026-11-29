"""
نماهای API سیستم کارها (بخش ۴.۹ طرح کارها).
یادآوری‌ها در `views_reminders.py` هستند.
"""
import json

from django.contrib.auth import get_user_model
from django.db import transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework import permissions, status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.audit_utils import log_audit_event
from communications.reminders import _sender_display, _snapshot_text, readable_message_for
from communications.views import ChatUserPolicyView, chat_file_response
from workflow import engine
from workflow.errors import WorkflowError
from workflow.serializers import _dt

from .access import INVALID_TARGETS_MESSAGE, assignable_users, tasks_allowed
from .engine_bridge import _live, can_view_task
from .errors import TaskError
from .files import collect_files
from .models import TaskUserPolicy
from .payloads import batch_list_payloads, can_see_source_message, task_detail_payload, task_list_payload
from .services import (
    TASKS_NOT_ALLOWED_MESSAGE,
    _not_found,
    act,
    counts,
    create_task,
    task_act,
    tasks_for,
    visible_task,
)

User = get_user_model()


def _parse_positive_int(raw, *, default: int) -> int:
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return default
    return value if value >= 1 else 1


def _parse_due_at(raw):
    if raw in (None, ''):
        return None
    if not isinstance(raw, str):
        raise TaskError('مهلت نامعتبر است', status=400, code='invalid_due_at')
    try:
        parsed = parse_datetime(raw)
    except ValueError:
        parsed = None
    if parsed is None:
        raise TaskError('مهلت نامعتبر است', status=400, code='invalid_due_at')
    if timezone.is_naive(parsed):
        parsed = timezone.make_aware(parsed)
    return parsed


def _parse_bool(raw, *, default: bool) -> bool:
    if raw in (None, ''):
        return default
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, str):
        val = raw.strip().lower()
        if val in ('true', '1', 'yes'):
            return True
        if val in ('false', '0', 'no'):
            return False
        raise TaskError('مقدار نامعتبر است', status=400, code='invalid_bool')
    return bool(raw)


def _parse_assignee_ids(raw):
    if isinstance(raw, str):
        stripped = raw.strip()
        if not stripped:
            raise TaskError(INVALID_TARGETS_MESSAGE, status=400, code='invalid_targets')
        try:
            return json.loads(stripped)
        except ValueError as exc:
            raise TaskError(INVALID_TARGETS_MESSAGE, status=400, code='invalid_targets') from exc
    return raw


class TaskBaseAPIView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def handle_exception(self, exc):
        if isinstance(exc, TaskError):
            return Response({'error': str(exc), 'code': exc.code}, status=exc.status)
        if isinstance(exc, WorkflowError):
            return Response({'error': exc.message_fa, 'code': exc.code}, status=exc.status)
        return super().handle_exception(exc)


class TaskListCreateView(TaskBaseAPIView):
    """GET /api/tasks/ (فهرست و فیلتر گفتگو) و POST /api/tasks/ (ساخت کار، JSON یا چندبخشی)."""
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def get(self, request):
        conv_raw = request.query_params.get('conversation_id')
        conversation_id = conv_raw if conv_raw not in (None, '') else None
        box = request.query_params.get('box') or 'waiting_me'
        q = request.query_params.get('q') or ''
        company_id = request.query_params.get('company')
        priority = request.query_params.get('priority')
        page_num = _parse_positive_int(request.query_params.get('page'), default=1)
        page_size = min(100, _parse_positive_int(request.query_params.get('page_size'), default=30))

        rows, total = tasks_for(
            request.user,
            box=box,
            q=q,
            page=page_num,
            page_size=page_size,
            conversation_id=conversation_id,
            company_id=company_id,
            priority=priority,
        )
        items = batch_list_payloads(request.user, rows)
        if conversation_id is not None:
            return Response(items)
        return Response({
            'count': total,
            'page': page_num,
            'page_size': page_size,
            'results': items,
        })

    def post(self, request):
        if not _live(request.user):
            raise _not_found()
        if request.user.is_superuser:
            raise TaskError(engine.SUPERUSER_VIEW_ONLY_FA, status=403, code='superuser_view_only')
        if not tasks_allowed(request.user):
            raise TaskError(TASKS_NOT_ALLOWED_MESSAGE, status=403, code='tasks_not_allowed')

        data = request.data
        if not hasattr(data, 'get'):
            raise TaskError('بدنهٔ درخواست نامعتبر است', status=400, code='invalid_body')

        assignee_ids = _parse_assignee_ids(data.get('assignee_ids'))
        needs_approval = _parse_bool(data.get('needs_approval'), default=True)
        due_at = _parse_due_at(data.get('due_at'))
        section_id = None if data.get('section_id') in (None, '') else data.get('section_id')
        message_id = None if data.get('message_id') in (None, '') else data.get('message_id')
        title = '' if data.get('title') is None else data.get('title')
        description = '' if data.get('description') is None else data.get('description')
        priority = data.get('priority') or 'normal'

        with transaction.atomic():
            files = collect_files(request)
            task = create_task(
                request.user,
                company_id=data.get('company_id'),
                section_id=section_id,
                title=title,
                description=description,
                priority=priority,
                due_at=due_at,
                assignee_ids=assignee_ids,
                needs_approval=needs_approval,
                message_id=message_id,
                files=files,
            )
        return Response(task_detail_payload(request.user, task), status=status.HTTP_201_CREATED)


class TaskDetailView(TaskBaseAPIView):
    """GET /api/tasks/<id>/ — جزئیات کامل کار و تخصیص‌های مجاز بیننده."""

    def get(self, request, pk):
        task = visible_task(request.user, pk)
        return Response(task_detail_payload(request.user, task))


class TaskActionView(TaskBaseAPIView):
    """POST /api/tasks/<id>/action/ — اقدام سطح کار (cancel یا set_due)."""
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def post(self, request, pk):
        data = request.data
        if not hasattr(data, 'get'):
            raise TaskError('بدنهٔ درخواست نامعتبر است', status=400, code='invalid_body')
        action = str(data.get('action') or '')
        text = '' if data.get('text') is None else data.get('text')
        due_at = _parse_due_at(data.get('due_at'))
        task = task_act(request.user, pk, action, text=text, due_at=due_at)
        return Response(task_detail_payload(request.user, task))


class TaskAssignmentActionView(TaskBaseAPIView):
    """POST /api/tasks/<id>/assignments/<aid>/action/ — اقدام روی یک تخصیص (JSON یا چندبخشی)."""
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def post(self, request, pk, aid):
        if not _live(request.user):
            raise _not_found()
        if request.user.is_superuser:
            raise TaskError(engine.SUPERUSER_VIEW_ONLY_FA, status=403, code='superuser_view_only')
        if not can_view_task(request.user, pk):
            raise _not_found()

        data = request.data
        if not hasattr(data, 'get'):
            raise TaskError('بدنهٔ درخواست نامعتبر است', status=400, code='invalid_body')

        action = str(data.get('action') or '')
        text = '' if data.get('text') is None else data.get('text')
        due_at = _parse_due_at(data.get('due_at'))
        raw_rev = data.get('revision')
        revision = None if raw_rev in (None, '') else raw_rev

        with transaction.atomic():
            files = collect_files(request)
            task = act(
                request.user,
                pk,
                aid,
                action,
                text=text,
                due_at=due_at,
                revision=revision,
                files=files,
            )
        return Response(task_detail_payload(request.user, task))


class TaskMessageFileDownloadView(TaskBaseAPIView):
    """GET /api/tasks/<id>/message-files/<fid>/download/ — دانلود فایل پیام منبع با منطق چت."""

    def get(self, request, pk, fid):
        task = visible_task(request.user, pk)
        att = task.message_files.filter(pk=fid).first() if can_see_source_message(request.user, task) else None
        if att is None:
            raise TaskError('پیوست یافت نشد', status=404, code='not_found')
        return chat_file_response(request, att)


class TaskCountsView(TaskBaseAPIView):
    """GET /api/tasks/counts/"""

    def get(self, request):
        return Response(counts(request.user))


class TaskAssignableUsersView(TaskBaseAPIView):
    """GET /api/tasks/assignable-users/?company=<id>&q=..."""

    def get(self, request):
        company_id = request.query_params.get('company')
        if company_id in (None, ''):
            raise TaskError('شرکت الزامی است', status=400, code='company_required')
        q = request.query_params.get('q') or ''
        return Response(assignable_users(request.user, company_id, q=q))


class TaskMessagePreviewView(TaskBaseAPIView):
    """GET /api/tasks/message-preview/<message_id>/"""

    def get(self, request, message_id):
        if not _live(request.user) or request.user.is_superuser:
            raise TaskError('پیام یافت نشد', status=404, code='not_found')
        msg = readable_message_for(request.user, message_id)
        if msg is None:
            raise TaskError('پیام یافت نشد', status=404, code='not_found')
        return Response({
            'message_id': msg.pk,
            'conversation_id': msg.conversation_id,
            'text': _snapshot_text(msg),
            'sender_name': _sender_display(msg.sender),
            'sent_at': _dt(msg.created_at),
            'files': [
                {'name': att.file_name, 'size': att.file_size}
                for att in msg.attachments.filter(is_deleted=False).order_by('pk')
                if att.file
            ],
        })


class TaskAccessView(TaskBaseAPIView):
    """GET /api/tasks/access/"""

    def get(self, request):
        return Response({'allowed': tasks_allowed(request.user)})


class TaskUserPolicyView(TaskBaseAPIView):
    """GET/PUT /api/tasks/policies/<user_id>/ — بازاستفاده از _can_manage در ChatUserPolicyView."""

    def _get_target(self, user_id):
        target = User.objects.filter(pk=user_id).first()
        if target is None:
            raise TaskError('کاربر یافت نشد', status=404, code='not_found')
        return target

    def get(self, request, user_id):
        target = self._get_target(user_id)
        if target.pk != request.user.pk and not ChatUserPolicyView._can_manage(request.user, target):
            raise TaskError('شما اجازهٔ دیدن سیاست کارهای این کاربر را ندارید', status=403, code='forbidden')
        policy = TaskUserPolicy.objects.filter(user=target).first()
        return Response({
            'user_id': target.pk,
            'tasks_allowed': True if policy is None else policy.tasks_allowed,
        })

    def put(self, request, user_id):
        actor = request.user
        target = self._get_target(user_id)
        if target.pk == actor.pk:
            raise TaskError('تغییر دسترسی کارهای خودتان مجاز نیست', status=403, code='self_policy_forbidden')
        if not ChatUserPolicyView._can_manage(actor, target):
            raise TaskError('شما اجازهٔ تغییر سیاست کارهای این کاربر را ندارید', status=403, code='forbidden')

        data = request.data
        if not hasattr(data, 'get') or not isinstance(data.get('tasks_allowed'), bool):
            raise TaskError('مقدار دسترسی نامعتبر است', status=400, code='invalid_tasks_allowed')
        new_allowed = data.get('tasks_allowed')
        if new_allowed is False and target.is_superuser:
            raise TaskError('دسترسی مدیر کل به کارها را نمی‌توان بست', status=400, code='superuser_policy_block')

        with transaction.atomic():
            policy = TaskUserPolicy.objects.select_for_update().filter(user=target).first()
            before_allowed = True if policy is None else policy.tasks_allowed
            if policy is None:
                policy = TaskUserPolicy(user=target, tasks_allowed=new_allowed, updated_by=actor)
                policy.save()
                changed = True
            elif before_allowed != new_allowed:
                policy.tasks_allowed = new_allowed
                policy.updated_by = actor
                policy.save()
                changed = True
            else:
                changed = False

            if changed:
                log_audit_event(
                    module='users',
                    action='UPDATE',
                    target_model='TaskUserPolicy',
                    target_object_id=str(target.id),
                    target_repr=f'سیاست کارهای کاربر {target.username}',
                    severity='warning' if before_allowed != new_allowed else 'info',
                    user=actor,
                    before_state={'tasks_allowed': before_allowed},
                    after_state={'tasks_allowed': policy.tasks_allowed},
                )
        return Response({
            'user_id': target.pk,
            'tasks_allowed': policy.tasks_allowed,
        })
