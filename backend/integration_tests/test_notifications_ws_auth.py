"""
The notifications socket through the real ASGI stack: the app signs in with JWT (no Django session cookie),
so the user is known only after the first-message `authenticate`. Before this, every connection was anonymous
and never joined a company, user or superuser channel, so no scoped live event reached any page.
"""
import asyncio
import time
from datetime import timedelta
from unittest import mock

from channels.db import database_sync_to_async
from channels.layers import get_channel_layer
from channels.testing import WebsocketCommunicator
from django.contrib.auth import get_user_model
from django.db import close_old_connections
from django.test import TransactionTestCase
from rest_framework_simplejwt.tokens import AccessToken

from companies.models import Company
from config.asgi import application

User = get_user_model()


class NotificationSocketAuthTests(TransactionTestCase):

    def setUp(self):
        super().setUp()
        close_old_connections()
        self.company = Company.objects.create(code='WSN-CO-1', name='WS company 1')
        self.admin = User.objects.create_superuser(username='wsn_admin', email='wsn@test.local', password='Passw0rd!x')
        self.plain = User.objects.create_user(username='wsn_plain', password='Passw0rd!x')

    async def _open(self, user=None, token=None):
        comm = WebsocketCommunicator(application, '/ws/notifications/?app=finance&tab_id=tab_test')
        connected, _ = await comm.connect()
        self.assertTrue(connected)
        if user is not None or token is not None:
            await comm.send_json_to({'type': 'authenticate', 'token': token or str(AccessToken.for_user(user))})
        return comm

    def _company_event(self, **extra):
        return {'type': 'send_notification', 'type_str': 'personnel_updated', 'message': '',
                'company_id': self.company.pk, 'personnel_id': 7, **extra}

    async def test_1_token_user_joins_company_channel_and_gets_the_event(self):
        comm = await self._open(self.admin)
        ack = await comm.receive_json_from(timeout=5)
        self.assertEqual(ack, {'type': 'authenticated', 'user_id': self.admin.pk})
        await get_channel_layer().group_send(
            f'company_{self.company.pk}_notifications',
            self._company_event(rejection_reason='r', is_active=False, job_title='j', secret_internal='x'))
        msg = await comm.receive_json_from(timeout=5)
        # pages read any of the three names
        self.assertEqual((msg['type'], msg['event'], msg['type_str']), ('personnel_updated',) * 3)
        self.assertEqual(msg['personnel_id'], 7)
        # row details never go to the whole company channel (members of other sections are on it too)
        for key in ('rejection_reason', 'is_active', 'job_title', 'secret_internal'):
            self.assertNotIn(key, msg)
        await comm.disconnect()

    async def test_2_anonymous_connection_gets_no_company_or_user_event(self):
        comm = await self._open()
        layer = get_channel_layer()
        await layer.group_send(f'company_{self.company.pk}_notifications', self._company_event())
        # even a company event sent on the global channel is dropped for an unknown user
        await layer.group_send('global_notifications', self._company_event())
        # a company-less event that carries data (a task of a warehouse without a company) is dropped too
        await layer.group_send('global_notifications',
                               {'type': 'send_notification', 'type_str': 'count_task_update', 'message': '', 'task_id': 1})
        self.assertTrue(await comm.receive_nothing(timeout=0.3))
        # only the allow-listed global event types reach an unknown connection
        await layer.group_send('global_notifications',
                               {'type': 'send_notification', 'type_str': 'system_broadcast', 'message': 'm'})
        self.assertEqual((await comm.receive_json_from(timeout=5))['type'], 'system_broadcast')
        await comm.disconnect()

    async def test_3_user_without_company_access_gets_own_channel_only(self):
        comm = await self._open(self.plain)
        self.assertEqual((await comm.receive_json_from(timeout=5))['type'], 'authenticated')
        layer = get_channel_layer()
        await layer.group_send(f'company_{self.company.pk}_notifications', self._company_event())
        await layer.group_send('global_notifications', self._company_event())
        self.assertTrue(await comm.receive_nothing(timeout=0.3))
        await layer.group_send(f'user_{self.plain.pk}',
                               {'type': 'send_notification', 'type_str': 'workflow_task', 'message': '', 'task_id': 3})
        self.assertEqual((await comm.receive_json_from(timeout=5))['task_id'], 3)
        await comm.disconnect()

    async def test_4_bad_token_is_refused_and_closed(self):
        comm = await self._open(token='not-a-token')
        err = await comm.receive_json_from(timeout=5)
        self.assertEqual((err['type'], err['code']), ('error', 4003))
        out = await comm.receive_output(timeout=5)
        self.assertEqual((out['type'], out.get('code')), ('websocket.close', 4003))

    async def test_5_second_authenticate_cannot_switch_identity(self):
        comm = await self._open(self.plain)
        await comm.receive_json_from(timeout=5)
        await comm.send_json_to({'type': 'authenticate', 'token': str(AccessToken.for_user(self.admin))})
        self.assertEqual((await comm.receive_json_from(timeout=5))['code'], 4009)
        await get_channel_layer().group_send(f'company_{self.company.pk}_notifications', self._company_event())
        self.assertTrue(await comm.receive_nothing(timeout=0.3))
        await comm.disconnect()

    async def test_6_expired_token_closes_the_connection_on_ping(self):
        # the consumer instance is not reachable from here, so the test waits past a 1-second lifetime
        short = AccessToken.for_user(self.admin)
        short.set_exp(from_time=short.current_time, lifetime=timedelta(seconds=1))
        comm = await self._open(token=str(short))
        await comm.receive_json_from(timeout=5)
        await asyncio.sleep(max(0.0, short['exp'] - time.time()) + 0.2)
        await comm.send_json_to({'type': 'ping'})
        out = await comm.receive_output(timeout=5)
        self.assertEqual((out['type'], out.get('code')), ('websocket.close', 4003))

    async def test_7_demoted_superuser_is_disconnected_on_the_next_check(self):
        comm = await self._open(self.admin)
        await comm.receive_json_from(timeout=5)
        await database_sync_to_async(User.objects.filter(pk=self.admin.pk).update)(is_superuser=False)
        with mock.patch('notifications.consumers.WS_ACTIVE_CHECK_INTERVAL_SECONDS', 0):
            await get_channel_layer().group_send(f'company_{self.company.pk}_notifications', self._company_event())
            out = await comm.receive_output(timeout=5)
        self.assertEqual((out['type'], out.get('code')), ('websocket.close', 4003))
