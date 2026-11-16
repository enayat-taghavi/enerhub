"""
یادآوری پیام چت (چ۴ طرح کارها و یادآوری‌های چت).

- ساخت فقط برای پیامی که کاربر می‌تواند بخواند (پیام پنهان‌شده برای او یا گفتگوی ناخوانا ← 404).
- هر کاربر فقط ردیف‌های خودش را می‌بیند و تغییر می‌دهد؛ حداکثر ۱۰۰ یادآوری باز.
- قدم زمان‌بند (`send_due_reminders`) در زمان‌بند هسته از راه نقطهٔ توسعهٔ `workflow_scheduler_steps` اجرا
  می‌شود. «فقط یک بار» حتی با دو زمان‌بند هم‌زمان: ردیف‌های رسیده با select_for_update(skip_locked=True)
  برداشته و sent_at و ردیف اعلان در همان تراکنش ساخته می‌شوند؛ پیام زنده و پوش پس از commit.
- کاربر غیرفعال یا بسته‌شده برداشته نمی‌شود؛ یادآوری‌اش باز می‌ماند و هرگز بی‌صدا دور ریخته نمی‌شود.
"""
import datetime
import logging

from django.db import transaction
from django.utils import timezone

from .models import ChatReminder, Message, MessageHidden

logger = logging.getLogger(__name__)

NOTIFICATION_TYPE = 'chat_reminder'
MAX_AHEAD = datetime.timedelta(days=366)
CLAIM_BATCH = 500


