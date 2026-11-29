"""
یادآوری‌های سیستم کارها و پیام‌ها (بخش ۴.۷ طرح کارها).
"""
import datetime
import logging
from zoneinfo import ZoneInfo

import jdatetime
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from django.utils.dateparse import parse_date

from communications.reminders import _sender_display, _snapshot_text, readable_message_for

from .access import tasks_allowed
from .engine_bridge import _pk, can_view_task
from .models import Reminder, ReminderRecurrence, Task, TaskUserPolicy

logger = logging.getLogger(__name__)

NOTIFICATION_TYPE_CHAT = 'chat_reminder'
NOTIFICATION_TYPE_TASK = 'task_reminder'
NOTIFICATION_TYPE = NOTIFICATION_TYPE_CHAT
MAX_AHEAD = datetime.timedelta(days=366)
CLAIM_BATCH = 500
MAX_LIST = 200
TEHRAN_TZ = ZoneInfo('Asia/Tehran')
_UNSET = object()


class ReminderError(Exception):
    """خطای قابل نمایش به کاربر؛ status کد HTTP پاسخ و code کد خطا است."""

    def __init__(self, message, status=400, code='invalid'):
        super().__init__(message)
        self.status = status
        self.code = code


def validate_remind_at(value, now=None):
    now = now or timezone.now()
    if value is None:
        raise ReminderError('زمان یادآوری لازم است', code='missing_remind_at')
    if timezone.is_naive(value):
        value = timezone.make_aware(value)
    if value <= now:
        raise ReminderError('زمان یادآوری باید در آینده باشد', code='past_remind_at')
    if value > now + MAX_AHEAD:
        raise ReminderError('زمان یادآوری حداکثر یک سال بعد است', code='too_far_remind_at')
    return value


def clean_title(title) -> str:
    title = (title or '').strip() if isinstance(title, str) or title is None else None
    if title is None:
        raise ReminderError('عنوان نامعتبر است', code='invalid_title')
    if len(title) > Task.TITLE_MAX_LENGTH:
        raise ReminderError('عنوان بیش از اندازه بلند است', code='title_too_long')
    return title


def clean_note(note) -> str:
    note = (note or '').strip() if isinstance(note, str) or note is None else None
    if note is None:
        raise ReminderError('یادداشت نامعتبر است', code='invalid_note')
    if len(note) > Reminder.NOTE_MAX_LENGTH:
        raise ReminderError('یادداشت حداکثر ۵۰۰ نویسه است', code='note_too_long')
    return note


def clean_recurrence(recurrence) -> str:
    if recurrence in (None, ''):
        return ReminderRecurrence.NONE
    if not isinstance(recurrence, str) or recurrence not in ReminderRecurrence.values:
        raise ReminderError('نوع تکرار نامعتبر است', code='invalid_recurrence')
    return recurrence


def clean_recurrence_until(value, recurrence, remind_at=None):
    if recurrence == ReminderRecurrence.NONE or value in (None, ''):
        return None
    if isinstance(value, datetime.datetime):
        parsed = timezone.localdate(value) if timezone.is_aware(value) else value.date()
    elif isinstance(value, datetime.date):
        parsed = value
    elif isinstance(value, str):
        raw = value.strip()
        try:
            parsed = parse_date(raw) if len(raw) == 10 else None
        except ValueError:
            parsed = None
    else:
        parsed = None
    if parsed is None:
        raise ReminderError('تاریخ پایان تکرار نامعتبر است', code='invalid_recurrence_until')
    if remind_at is not None:
        local_date = remind_at.astimezone(TEHRAN_TZ).date()
        if parsed < local_date:
            raise ReminderError('تاریخ پایان تکرار نباید پیش از زمان یادآوری باشد', code='invalid_recurrence_until')
    return parsed


def _shamsi_month_days(year: int, month: int) -> int:
    if 1 <= month <= 6:
        return 31
    if 7 <= month <= 11:
        return 30
    return 30 if jdatetime.date(year, 1, 1).isleap() else 29


