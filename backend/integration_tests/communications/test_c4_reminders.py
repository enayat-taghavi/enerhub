"""
چ۴ (طرح کارهای چت): یادآوری پیام.
- ساخت روی پیام خوانا؛ پیام گفتگوی ناخوانا یا پنهان‌شده ← 404
- هر یادآوری فقط یک بار می‌رود، حتی با دو دور زمان‌بند پشت سر هم؛ لغوشده نمی‌رود
- یادآوری کاربر دیگر دیده یا تغییر داده نمی‌شود
- با حذف پیام، یادآوری با عکس متن می‌ماند و می‌رود
"""
from datetime import timedelta

from django.utils import timezone
from rest_framework import status

from communications.models import ChatReminder, Message, MessageHidden
from communications.reminders import send_due_reminders
from notifications.models import Notification
from workflow.scheduler import run_tick
from .base import BaseCommsTestCase

URL = '/api/communications/reminders/'


class C4ReminderTests(BaseCommsTestCase):
    def _create(self, user, msg, minutes=30, **extra):
        self.auth(user)
        body = {'message_id': msg.id, 'remind_at': (timezone.now() + timedelta(minutes=minutes)).isoformat()}
        body.update(extra)
        return self.client.post(URL, body, format='json')

    def _tick(self, now):
        with self.captureOnCommitCallbacks(execute=True):
            return send_due_reminders(now)

    def _reminder_notifs(self, user):
        return Notification.objects.filter(recipient=user, notification_type='chat_reminder')

    def test_create_list_and_snapshot(self):
        resp = self._create(self.staff_wh1, self.direct_message, note='x')
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.data)
        rem = ChatReminder.objects.get(pk=resp.data['id'])
        self.assertEqual(rem.user, self.staff_wh1)
        self.assertEqual(rem.conversation_id, self.direct_conv.id)
        self.assertEqual(rem.message_text, (self.direct_message.text or '').strip())
        listed = self.client.get(URL)
        self.assertEqual([r['id'] for r in listed.data], [rem.pk])

    def test_outsider_message_404(self):
        resp = self._create(self.staff_wh2, self.direct_message)
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)
        self.assertFalse(ChatReminder.objects.exists())

    def test_hidden_message_404(self):
        MessageHidden.objects.create(user=self.staff_wh1, message=self.direct_message)
        resp = self._create(self.staff_wh1, self.direct_message)
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)

    def test_past_time_rejected(self):
        resp = self._create(self.staff_wh1, self.direct_message, minutes=-5)
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)

    def test_sent_once_even_with_two_ticks(self):
        rem_id = self._create(self.staff_wh1, self.direct_message, minutes=10).data['id']
        later = timezone.now() + timedelta(minutes=11)
        self.assertEqual(self._tick(timezone.now()), 0)
        self.assertEqual(self._tick(later), 1)
        self.assertEqual(self._tick(later), 0)
        with self.captureOnCommitCallbacks(execute=True):
            stats = run_tick(later + timedelta(minutes=1), last_reconciled_at=later)
        self.assertEqual(stats['steps'].get('chat_reminders'), 0)
        self.assertEqual(self._reminder_notifs(self.staff_wh1).count(), 1)
        self.assertIsNotNone(ChatReminder.objects.get(pk=rem_id).sent_at)

    def test_cancelled_not_sent(self):
        rem_id = self._create(self.staff_wh1, self.direct_message, minutes=10).data['id']
        resp = self.client.post(f'{URL}{rem_id}/cancel/')
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(self._tick(timezone.now() + timedelta(minutes=20)), 0)
        self.assertFalse(self._reminder_notifs(self.staff_wh1).exists())

    def test_other_user_cannot_see_or_change(self):
        rem_id = self._create(self.staff_wh1, self.direct_message).data['id']
        self.auth(self.manager_wh1)
        self.assertEqual(self.client.get(URL).data, [])
        later = (timezone.now() + timedelta(hours=2)).isoformat()
        self.assertEqual(self.client.patch(f'{URL}{rem_id}/', {'remind_at': later}, format='json').status_code,
                         status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.client.post(f'{URL}{rem_id}/cancel/').status_code, status.HTTP_404_NOT_FOUND)
        self.assertIsNone(ChatReminder.objects.get(pk=rem_id).cancelled_at)

    def test_deleted_message_keeps_snapshot(self):
        msg = Message.objects.create(conversation=self.direct_conv, sender=self.manager_wh1, text='keep me')
        rem_id = self._create(self.staff_wh1, msg, minutes=10).data['id']
        msg.text = ''
        msg.is_deleted = True
        msg.save(update_fields=['text', 'is_deleted', 'updated_at'])
        self.assertEqual(self._tick(timezone.now() + timedelta(minutes=11)), 1)
        rem = ChatReminder.objects.get(pk=rem_id)
        self.assertEqual(rem.message_text, 'keep me')
        self.assertIn('keep me', self._reminder_notifs(self.staff_wh1).get().message)

    def test_snooze_reopens_sent_reminder_once(self):
        rem_id = self._create(self.staff_wh1, self.direct_message, minutes=10).data['id']
        self.assertEqual(self._tick(timezone.now() + timedelta(minutes=11)), 1)
        later = timezone.now() + timedelta(hours=1)
        resp = self.client.patch(f'{URL}{rem_id}/', {'remind_at': later.isoformat()}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertIsNone(resp.data['sent_at'])
        self.assertEqual(self._tick(later - timedelta(minutes=1)), 0)
        self.assertEqual(self._tick(later + timedelta(minutes=1)), 1)
        self.assertEqual(self._tick(later + timedelta(minutes=2)), 0)
        self.assertEqual(self._reminder_notifs(self.staff_wh1).count(), 2)

    def test_open_limit_100(self):
        at = timezone.now() + timedelta(days=1)
        ChatReminder.objects.bulk_create([
            ChatReminder(user=self.staff_wh1, message=self.direct_message, conversation_id=self.direct_conv.id,
                         remind_at=at) for _ in range(ChatReminder.MAX_OPEN_PER_USER)
        ])
        resp = self._create(self.staff_wh1, self.direct_message)
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(ChatReminder.objects.filter(user=self.staff_wh1).count(), ChatReminder.MAX_OPEN_PER_USER)

    def test_blocked_user_reminder_stays_open(self):
        from communications.models import ChatUserPolicy
        rem_id = self._create(self.staff_wh1, self.direct_message, minutes=10).data['id']
        ChatUserPolicy.objects.update_or_create(user=self.staff_wh1, defaults={"chat_allowed": False})
        self.assertEqual(self._tick(timezone.now() + timedelta(minutes=11)), 0)
        rem = ChatReminder.objects.get(pk=rem_id)
        self.assertIsNone(rem.sent_at)
        self.assertIsNone(rem.cancelled_at)

    def test_notification_failure_keeps_reminder_open(self):
        from unittest import mock
        rem_id = self._create(self.staff_wh1, self.direct_message, minutes=10).data['id']
        later = timezone.now() + timedelta(minutes=11)
        with mock.patch('notifications.services.create_notifications', side_effect=RuntimeError('db down')):
            with self.assertRaises(RuntimeError):
                self._tick(later)
        self.assertIsNone(ChatReminder.objects.get(pk=rem_id).sent_at)
        self.assertEqual(self._tick(later), 1)
        self.assertEqual(self._reminder_notifs(self.staff_wh1).count(), 1)
