"""
چ۲ (طرح کارهای چت): «حذف برای من» و قاعده‌های تازهٔ «حذف برای همه».
- پنهان‌شده برای من، دیده‌شده برای دیگری (فهرست، شمار نخوانده، آخرین پیام)
- حذف برای همه پس از ۴۸ ساعت ← 403
- مالک/مدیر گروه پیام دیگری را حذف می‌کند؛ عضو عادی نه
- کاربر بیرون از گفتگو ← 404
- شمار پرس‌وجوی فهرست با پیام پنهان ثابت می‌ماند
"""
from datetime import timedelta

from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status

from communications.models import (
    ConversationParticipant, Message, MessageAttachment, MessageHidden, ParticipantRole, PinnedMessage
)
from communications.membership import add_members
from .base import BaseCommsTestCase

HIDE_URL = '/api/communications/messages/hide/'
BULK_DELETE_URL = '/api/communications/messages/bulk-delete/'


def list_url(conv):
    return f'/api/communications/messages/?conversation_id={conv.id}'


def msg_url(msg):
    return f'/api/communications/messages/{msg.id}/'


class C2DeleteForMeTests(BaseCommsTestCase):
    def _ids(self, resp):
        data = resp.data['results'] if isinstance(resp.data, dict) else resp.data
        return [m['id'] for m in data]

    def _conv_row(self, user, conv):
        self.auth(user)
        resp = self.client.get('/api/communications/conversations/')
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        rows = resp.data['results'] if isinstance(resp.data, dict) else resp.data
        return next(r for r in rows if str(r['id']) == str(conv.id))

    # ── delete for me ─────────────────────────────────────────────
    def test_hidden_for_me_still_visible_for_other(self):
        newer = Message.objects.create(conversation=self.direct_conv, sender=self.manager_wh1, text='newer')
        self.auth(self.staff_wh1)
        resp = self.client.post(HIDE_URL, {'message_ids': [newer.id]}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertTrue(MessageHidden.objects.filter(user=self.staff_wh1, message=newer).exists())

        # hidden for the staff member: not in the list, not the last message, not unread
        ids = self._ids(self.client.get(list_url(self.direct_conv)))
        self.assertNotIn(newer.id, ids)
        self.assertIn(self.direct_message.id, ids)
        row = self._conv_row(self.staff_wh1, self.direct_conv)
        self.assertEqual(str(row['last_message']['id']), str(self.direct_message.id))
        self.assertEqual(row['unread_count'], 1)

        # the sender still sees it everywhere; the message itself is untouched
        self.auth(self.manager_wh1)
        ids = self._ids(self.client.get(list_url(self.direct_conv)))
        self.assertIn(newer.id, ids)
        row = self._conv_row(self.manager_wh1, self.direct_conv)
        self.assertEqual(str(row['last_message']['id']), str(newer.id))
        newer.refresh_from_db()
        self.assertFalse(newer.is_deleted)

    def test_hide_is_idempotent_and_keeps_attachment(self):
        att = MessageAttachment.objects.create(
            message=self.direct_message, file='chat_attachments/c2_keep.txt', file_name='c2_keep.txt'
        )
        self.auth(self.staff_wh1)
        for _ in range(2):
            resp = self.client.post(HIDE_URL, {'message_ids': [self.direct_message.id]}, format='json')
            self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(MessageHidden.objects.filter(user=self.staff_wh1, message=self.direct_message).count(), 1)
        self.assertTrue(MessageAttachment.objects.filter(pk=att.pk).exists())

    def test_hidden_pinned_message_left_out_of_pinned_list_for_me_only(self):
        PinnedMessage.objects.create(
            conversation=self.direct_conv, message=self.direct_message, pinned_by=self.manager_wh1
        )
        self.auth(self.staff_wh1)
        self.assertEqual(self.client.post(HIDE_URL, {'message_ids': [self.direct_message.id]}, format='json').status_code, 200)
        pinned = lambda row: [str(p['id']) for p in row['pinned_messages']]
        self.assertNotIn(str(self.direct_message.id), pinned(self._conv_row(self.staff_wh1, self.direct_conv)))
        self.auth(self.staff_wh1)
        detail = self.client.get(f'/api/communications/conversations/{self.direct_conv.id}/')
        self.assertNotIn(str(self.direct_message.id), pinned(detail.data))
        self.assertIn(str(self.direct_message.id), pinned(self._conv_row(self.manager_wh1, self.direct_conv)))

    def test_hide_validates_input(self):
        self.auth(self.staff_wh1)
        self.assertEqual(self.client.post(HIDE_URL, {'message_ids': []}, format='json').status_code, 400)
        self.assertEqual(self.client.post(HIDE_URL, {'message_ids': ['x']}, format='json').status_code, 400)
        too_many = list(range(1, 22))
        self.assertEqual(self.client.post(HIDE_URL, {'message_ids': too_many}, format='json').status_code, 400)

    # ── delete for everyone: time window ──────────────────────────
    def test_sender_delete_for_everyone_after_48h_forbidden(self):
        Message.objects.filter(pk=self.direct_message.pk).update(created_at=timezone.now() - timedelta(hours=49))
        self.auth(self.manager_wh1)
        resp = self.client.delete(msg_url(self.direct_message))
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)
        resp = self.client.post(BULK_DELETE_URL, {'message_ids': [self.direct_message.id]}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)
        self.direct_message.refresh_from_db()
        self.assertFalse(self.direct_message.is_deleted)
        # delete for me stays possible
        resp = self.client.post(HIDE_URL, {'message_ids': [self.direct_message.id]}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_200_OK)

    def test_sender_delete_for_everyone_within_48h_allowed(self):
        Message.objects.filter(pk=self.direct_message.pk).update(created_at=timezone.now() - timedelta(hours=47))
        self.auth(self.manager_wh1)
        resp = self.client.delete(msg_url(self.direct_message))
        self.assertEqual(resp.status_code, status.HTTP_204_NO_CONTENT)
        self.assertTrue(Message.all_objects.get(pk=self.direct_message.pk).is_deleted)

    # ── group owner / admin ──────────────────────────────────────
    def test_group_owner_deletes_other_members_message_any_time(self):
        msg = Message.objects.create(conversation=self.wh1_group, sender=self.staff_wh1, text='old member msg')
        Message.objects.filter(pk=msg.pk).update(created_at=timezone.now() - timedelta(days=30))
        self.auth(self.manager_wh1)  # owner
        resp = self.client.delete(msg_url(msg))
        self.assertEqual(resp.status_code, status.HTTP_204_NO_CONTENT)
        self.assertTrue(Message.all_objects.get(pk=msg.pk).is_deleted)

    def test_group_admin_bulk_deletes_other_members_message(self):
        other = self.staff_wh2
        add_members(self.wh1_group, [other])
        ConversationParticipant.objects.filter(
            conversation=self.wh1_group, user=self.staff_wh1, left_at__isnull=True
        ).update(role=ParticipantRole.ADMIN)
        msg = Message.objects.create(conversation=self.wh1_group, sender=other, text='by plain member')
        self.auth(self.staff_wh1)
        resp = self.client.post(BULK_DELETE_URL, {'message_ids': [msg.id]}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertTrue(Message.all_objects.get(pk=msg.pk).is_deleted)

    def test_plain_member_cannot_delete_others_message_for_everyone(self):
        msg = Message.objects.create(conversation=self.wh1_group, sender=self.manager_wh1, text='owner msg')
        self.auth(self.staff_wh1)  # plain member
        self.assertEqual(self.client.delete(msg_url(msg)).status_code, status.HTTP_403_FORBIDDEN)
        resp = self.client.post(BULK_DELETE_URL, {'message_ids': [msg.id]}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_403_FORBIDDEN)
        self.assertFalse(Message.all_objects.get(pk=msg.pk).is_deleted)
        # direct chat: the other side cannot delete the sender's message for everyone either
        self.assertEqual(self.client.delete(msg_url(self.direct_message)).status_code, status.HTTP_403_FORBIDDEN)

    # ── outsider ─────────────────────────────────────────────────
    def test_outsider_gets_404(self):
        self.auth(self.staff_wh2)
        self.assertEqual(self.client.delete(msg_url(self.direct_message)).status_code, status.HTTP_404_NOT_FOUND)
        resp = self.client.post(HIDE_URL, {'message_ids': [self.direct_message.id]}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)
        resp = self.client.post(BULK_DELETE_URL, {'message_ids': [self.direct_message.id]}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)
        self.assertFalse(MessageHidden.objects.filter(message=self.direct_message).exists())
        self.assertFalse(Message.all_objects.get(pk=self.direct_message.pk).is_deleted)

    # ── query count ──────────────────────────────────────────────
    def test_list_query_count_constant_with_hidden_messages(self):
        def count_queries():
            self.auth(self.staff_wh1)
            with CaptureQueriesContext(connection) as ctx:
                resp = self.client.get(list_url(self.direct_conv))
            self.assertEqual(resp.status_code, status.HTTP_200_OK)
            return len(ctx.captured_queries)

        for i in range(2):
            m = Message.objects.create(conversation=self.direct_conv, sender=self.manager_wh1, text=f'a{i}')
            MessageHidden.objects.create(user=self.staff_wh1, message=m)
        count_queries()  # warm the settings cache (first call reads SystemSetting once)
        small = count_queries()
        for i in range(6):
            m = Message.objects.create(conversation=self.direct_conv, sender=self.manager_wh1, text=f'b{i}')
            MessageHidden.objects.create(user=self.staff_wh1, message=m)
            Message.objects.create(conversation=self.direct_conv, sender=self.manager_wh1, text=f'c{i}')
        self.assertEqual(count_queries(), small)