def next_occurrence(remind_at, recurrence, now, recurrence_until=None):
    """
    زمان رخداد بعدی یادآوری تکرارشونده پس از now در زمان محلی Asia/Tehran.
    اگر تکرار نداشته باشد یا از recurrence_until بگذرد، None برمی‌گرداند.
    """
    if not recurrence or recurrence == ReminderRecurrence.NONE:
        return None
    if timezone.is_naive(remind_at):
        remind_at = timezone.make_aware(remind_at, TEHRAN_TZ)
    if timezone.is_naive(now):
        now = timezone.make_aware(now, TEHRAN_TZ)

    local_dt = remind_at.astimezone(TEHRAN_TZ)
    now_local = now.astimezone(TEHRAN_TZ)
    local_time = local_dt.timetz().replace(tzinfo=None)

    if recurrence in (ReminderRecurrence.DAILY, ReminderRecurrence.WEEKLY):
        step_days = 1 if recurrence == ReminderRecurrence.DAILY else 7
        days_diff = (now_local.date() - local_dt.date()).days
        k = max(1, days_diff // step_days)
        while True:
            cand_date = local_dt.date() + datetime.timedelta(days=k * step_days)
            cand_dt = datetime.datetime.combine(cand_date, local_time).replace(tzinfo=TEHRAN_TZ)
            if cand_dt > now:
                break
            k += 1
    elif recurrence == ReminderRecurrence.MONTHLY:
        start_jdate = jdatetime.date.fromgregorian(date=local_dt.date())
        now_jdate = jdatetime.date.fromgregorian(date=now_local.date())
        months_diff = (now_jdate.year - start_jdate.year) * 12 + (now_jdate.month - start_jdate.month)
        k = max(1, months_diff - 1)
        while True:
            total_months = (start_jdate.year * 12 + (start_jdate.month - 1)) + k
            target_year, month_zero = divmod(total_months, 12)
            target_month = month_zero + 1
            target_day = min(start_jdate.day, _shamsi_month_days(target_year, target_month))
            cand_date = jdatetime.date(target_year, target_month, target_day).togregorian()
            cand_dt = datetime.datetime.combine(cand_date, local_time).replace(tzinfo=TEHRAN_TZ)
            if cand_dt > now:
                break
            k += 1
    else:
        return None

    if recurrence_until is not None and cand_dt.date() > recurrence_until:
        return None
    return cand_dt


def open_reminders(user):
    return Reminder.objects.filter(user=user, sent_at__isnull=True, cancelled_at__isnull=True)


def list_reminders(user, status='open'):
    status_val = (status or 'open').strip().lower()
    qs = Reminder.objects.select_related('task').filter(user=user, cancelled_at__isnull=True)
    if status_val == 'open':
        qs = qs.filter(sent_at__isnull=True).order_by('remind_at', 'pk')
    elif status_val == 'sent':
        qs = qs.filter(sent_at__isnull=False).order_by('-sent_at', '-pk')
    elif status_val == 'all':
        qs = qs.order_by('remind_at', 'pk')
    else:
        raise ReminderError('وضعیت نامعتبر است', code='invalid_status')
    return list(qs[:MAX_LIST])


def get_user_reminder(user, reminder_id):
    pk = _pk(reminder_id)
    if pk is None:
        raise ReminderError('یادآوری یافت نشد', status=404, code='not_found')
    reminder = Reminder.objects.select_related('task').filter(pk=pk, user=user).first()
    if reminder is None:
        raise ReminderError('یادآوری یافت نشد', status=404, code='not_found')
    return reminder


def _check_open_limit(user, exclude_pk=None):
    qs = open_reminders(user)
    if exclude_pk is not None:
        qs = qs.exclude(pk=exclude_pk)
    if qs.count() >= Reminder.MAX_OPEN_PER_USER:
        raise ReminderError('حداکثر ۱۰۰ یادآوری باز مجاز است؛ چند یادآوری را لغو کنید', code='open_limit')


def create_reminder(
    user,
    message_id=None,
    remind_at=None,
    note='',
    *,
    title='',
    task_id=None,
    recurrence=ReminderRecurrence.NONE,
    recurrence_until=None,
):
    if message_id == '':
        message_id = None
    if task_id == '':
        task_id = None
    if message_id is not None and task_id is not None:
        raise ReminderError('یادآوری نمی‌تواند همزمان برای پیام و کار باشد', code='invalid_target')

    remind_at = validate_remind_at(remind_at)
    title = clean_title(title)
    note = clean_note(note)
    recurrence = clean_recurrence(recurrence)
    recurrence_until = clean_recurrence_until(recurrence_until, recurrence, remind_at=remind_at)

    msg = None
    task = None
    if message_id is not None:
        if isinstance(message_id, bool):
            raise ReminderError('پیام یافت نشد', status=404, code='not_found')
        msg = readable_message_for(user, message_id)
        if msg is None:
            raise ReminderError('پیام یافت نشد', status=404, code='not_found')
    elif task_id is not None:
        task_pk = None if isinstance(task_id, bool) else _pk(task_id)
        if task_pk is None or not can_view_task(user, task_pk):
            raise ReminderError('کار یافت نشد', status=404, code='not_found')
        task = Task.objects.filter(pk=task_pk).first()
        if task is None:
            raise ReminderError('کار یافت نشد', status=404, code='not_found')
    else:
        if not title and not note:
            raise ReminderError('عنوان یا یادداشت لازم است', code='missing_content')

    with transaction.atomic():
        type(user).objects.select_for_update().filter(pk=user.pk).first()
        _check_open_limit(user)
        reminder = Reminder.objects.create(
            user=user,
            message=msg,
            conversation_id=msg.conversation_id if msg else None,
            message_text=_snapshot_text(msg) if msg else '',
            sender_name=_sender_display(msg.sender) if msg else '',
            task=task,
            title=title,
            remind_at=remind_at,
            note=note,
            recurrence=recurrence,
            recurrence_until=recurrence_until,
        )
        return Reminder.objects.select_related('task').get(pk=reminder.pk)


def reschedule_reminder(user, reminder_id, remind_at=None, note=None):
    """تعویق یا ویرایش یادداشت در چت. یادآوری فرستاده‌شده با زمان تازه دوباره باز می‌شود؛ لغوشده تغییر نمی‌کند."""
    if remind_at is not None:
        remind_at = validate_remind_at(remind_at)
    if note is not None:
        note = clean_note(note)
    with transaction.atomic():
        type(user).objects.select_for_update().filter(pk=user.pk).first()
        reminder = Reminder.objects.select_for_update().filter(pk=reminder_id, user=user).first()
        if reminder is None:
            raise ReminderError('یادآوری یافت نشد', status=404, code='not_found')
        if reminder.cancelled_at is not None:
            raise ReminderError('یادآوری لغو شده است', code='cancelled')
        fields = []
        if remind_at is not None:
            if reminder.sent_at is not None:
                _check_open_limit(user, exclude_pk=reminder.pk)
                reminder.sent_at = None
                fields.append('sent_at')
            reminder.remind_at = remind_at
            fields.append('remind_at')
        if note is not None:
            reminder.note = note
            fields.append('note')
        if fields:
            reminder.save(update_fields=fields)
        return reminder


def update_reminder(
    user,
    reminder_id,
    *,
    title=_UNSET,
    note=_UNSET,
    remind_at=_UNSET,
    recurrence=_UNSET,
    recurrence_until=_UNSET,
):
    """ویرایش یادآوری باز (فقط ردیف‌های باز خود کاربر)."""
    pk = _pk(reminder_id)
    if pk is None:
        raise ReminderError('یادآوری یافت نشد', status=404, code='not_found')

    new_title = clean_title(title) if title is not _UNSET else _UNSET
    new_note = clean_note(note) if note is not _UNSET else _UNSET
    new_remind_at = validate_remind_at(remind_at) if remind_at is not _UNSET else _UNSET
    new_recurrence = clean_recurrence(recurrence) if recurrence is not _UNSET else _UNSET

    with transaction.atomic():
        type(user).objects.select_for_update().filter(pk=user.pk).first()
        reminder = (
            Reminder.objects.select_for_update(of=('self',))
            .select_related('task')
            .filter(pk=pk, user=user)
            .first()
        )
        if reminder is None:
            raise ReminderError('یادآوری یافت نشد', status=404, code='not_found')
        if reminder.cancelled_at is not None:
            raise ReminderError('یادآوری لغو شده است', code='cancelled')
        if reminder.sent_at is not None:
            raise ReminderError('فقط یادآوری باز قابل ویرایش است', code='not_open')

        eff_title = reminder.title if new_title is _UNSET else new_title
        eff_note = reminder.note if new_note is _UNSET else new_note
        if reminder.message_id is None and reminder.task_id is None and not eff_title and not eff_note:
            raise ReminderError('عنوان یا یادداشت لازم است', code='missing_content')

        eff_remind_at = reminder.remind_at if new_remind_at is _UNSET else new_remind_at
        eff_recurrence = reminder.recurrence if new_recurrence is _UNSET else new_recurrence

        fields = []
        if new_title is not _UNSET and new_title != reminder.title:
            reminder.title = new_title
            fields.append('title')
        if new_note is not _UNSET and new_note != reminder.note:
            reminder.note = new_note
            fields.append('note')
        if new_remind_at is not _UNSET and new_remind_at != reminder.remind_at:
            reminder.remind_at = new_remind_at
            fields.append('remind_at')
        if new_recurrence is not _UNSET and new_recurrence != reminder.recurrence:
            reminder.recurrence = new_recurrence
            fields.append('recurrence')

        if recurrence_until is not _UNSET:
            eff_until = clean_recurrence_until(recurrence_until, eff_recurrence, remind_at=eff_remind_at)
            if eff_until != reminder.recurrence_until:
                reminder.recurrence_until = eff_until
                fields.append('recurrence_until')
        elif eff_recurrence == ReminderRecurrence.NONE and reminder.recurrence_until is not None:
            reminder.recurrence_until = None
            fields.append('recurrence_until')
        elif reminder.recurrence_until is not None and new_remind_at is not _UNSET:
            clean_recurrence_until(reminder.recurrence_until, eff_recurrence, remind_at=eff_remind_at)

        if fields:
            reminder.save(update_fields=fields)
        return reminder


def cancel_reminder(user, reminder_id):
    """لغو یادآوری باز خود کاربر (تکرار بی‌اثر). ردیف حذف نمی‌شود."""
    pk = _pk(reminder_id)
    if pk is None:
        raise ReminderError('یادآوری یافت نشد', status=404, code='not_found')
    with transaction.atomic():
        reminder = Reminder.objects.select_for_update().filter(pk=pk, user=user).first()
        if reminder is None:
            raise ReminderError('یادآوری یافت نشد', status=404, code='not_found')
        if reminder.cancelled_at is None and reminder.sent_at is None:
            reminder.cancelled_at = timezone.now()
            reminder.save(update_fields=['cancelled_at'])
        return reminder


def _clip_body(text: str) -> str:
    if len(text) > 120:
        return text[:117] + '...'
    return text


def _notify(reminder):
    from notifications.services import create_notifications, send_live_notifications
    if reminder.message_id is not None:
        body = _clip_body(reminder.title or reminder.note or reminder.message_text or 'پیام')
        title = f'یادآوری پیام {reminder.sender_name}'.strip() if reminder.sender_name else 'یادآوری پیام'
        created = create_notifications(
            [reminder.user_id], title=title, message=body, notification_type=NOTIFICATION_TYPE_CHAT,
            target_model='Conversation', target_id=reminder.conversation_id, active_only=False,
        )
        extra = {'message_id': reminder.message_id, 'reminder_id': reminder.pk,
                 'conversation_id': reminder.conversation_id}
        transaction.on_commit(
            lambda c=created, nt=NOTIFICATION_TYPE_CHAT, ex=extra: send_live_notifications(c, nt, extra=ex)
        )
        return

    if reminder.task_id is not None:
        # عنوان کار فقط وقتی کاربر هنوز آن کار را می‌بیند (پس از پایان دسترسی، عنوان نشت نکند)
        task_title = reminder.task.title if reminder.task and can_view_task(reminder.user, reminder.task_id) else ''
        body = _clip_body(reminder.title or reminder.note or task_title or 'یادآوری کار')
        title = 'یادآوری کار'
        url = f'/app/tasks/{reminder.task_id}'
        target_model = 'Task'
        target_id = reminder.task_id
        extra = {'reminder_id': reminder.pk, 'task_id': reminder.task_id}
    else:
        body = _clip_body(reminder.title or reminder.note or 'یادآوری')
        title = 'یادآوری'
        url = f'/app/tasks/reminders/{reminder.pk}'
        target_model = 'Reminder'
        target_id = reminder.pk
        extra = {'reminder_id': reminder.pk}

    created = create_notifications(
        [reminder.user_id],
        title=title,
        message=body,
        notification_type=NOTIFICATION_TYPE_TASK,
        target_model=target_model,
        target_id=target_id,
        url=url,
        active_only=False,
    )
    transaction.on_commit(
        lambda c=created, nt=NOTIFICATION_TYPE_TASK, ex=extra: send_live_notifications(c, nt, extra=ex)
    )


def send_due_reminders(now=None) -> int:
    """قدم زمان‌بند: یادآوری‌های رسیده، هر کدام فقط یک بار."""
    from communications.models import ChatUserPolicy
    now = now or timezone.now()
    chat_blocked = ChatUserPolicy.objects.filter(chat_allowed=False, user__is_superuser=False).values('user_id')
    task_blocked = TaskUserPolicy.objects.filter(tasks_allowed=False).values('user_id')
    with transaction.atomic():
        rows = list(
            Reminder.objects.select_for_update(skip_locked=True, of=('self',))
            .select_related('user', 'task')
            .filter(sent_at__isnull=True, cancelled_at__isnull=True, remind_at__lte=now, user__is_active=True)
            .exclude(Q(message_id__isnull=False) & Q(user_id__in=chat_blocked))
            .exclude(Q(message_id__isnull=True) & (Q(user__is_superuser=True) | Q(user_id__in=task_blocked)))
            .order_by('remind_at', 'pk')[:CLAIM_BATCH]
        )
        if not rows:
            return 0
        to_send = [r for r in rows if r.message_id is not None or tasks_allowed(r.user)]
        if not to_send:
            return 0
        Reminder.objects.filter(
            pk__in=[r.pk for r in to_send],
            sent_at__isnull=True,
            cancelled_at__isnull=True,
        ).update(sent_at=now)
        for reminder in to_send:
            _notify(reminder)
            if reminder.recurrence != ReminderRecurrence.NONE:
                next_at = next_occurrence(
                    reminder.remind_at,
                    reminder.recurrence,
                    now,
                    recurrence_until=reminder.recurrence_until,
                )
                if next_at is not None:
                    Reminder.objects.create(
                        user=reminder.user,
                        message=reminder.message,
                        conversation_id=reminder.conversation_id,
                        message_text=reminder.message_text,
                        sender_name=reminder.sender_name,
                        remind_at=next_at,
                        note=reminder.note,
                        title=reminder.title,
                        task=reminder.task,
                        recurrence=reminder.recurrence,
                        recurrence_until=reminder.recurrence_until,
                        previous=reminder,
                    )
        # صفحهٔ «یادآوری‌ها»ی بازِ صاحب یادآوری بی‌بازخوانی دستی وضعیت «فرستاده‌شده» را می‌بیند
        from .notify import broadcast_reminders_changed
        broadcast_reminders_changed({r.user_id for r in to_send})
        return len(to_send)


def scheduler_step(now, today):
    """قدم ثبت‌شده در `workflow_scheduler_steps`."""
    return send_due_reminders(now)
