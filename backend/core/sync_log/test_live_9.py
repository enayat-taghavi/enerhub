"""گام ۹ طرح آفلاین‌محور: نشانهٔ زندهٔ sync_changed و تازه‌شدن دامنهٔ شرکت‌های اتصال اعلان."""
import inspect
import time
from unittest.mock import AsyncMock, MagicMock, patch

from asgiref.sync import async_to_sync
from django.contrib.auth import get_user_model
from django.test import TestCase

from companies.models import Company, UserCompanyAccess
from core.notifications.consumers import NotificationConsumer
from sync_log import live
from sync_log.models import SyncChange

User = get_user_model()


def sent(layer):
    return [(c.args[0], c.args[1]) for c in layer.group_send.call_args_list
            if c.args[1].get('type_str') == live.EVENT_TYPE]


class SyncChangedEventTests(TestCase):
    def setUp(self):
        live._local.buf = None
        self.layer = MagicMock()
        self.layer.group_send = AsyncMock()
        p = patch('channels.layers.get_channel_layer', return_value=self.layer)
        p.start()
        self.addCleanup(p.stop)

    def test_1_messages_go_only_to_company_and_user_groups(self):
        out = live.live_messages({5: 10, 3: 7}, {9: 11})
        self.assertEqual([g for g, _ in out], ['company_3_notifications', 'company_5_notifications', 'user_9'])
        self.assertEqual(out[1][1], {'type': 'send_notification', 'type_str': 'sync_changed', 'message': '',
                                     'company_id': 5, 'seq': 10})
        # رویداد دسترسی بی company_id است تا فیلتر شرکت مصرف‌کننده آن را نیندازد
        self.assertNotIn('company_id', out[2][1])
        self.assertEqual(out[2][1]['user_id'], 9)
        self.assertTrue(out[2][1]['access'])

    def test_2_one_message_per_company_per_transaction_with_highest_seq_after_commit(self):
        with self.captureOnCommitCallbacks(execute=True) as callbacks:
            live.note(5, 10)
            live.note(5, 12)
            live.note(5, 11)
            live.note(6, 3)
            self.assertEqual(sent(self.layer), [])  # پیش از commit هیچ
        self.assertTrue(callbacks)
        self.assertEqual(sent(self.layer), [
            ('company_5_notifications', {'type': 'send_notification', 'type_str': 'sync_changed', 'message': '',
                                         'company_id': 5, 'seq': 12}),
            ('company_6_notifications', {'type': 'send_notification', 'type_str': 'sync_changed', 'message': '',
                                         'company_id': 6, 'seq': 3}),
        ])

    def test_2b_notes_of_a_rolled_back_transaction_are_not_sent_later(self):
        from django.db import transaction
        try:
            with transaction.atomic():
                live.note(5, 99)
                raise RuntimeError('rollback')
        except RuntimeError:
            pass
        with self.captureOnCommitCallbacks(execute=True):
            live.note(6, 3)
        self.assertEqual([g for g, _ in sent(self.layer)], ['company_6_notifications'])

    def test_3_access_revoked_row_tells_the_user_channel_with_its_seq(self):
        company = Company.objects.create(code='LIVE9', name='live9', is_active=True)
        user = User.objects.create_user(username='live9_u', password='x')
        link = UserCompanyAccess.objects.create(user=user, company=company)
        live._local.buf = None
        self.layer.group_send.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            link.delete()
        row = SyncChange.objects.filter(owner_id=user.id, action=SyncChange.ACTION_ACCESS_REVOKED).latest('id')
        self.assertIn((f'user_{user.id}', {'type': 'send_notification', 'type_str': 'sync_changed', 'message': '',
                                           'access': True, 'user_id': user.id, 'seq': row.id}),
                      sent(self.layer))
        self.assertFalse(any(g == 'global_notifications' for g, _ in sent(self.layer)))

    def test_4_consumer_forwards_seq_and_access(self):
        src = inspect.getsource(NotificationConsumer.send_notification)
        self.assertIn("'seq'", src)
        self.assertIn("'access'", src)