class ReminderError(Exception):
    """خطای قابل نمایش به کاربر؛ status کد HTTP پاسخ است."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _sender_display(sender) -> str:
    if not sender:
        return ''
    return (f"{sender.first_name or ''} {sender.last_name or ''}".strip() or sender.username or '')[:150]


def _snapshot_text(msg) -> str:
    text = (msg.text or '').strip()
    if not text and msg.attachments.exists():
        text = '[فایل ضمیمه]'
    return text[:ChatReminder.SNAPSHOT_MAX_LENGTH]


def readable_message_for(user, message_id):
    """پیام فعال که کاربر می‌خواند و برای خودش پنهان نکرده؛ وگرنه None (پاسخ 404 برای بیرونی‌ها)."""
    from .access import can_read_conversation
    try:
        message_id = int(message_id)
    except (TypeError, ValueError):
        return None
    msg = Message.objects.select_related('conversation', 'sender').filter(pk=message_id).first()
    if msg is None or msg.is_system:
        return None
    if not can_read_conversation(user, msg.conversation):
        return None
    if MessageHidden.objects.filter(user=user, message=msg).exists():
        return None
    return msg


def validate_remind_at(value, now=None):
    now = now or timezone.now()
    if value is None:
        raise ReminderError('زمان یادآوری لازم است')
    if timezone.is_naive(value):
        value = timezone.make_aware(value)
    if value <= now:
        raise ReminderError('زمان یادآوری باید در آینده باشد')
    if value > now + MAX_AHEAD:
        raise ReminderError('زمان یادآوری حداکثر یک سال بعد است')
    return value


def clean_note(note) -> str:
    note = (note or '').strip() if isinstance(note, str) or note is None else None
    if note is None:
        raise ReminderError('یادداشت نامعتبر است')
    if len(note) > ChatReminder.NOTE_MAX_LENGTH:
        raise ReminderError('یادداشت حداکثر ۵۰۰ نویسه است')
    return note


def open_reminders(user):
    return ChatReminder.objects.filter(user=user, sent_at__isnull=True, cancelled_at__isnull=True)


def _check_open_limit(user, exclude_pk=None):
    qs = open_reminders(user)
    if exclude_pk is not None:
        qs = qs.exclude(pk=exclude_pk)
    if qs.count() >= ChatReminder.MAX_OPEN_PER_USER:
        raise ReminderError('حداکثر ۱۰۰ یادآوری باز مجاز است؛ چند یادآوری را لغو کنید')


def create_reminder(user, message_id, remind_at, note=''):
    remind_at = validate_remind_at(remind_at)
    note = clean_note(note)
    msg = readable_message_for(user, message_id)
    if msg is None:
        raise ReminderError('پیام یافت نشد', status=404)
    with transaction.atomic():
        # قفل ردیف کاربر: دو درخواست هم‌زمان از سقف ۱۰۰ رد نشوند
        type(user).objects.select_for_update().filter(pk=user.pk).first()
        _check_open_limit(user)
        return ChatReminder.objects.create(
            user=user, message=msg, conversation_id=msg.conversation_id,
            message_text=_snapshot_text(msg), sender_name=_sender_display(msg.sender),
            remind_at=remind_at, note=note,
        )


def reschedule_reminder(user, reminder_id, remind_at=None, note=None):
    """تعویق یا ویرایش یادداشت. یادآوری فرستاده‌شده با زمان تازه دوباره باز می‌شود؛ لغوشده تغییر نمی‌کند."""
    if remind_at is not None:
        remind_at = validate_remind_at(remind_at)
    if note is not None:
        note = clean_note(note)
    with transaction.atomic():
        type(user).objects.select_for_update().filter(pk=user.pk).first()
        reminder = ChatReminder.objects.select_for_update().filter(pk=reminder_id, user=user).first()
        if reminder is None:
            raise ReminderError('یادآوری یافت نشد', status=404)
        if reminder.cancelled_at is not None:
            raise ReminderError('یادآوری لغو شده است')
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


def cancel_reminder(user, reminder_id):
    """لغو یادآوری باز خود کاربر (تکرار بی‌اثر). ردیف حذف نمی‌شود."""
    with transaction.atomic():
        reminder = ChatReminder.objects.select_for_update().filter(pk=reminder_id, user=user).first()
        if reminder is None:
            raise ReminderError('یادآوری یافت نشد', status=404)
        if reminder.cancelled_at is None and reminder.sent_at is None:
            reminder.cancelled_at = timezone.now()
            reminder.save(update_fields=['cancelled_at'])
        return reminder


def _notify(reminder):
    """
    ردیف اعلان در همان تراکنشِ sent_at ساخته می‌شود (خطا ← برگشت کل قدم و تلاش در دور بعد)، تا یادآوری هرگز
    «فرستاده» علامت نخورد و اعلانش گم شود. پیام زنده و پوش پس از commit.
    """
    from notifications.services import create_notifications, send_live_notifications
    body = reminder.note or reminder.message_text or 'پیام'
    if len(body) > 120:
        body = body[:117] + '...'
    title = f'یادآوری پیام {reminder.sender_name}'.strip() if reminder.sender_name else 'یادآوری پیام'
    created = create_notifications(
        [reminder.user_id], title=title, message=body, notification_type=NOTIFICATION_TYPE,
        target_model='Conversation', target_id=reminder.conversation_id, active_only=False,
    )
    extra = {'message_id': reminder.message_id, 'reminder_id': reminder.pk,
             'conversation_id': reminder.conversation_id}
    transaction.on_commit(lambda: send_live_notifications(created, NOTIFICATION_TYPE, extra=extra))


def send_due_reminders(now=None) -> int:
    """قدم زمان‌بند: یادآوری‌های رسیده، هر کدام فقط یک بار."""
    from .models import ChatUserPolicy
    now = now or timezone.now()
    # کاربر بسته‌شده (غیر مدیر کل، مثل blocked_user_ids) در خود پرس‌وجو کنار می‌رود تا جای دیگران را در دسته نگیرد
    blocked = ChatUserPolicy.objects.filter(chat_allowed=False, user__is_superuser=False).values('user_id')
    with transaction.atomic():
        rows = list(
            ChatReminder.objects.select_for_update(skip_locked=True, of=('self',))
            .filter(sent_at__isnull=True, cancelled_at__isnull=True, remind_at__lte=now, user__is_active=True)
            .exclude(user_id__in=blocked)
            .order_by('remind_at', 'pk')[:CLAIM_BATCH]
        )
        if not rows:
            return 0
        ChatReminder.objects.filter(pk__in=[r.pk for r in rows], sent_at__isnull=True,
                                    cancelled_at__isnull=True).update(sent_at=now)
        for reminder in rows:
            _notify(reminder)
        return len(rows)


def scheduler_step(now, today):
    """قدم ثبت‌شده در `workflow_scheduler_steps`؛ امضای (now, today) مثل بقیهٔ قدم‌های زمان‌بند."""
    return send_due_reminders(now)
