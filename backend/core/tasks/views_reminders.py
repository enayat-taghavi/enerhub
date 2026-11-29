"""
نمای API یادآوری‌های سیستم کارها (بخش ۴.۹ طرح کارها).
"""
from django.utils.dateparse import parse_datetime
from rest_framework import permissions, status, viewsets
from rest_framework.response import Response

from workflow.serializers import _dt, _shamsi_dt

from .engine_bridge import can_view_task
from .models import ReminderRecurrence
from .reminders import (
    ReminderError,
    cancel_reminder,
    create_reminder,
    get_user_reminder,
    list_reminders,
    update_reminder,
)


def reminder_payload(reminder) -> dict:
    return {
        'id': reminder.pk,
        'title': reminder.title,
        'note': reminder.note,
        'remind_at': _dt(reminder.remind_at),
        'remind_at_shamsi': _shamsi_dt(reminder.remind_at),
        'recurrence': reminder.recurrence,
        'recurrence_fa': reminder.get_recurrence_display(),
        'recurrence_until': reminder.recurrence_until.isoformat() if reminder.recurrence_until else None,
        'is_open': reminder.is_open,
        'sent_at': _dt(reminder.sent_at),
        'task_id': reminder.task_id,
        'task_title': (reminder.task.title if reminder.task_id and reminder.task
                       and can_view_task(reminder.user, reminder.task_id) else ''),
        'message_id': reminder.message_id,
        'conversation_id': reminder.conversation_id,
        'message_text': reminder.message_text,
        'sender_name': reminder.sender_name,
        'created_at': _dt(reminder.created_at),
    }


def _parse_remind_at(raw):
    if raw in (None, ''):
        return None
    if not isinstance(raw, str):
        raise ReminderError('زمان یادآوری نامعتبر است', code='invalid_remind_at')
    try:
        value = parse_datetime(raw)
    except ValueError:
        value = None
    if value is None:
        raise ReminderError('زمان یادآوری نامعتبر است', code='invalid_remind_at')
    return value


class ReminderViewSet(viewsets.ViewSet):
    """
    یادآوری‌های مستقل، مرتبط با کار، و مرتبط با پیام برای کاربر جاری.
    کاربران فقط ردیف‌های خودشان را می‌بینند و تغییر می‌دهند (در غیر این صورت ۴۰۴).
    """
    permission_classes = [permissions.IsAuthenticated]
    http_method_names = ['get', 'post', 'patch', 'delete', 'head', 'options']

    @staticmethod
    def _error(exc: ReminderError):
        return Response({'error': str(exc), 'code': exc.code}, status=exc.status)

    def list(self, request):
        try:
            rows = list_reminders(request.user, status=request.query_params.get('status', 'open'))
        except ReminderError as exc:
            return self._error(exc)
        return Response([reminder_payload(r) for r in rows])

    def create(self, request):
        data = request.data
        try:
            reminder = create_reminder(
                request.user,
                message_id=data.get('message_id'),
                remind_at=_parse_remind_at(data.get('remind_at')),
                note=data.get('note', ''),
                title=data.get('title', ''),
                task_id=data.get('task_id'),
                recurrence=data.get('recurrence', ReminderRecurrence.NONE),
                recurrence_until=data.get('recurrence_until'),
            )
        except ReminderError as exc:
            return self._error(exc)
        return Response(reminder_payload(reminder), status=status.HTTP_201_CREATED)

    def retrieve(self, request, pk=None):
        try:
            reminder = get_user_reminder(request.user, pk)
        except ReminderError as exc:
            return self._error(exc)
        return Response(reminder_payload(reminder))

    def partial_update(self, request, pk=None):
        data = request.data
        kwargs = {}
        try:
            if 'title' in data:
                kwargs['title'] = data.get('title')
            if 'note' in data:
                kwargs['note'] = data.get('note')
            if 'remind_at' in data:
                remind_at = _parse_remind_at(data.get('remind_at'))
                if remind_at is None:
                    raise ReminderError('زمان یادآوری لازم است', code='missing_remind_at')
                kwargs['remind_at'] = remind_at
            if 'recurrence' in data:
                kwargs['recurrence'] = data.get('recurrence')
            if 'recurrence_until' in data:
                kwargs['recurrence_until'] = data.get('recurrence_until')
            reminder = update_reminder(request.user, pk, **kwargs)
        except ReminderError as exc:
            return self._error(exc)
        return Response(reminder_payload(reminder))

    def destroy(self, request, pk=None):
        try:
            cancel_reminder(request.user, pk)
        except ReminderError as exc:
            return self._error(exc)
        return Response(status=status.HTTP_204_NO_CONTENT)