class ConsumerAccessRefreshTests(TestCase):
    """The DB helpers run through database_sync_to_async (another thread); the tests drive them with a list."""

    def setUp(self):
        self.user = User.objects.create_user(username='live9_c', password='x')
        self.scope_ids = [101]
        self.active = True

    def consumer(self):
        c = NotificationConsumer()
        c.scope = {'user': self.user}
        c.channel_name = 'chan-1'
        c.channel_layer = MagicMock()
        c.channel_layer.group_add = AsyncMock()
        c.channel_layer.group_discard = AsyncMock()
        c.allowed_company_ids = [101]
        c.client_tab_id = None
        c.app_group_name = None
        c.send = AsyncMock()
        c.close = AsyncMock()
        c._last_active_check = 0

        async def allowed(_user):
            return list(self.scope_ids)

        async def active(_uid):
            return self.active
        c.get_user_allowed_companies = allowed
        c.user_is_active = active
        return c

    def test_5_refresh_joins_new_company_and_leaves_removed_one(self):
        c = self.consumer()
        self.scope_ids = [102]
        async_to_sync(c.refresh_company_groups)()
        self.assertEqual(c.allowed_company_ids, [102])
        c.channel_layer.group_discard.assert_awaited_once_with('company_101_notifications', 'chan-1')
        c.channel_layer.group_add.assert_awaited_once_with('company_102_notifications', 'chan-1')

    def test_6_after_revocation_events_of_the_old_company_are_dropped(self):
        c = self.consumer()
        self.scope_ids = []
        # the access event of this user refreshes the scope and itself (no company_id) still arrives
        async_to_sync(c.send_notification)({'type_str': 'sync_changed', 'access': True, 'user_id': self.user.id,
                                            'seq': 5, 'message': ''})
        self.assertEqual(c.allowed_company_ids, [])
        self.assertEqual(c.send.await_count, 1)
        # afterwards a document event of the old company does not reach this connection
        async_to_sync(c.send_notification)({'type_str': 'document_changed', 'company_id': 101,
                                            'doc_type': 'expense_invoice', 'doc_id': 1, 'message': ''})
        self.assertEqual(c.send.await_count, 1)

    def test_7_another_users_event_does_not_refresh(self):
        c = self.consumer()
        c._last_active_check = time.monotonic()  # the 60 s session check (test 9) is not due
        with patch.object(NotificationConsumer, 'refresh_company_groups', new=AsyncMock()) as refresh:
            async_to_sync(c.send_notification)({'type_str': 'permissions_updated', 'user_id': self.user.id + 1,
                                                'message': ''})
            async_to_sync(c.send_notification)({'type_str': 'sync_changed', 'company_id': 101, 'seq': 3,
                                                'message': ''})
            refresh.assert_not_awaited()
            async_to_sync(c.send_notification)({'type_str': 'permissions_updated', 'user_id': self.user.id,
                                                'message': ''})
            refresh.assert_awaited_once()

    def test_8_ping_closes_for_a_deactivated_user_and_refreshes_scope_otherwise(self):
        c = self.consumer()
        self.scope_ids = [101, 103]
        async_to_sync(c.receive)('{"type": "ping", "timestamp": 1}')
        self.assertEqual(c.allowed_company_ids, [101, 103])
        c.send.assert_awaited()
        self.active = False
        c2 = self.consumer()
        async_to_sync(c2.receive)('{"type": "ping", "timestamp": 1}')
        c2.close.assert_awaited_with(code=4003)
        c2.send.assert_not_awaited()
        # checked at most once per 60 seconds: the next ping is answered without a query
        c3 = self.consumer()
        c3._last_active_check = time.monotonic()
        async_to_sync(c3.receive)('{"type": "ping", "timestamp": 1}')
        c3.close.assert_not_awaited()
        c3.send.assert_awaited()

    def test_9_events_close_a_deactivated_user_that_never_pings(self):
        # step 13: the throttled active/scope check also runs when an event arrives
        self.active = False
        c = self.consumer()
        async_to_sync(c.send_notification)({'type_str': 'document_changed', 'company_id': 101,
                                            'doc_type': 'expense_invoice', 'doc_id': 1, 'message': ''})
        c.close.assert_awaited_with(code=4003)
        c.send.assert_not_awaited()
        # an active user whose company link was downgraded without a signal loses it on the next due event
        self.active = True
        self.scope_ids = []
        c2 = self.consumer()
        async_to_sync(c2.send_notification)({'type_str': 'document_changed', 'company_id': 101,
                                             'doc_type': 'expense_invoice', 'doc_id': 1, 'message': ''})
        self.assertEqual(c2.allowed_company_ids, [])
        c2.send.assert_not_awaited()
