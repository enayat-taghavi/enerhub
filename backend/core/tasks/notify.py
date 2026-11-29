"""
اعلان‌های ماژول کارها و پخش زندهٔ تغییر سند (بخش ۴.۶ طرح کارها).
"""
import logging

from django.db import transaction

from notifications.services import create_notifications, send_live_notifications

logger = logging.getLogger(__name__)

TASK_APPROVED_TYPE = 'task_approved'
TASK_CANCELLED_TYPE = 'task_cancelled'
TASK_COMMENT_TYPE = 'task_comment'

COMMENT_PREVIEW_LENGTH = 120


def _thread_url(task_id: int, assignment_id: int) -> str:
    return f'/app/tasks/{task_id}/thread/{assignment_id}'


def _send_module_notification(user_ids, *, title, message, notification_type, task, assignment):
    if not user_ids:
        return []
    created = create_notifications(
        user_ids,
        title=title,
        message=message,
        notification_type=notification_type,
        target_model='Task',
        target_id=task.pk,
        url=_thread_url(task.pk, assignment.pk),
    )
    if created:
        extra = {'task_id': task.pk, 'assignment_id': assignment.pk}
        transaction.on_commit(
            lambda rows=created, ntype=notification_type, cid=task.company_id, ex=extra: (
                send_live_notifications(rows, ntype, company_id=cid, extra=ex)
            )
        )
    return created


def notify_approved(task, assignment):
    """اعلان تأیید کار برای مسئول انجام."""
    if not assignment.assignee_id:
        return []
    return _send_module_notification(
        [assignment.assignee_id],
        title='کار شما تأیید شد',
        message=task.title or 'کار',
        notification_type=TASK_APPROVED_TYPE,
        task=task,
        assignment=assignment,
    )


def notify_cancelled(task, assignment, *, actor_id=None):
    """اعلان لغو کار برای مسئول انجام (وقتی اقدام‌کننده خودش نیست)."""
    if not assignment.assignee_id or assignment.assignee_id == actor_id:
        return []
    return _send_module_notification(
        [assignment.assignee_id],
        title='کار لغو شد',
        message=task.title or 'کار',
        notification_type=TASK_CANCELLED_TYPE,
        task=task,
        assignment=assignment,
    )


def notify_comment(task, assignment, *, actor_id, is_assignee_side: bool, text: str = ''):
    """اعلان یادداشت تازه به طرف مقابل (سازنده اگر اقدام از سمت مسئول باشد، وگرنه مسئول)."""
    recipient_id = task.created_by_id if is_assignee_side else assignment.assignee_id
    if not recipient_id or recipient_id == actor_id:
        return []
    preview = (text or '').strip()[:COMMENT_PREVIEW_LENGTH] or (task.title or '')[:COMMENT_PREVIEW_LENGTH]
    return _send_module_notification(
        [recipient_id],
        title='یادداشت تازه روی کار',
        message=preview,
        notification_type=TASK_COMMENT_TYPE,
        task=task,
        assignment=assignment,
    )


def _task_audience(task_id) -> set:
    """سازنده، مسئولان و دریافت‌کنندگان کارهای باز موتور (جانشین‌ها هم) — همان کسانی که این کار را می‌بینند."""
    from workflow.models import WorkflowTaskRecipient

    from .models import Task, TaskAssignment

    ids = set()
    creator_id = Task.objects.filter(pk=task_id).values_list('created_by_id', flat=True).first()
    if creator_id:
        ids.add(creator_id)
    rows = list(TaskAssignment.objects.filter(task_id=task_id).values_list('assignee_id', 'current_wf_task_id'))
    ids.update(assignee_id for assignee_id, _ in rows if assignee_id)
    wf_ids = [wf_id for _, wf_id in rows if wf_id]
    if wf_ids:
        ids.update(WorkflowTaskRecipient.objects.filter(task_id__in=wf_ids).values_list('user_id', flat=True))
    ids.discard(None)
    return ids


def _send_to_users(user_ids, payload):
    """پس از commit، پی‌لود را فقط به کانال شخصی این کاربران می‌فرستد؛ خطای پخش هرگز کار اصلی را نمی‌شکند."""
    def _send():
        try:
            from asgiref.sync import async_to_sync
            from channels.layers import get_channel_layer
            channel_layer = get_channel_layer()
            if channel_layer is None:
                return
            ids = user_ids() if callable(user_ids) else user_ids
            for uid in sorted(ids):
                async_to_sync(channel_layer.group_send)(f'user_{uid}', payload)
        except Exception as e:
            logger.warning(f'[WebSocket] {payload.get("doc_type")} document_changed not sent: {e}')

    transaction.on_commit(_send)


def broadcast_reminders_changed(user_ids):
    """یادآوری‌های این کاربران عوض شد (فرستاده شد): صفحهٔ یادآوری‌ها بی‌صدا دوباره می‌خواند. پی‌لود بی‌شرکت و بی‌داده است."""
    ids = {uid for uid in user_ids if uid}
    if not ids:
        return
    _send_to_users(ids, {
        'type': 'send_notification',
        'type_str': 'document_changed',
        'doc_type': 'reminder',
        'doc_id': None,
        'action': 'updated',
        'status': None,
        'company_id': None,
        'section_id': None,
        'client_tab_id': None,
        'sender_id': None,
    })


def broadcast_task_changed(task, *, action='updated'):
    """
    پخش زندهٔ تغییر کار پس از commit، فقط به کانال شخصی کسانی که کار را می‌بینند (نه همهٔ اعضای شرکت):
    تغییر هر کار دیگر برای بقیه درخواست شمارنده و بازخوانی فهرست نمی‌سازد. پی‌لود فقط شناسه و وضعیت دارد.
    """
    from accounts.middleware import get_current_client_tab_id

    payload = {
        'type': 'send_notification',
        'type_str': 'document_changed',
        'doc_type': 'task',
        'doc_id': task.pk,
        'action': action,
        'status': 'closed' if task.is_closed else 'open',
        'company_id': task.company_id,
        'section_id': None,
        'client_tab_id': get_current_client_tab_id(),
        'sender_id': None,
    }
    task_id = task.pk
    # گیرندگان پس از commit خوانده می‌شوند تا مسئولان و جانشینان تازهٔ همین تراکنش هم باشند
    _send_to_users(lambda: _task_audience(task_id), payload)
