"""
منطق کمکی پیام‌های چت برای ساخت کار و یادآوری.
فقط این سه تابع کمکی پیام در پیام‌رسان می‌مانند؛ بقیهٔ منطق یادآوری به tasks.reminders منتقل شده است.
"""
from .models import Message, MessageHidden


def _sender_display(sender) -> str:
    if not sender:
        return ''
    return (f"{sender.first_name or ''} {sender.last_name or ''}".strip() or sender.username or '')[:150]


def _snapshot_text(msg) -> str:
    text = (msg.text or '').strip()
    if not text and msg.attachments.exists():
        text = '[فایل ضمیمه]'
    from tasks.models import Task
    return text[:Task.SNAPSHOT_MAX_LENGTH]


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
