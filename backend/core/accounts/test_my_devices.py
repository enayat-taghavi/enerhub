# -*- coding: utf-8 -*-
"""دستگاه‌های فعال خودِ کاربر، بستن نشست دستگاه دیگر و اعلان ورود از دستگاه تازه."""
from django.test import TestCase
from rest_framework.test import APIClient, APITestCase

from datetime import timedelta

from django.test import RequestFactory, override_settings
from django.utils import timezone

from accounts.login_alerts import device_key, device_signature, login_metadata, notify_login
from accounts.middleware import get_client_ip
from accounts.models import AuditLog, CustomUser, UserDeviceSession, UserLoginLog
from notifications.models import Notification

DEV_OLD = '11111111-1111-4111-8111-111111111111'
DEV_NEW = '22222222-2222-4222-8222-222222222222'
DEV_LATER = '33333333-3333-4333-8333-333333333333'

CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/157.0.0.0 Safari/537.36'
CHROME_WIN_NEXT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36'
CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/157.0.0.0 Mobile Safari/537.36'


def make_session(user, tab_id, device='Windows PC', os_name='Windows', browser='Chrome', revoked=False):
    return UserDeviceSession.objects.create(
        user=user, session_key=f'{user.id}_{tab_id}', tab_id=tab_id, device_model=device,
        os_name=os_name, browser_name=browser, ip_address='10.0.0.1', is_revoked=revoked,
    )


class MyDevicesApiTests(APITestCase):
    def setUp(self):
        self.user = CustomUser.objects.create_user(username='dev_owner', password='Str0ng!Pass#1')
        self.other = CustomUser.objects.create_user(username='dev_other', password='Str0ng!Pass#1')
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.here_1 = make_session(self.user, 'tab_here_1')
        self.here_2 = make_session(self.user, 'tab_here_2')
        self.phone = make_session(self.user, 'tab_phone', device='Galaxy A54', os_name='Android')
        self.foreign = make_session(self.other, 'tab_foreign', device='iPhone', os_name='iOS', browser='Safari')

    def test_list_groups_own_tabs_per_device_and_hides_other_users(self):
        res = self.client.get('/api/auth/telemetry/my-devices/', HTTP_X_CLIENT_TAB_ID='tab_here_1')
        self.assertEqual(res.status_code, 200)
        devices = res.data['devices']
        self.assertEqual(res.data['count'], 2)
        self.assertEqual([d['device_model'] for d in devices], ['Windows PC', 'Galaxy A54'])
        self.assertTrue(devices[0]['is_current'])
        self.assertEqual(devices[0]['tab_count'], 2)
        self.assertFalse(devices[1]['is_current'])
        self.assertNotIn('iPhone', [d['device_model'] for d in devices])

    def test_revoked_sessions_are_not_listed(self):
        make_session(self.user, 'tab_old', device='Old Tablet', revoked=True)
        res = self.client.get('/api/auth/telemetry/my-devices/', HTTP_X_CLIENT_TAB_ID='tab_here_1')
        self.assertNotIn('Old Tablet', [d['device_model'] for d in res.data['devices']])

    def test_end_other_device_revokes_all_its_tabs_and_writes_audit(self):
        make_session(self.user, 'tab_phone_2', device='Galaxy A54', os_name='Android')
        res = self.client.post(f'/api/auth/telemetry/my-devices/{self.phone.id}/end/', {}, format='json',
                               HTTP_X_CLIENT_TAB_ID='tab_here_1')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['ended_sessions'], 2)
        revoked = set(UserDeviceSession.objects.filter(is_revoked=True).values_list('tab_id', flat=True))
        self.assertEqual(revoked, {'tab_phone', 'tab_phone_2'})
        self.assertTrue(AuditLog.objects.filter(details__event='SELF_SESSION_END', user=self.user).exists())

    def test_cannot_end_current_device(self):
        res = self.client.post(f'/api/auth/telemetry/my-devices/{self.here_2.id}/end/', {}, format='json',
                               HTTP_X_CLIENT_TAB_ID='tab_here_1')
        self.assertEqual(res.status_code, 400)
        self.assertFalse(UserDeviceSession.objects.filter(is_revoked=True).exists())

    def test_cannot_end_another_users_session(self):
        res = self.client.post(f'/api/auth/telemetry/my-devices/{self.foreign.id}/end/', {}, format='json',
                               HTTP_X_CLIENT_TAB_ID='tab_here_1')
        self.assertEqual(res.status_code, 404)
        self.foreign.refresh_from_db()
        self.assertFalse(self.foreign.is_revoked)

    def test_ended_device_gets_revoked_on_next_heartbeat(self):
        self.client.post(f'/api/auth/telemetry/my-devices/{self.phone.id}/end/', {}, format='json',
                         HTTP_X_CLIENT_TAB_ID='tab_here_1')
        res = self.client.post('/api/auth/telemetry/heartbeat/', {'tab_id': 'tab_phone'}, format='json')
        self.assertEqual(res.status_code, 403)
        self.assertEqual(res.data['error'], 'SESSION_REVOKED')

    def test_anonymous_is_rejected(self):
        self.assertEqual(APIClient().get('/api/auth/telemetry/my-devices/').status_code, 401)


def success_log(user, user_agent, device_model, device_id=None, ago_minutes=0):
    log = UserLoginLog.objects.create(
        user=user, username_attempted=user.username, status='SUCCESS', user_agent=user_agent,
        device_model=device_model, metadata=login_metadata(device_id) or {},
    )
    if ago_minutes:
        UserLoginLog.objects.filter(pk=log.pk).update(created_at=timezone.now() - timedelta(minutes=ago_minutes))
        log.refresh_from_db()
    return log


class LoginAlertTests(TestCase):
    def setUp(self):
        self.user = CustomUser.objects.create_user(username='alert_user', password='Str0ng!Pass#1')

    def _login(self, user_agent, device_model, device_id=None):
        log = success_log(self.user, user_agent, device_model, device_id)
        with self.captureOnCommitCallbacks(execute=True):
            return notify_login(self.user, login_log=log, user_agent=user_agent, device_model=device_model,
                                ip_address='10.0.0.9', device_id=device_id or '')

    def test_first_login_ever_sends_a_calm_first_login_notice(self):
        self.assertEqual(self._login(CHROME_WIN, 'Windows PC', DEV_OLD), 'first_login')
        note = Notification.objects.get()
        self.assertEqual(note.notification_type, 'first_login')
        self.assertEqual(note.target_model, 'UserLoginLog')

    def test_same_device_id_is_known(self):
        success_log(self.user, CHROME_WIN, 'Windows PC', DEV_OLD, ago_minutes=60)
        self.assertEqual(self._login(CHROME_WIN_NEXT, 'Windows PC', DEV_OLD), '')
        self.assertEqual(Notification.objects.count(), 0)

    def test_same_browser_type_on_another_device_now_alerts(self):
        success_log(self.user, CHROME_WIN, 'Windows PC', DEV_OLD, ago_minutes=60)
        self.assertEqual(self._login(CHROME_WIN, 'Windows PC', DEV_NEW), 'new_device_login')
        note = Notification.objects.get()
        self.assertEqual(note.url, '/app/my-devices')
        self.assertIn('Windows PC', note.message)

    def test_transition_old_login_without_id_is_known_once(self):
        success_log(self.user, CHROME_WIN, 'Windows PC', ago_minutes=60)
        self.assertEqual(self._login(CHROME_WIN, 'Windows PC', DEV_OLD), '')
        # the signature now has an id, so a second device with the same signature is new
        self.assertEqual(self._login(CHROME_WIN, 'Windows PC', DEV_NEW), 'new_device_login')

    def test_old_client_without_id_matches_only_logins_from_before_the_id(self):
        success_log(self.user, CHROME_WIN, 'Windows PC', ago_minutes=90)
        success_log(self.user, CHROME_ANDROID, 'Galaxy A54', DEV_OLD, ago_minutes=60)
        self.assertEqual(self._login(CHROME_WIN_NEXT, 'Windows PC'), '')
        # a stock UA without an id does not ride on a device that already has an id
        self.assertEqual(self._login(CHROME_ANDROID, 'Galaxy A54'), 'new_device_login')

    def test_signature_fallback_ends_after_the_transition_date(self):
        success_log(self.user, CHROME_WIN, 'Windows PC', ago_minutes=60)
        with override_settings(LOGIN_ALERT_LEGACY_UNTIL=timezone.localdate() - timedelta(days=1)):
            self.assertEqual(self._login(CHROME_WIN, 'Windows PC'), 'new_device_login')
            self.assertEqual(self._login(CHROME_WIN, 'Windows PC', DEV_NEW), 'new_device_login')

    def test_only_a_keyed_hash_of_the_id_is_stored(self):
        log = success_log(self.user, CHROME_WIN, 'Windows PC', DEV_OLD)
        self.assertEqual(log.metadata, {'device_key': device_key(DEV_OLD)})
        self.assertNotIn(DEV_OLD, str(log.metadata))

    def test_flood_of_new_devices_is_capped_per_day(self):
        success_log(self.user, CHROME_WIN, 'Windows PC', DEV_OLD, ago_minutes=60)
        kinds = [self._login(CHROME_WIN, 'PC', f'flood-device-{i:04d}-xxxxxxxx') for i in range(22)]
        self.assertEqual(kinds.count('new_device_login'), 20)
        self.assertEqual(Notification.objects.filter(notification_type='new_device_login').count(), 20)

    def test_failed_logins_do_not_make_a_device_known(self):
        success_log(self.user, CHROME_WIN, 'Windows PC', DEV_OLD, ago_minutes=60)
        UserLoginLog.objects.create(user=self.user, username_attempted=self.user.username,
                                    status='FAILED_CREDENTIALS', metadata=login_metadata(DEV_NEW))
        self.assertEqual(self._login(CHROME_ANDROID, 'Galaxy A54', DEV_NEW), 'new_device_login')


class LoginAlertVisibilityTests(APITestCase):
    def setUp(self):
        self.user = CustomUser.objects.create_user(username='alert_vis', password='Str0ng!Pass#1')
        success_log(self.user, CHROME_WIN, 'Windows PC', DEV_OLD, ago_minutes=60)
        log = success_log(self.user, CHROME_ANDROID, 'Galaxy A54', DEV_NEW, ago_minutes=5)
        self.alert = Notification.objects.create(
            recipient=self.user, title='t', message='m', notification_type='new_device_login',
            target_model='UserLoginLog', target_id=str(log.pk))
        success_log(self.user, CHROME_WIN, 'Laptop', DEV_LATER)
        self.normal = Notification.objects.create(recipient=self.user, title='n', message='n',
                                                  notification_type='info')
        self.client.force_authenticate(self.user)

    def _ids(self, device_id=None):
        headers = {'HTTP_X_DEVICE_ID': device_id} if device_id else {}
        res = self.client.get('/api/notifications/', **headers)
        self.assertEqual(res.status_code, 200)
        rows = res.data['results'] if isinstance(res.data, dict) else res.data
        return {r['id'] for r in rows}

    def test_hidden_on_the_new_device_and_on_later_devices(self):
        self.assertNotIn(self.alert.id, self._ids(DEV_NEW))
        self.assertNotIn(self.alert.id, self._ids(DEV_LATER))
        self.assertIn(self.normal.id, self._ids(DEV_NEW))
        count = self.client.get('/api/notifications/unread-count/', HTTP_X_DEVICE_ID=DEV_NEW).data['unread_count']
        self.assertEqual(count, 1)

    def test_previous_device_sees_and_can_clear_it(self):
        self.assertIn(self.alert.id, self._ids(DEV_OLD))
        res = self.client.post(f'/api/notifications/{self.alert.id}/mark-read/', HTTP_X_DEVICE_ID=DEV_OLD)
        self.assertEqual(res.status_code, 200)
        self.alert.refresh_from_db()
        self.assertTrue(self.alert.is_read)

    def test_new_device_cannot_clear_it(self):
        res = self.client.post(f'/api/notifications/{self.alert.id}/mark-read/', HTTP_X_DEVICE_ID=DEV_NEW)
        self.assertEqual(res.status_code, 404)
        self.client.post('/api/notifications/mark-all-read/', HTTP_X_DEVICE_ID=DEV_NEW)
        self.assertEqual(self.client.delete(f'/api/notifications/{self.alert.id}/', HTTP_X_DEVICE_ID=DEV_NEW)
                         .status_code, 404)
        self.alert.refresh_from_db()
        self.assertFalse(self.alert.is_read)
        self.normal.refresh_from_db()
        self.assertTrue(self.normal.is_read)

    def test_device_logged_in_before_the_id_existed_sees_it_read_only(self):
        pre_release = '55555555-5555-4555-8555-555555555555'
        self.assertIn(self.alert.id, self._ids(pre_release))
        self.assertEqual(self.client.post(f'/api/notifications/{self.alert.id}/mark-read/',
                                          HTTP_X_DEVICE_ID=pre_release).status_code, 403)

    def test_nobody_can_delete_a_login_alert(self):
        res = self.client.delete(f'/api/notifications/{self.alert.id}/', HTTP_X_DEVICE_ID=DEV_OLD)
        self.assertEqual(res.status_code, 403)
        self.assertTrue(Notification.objects.filter(pk=self.alert.pk).exists())

    def test_first_login_alert_cannot_be_cleared_with_a_made_up_device_id(self):
        first = UserLoginLog.objects.filter(metadata__device_key=device_key(DEV_OLD)).get()
        note = Notification.objects.create(recipient=self.user, title='f', message='f',
                                           notification_type='first_login', target_model='UserLoginLog',
                                           target_id=str(first.pk))
        fake = '44444444-4444-4444-8444-444444444444'
        self.assertIn(note.id, self._ids(fake))
        self.assertEqual(self.client.post(f'/api/notifications/{note.id}/mark-read/',
                                          HTTP_X_DEVICE_ID=fake).status_code, 403)
        self.assertNotIn(note.id, self._ids(DEV_OLD))
        self.assertEqual(self.client.post(f'/api/notifications/{note.id}/mark-read/',
                                          HTTP_X_DEVICE_ID=DEV_LATER).status_code, 200)

    def test_client_without_device_id_sees_but_cannot_clear(self):
        self.assertIn(self.alert.id, self._ids())
        self.assertEqual(self.client.post(f'/api/notifications/{self.alert.id}/mark-read/').status_code, 403)
        self.assertEqual(self.client.patch(f'/api/notifications/{self.alert.id}/', {'is_read': True},
                                           format='json').status_code, 403)
        self.client.post('/api/notifications/mark-all-read/')
        self.alert.refresh_from_db()
        self.assertFalse(self.alert.is_read)


class LoginEndpointAlertTests(APITestCase):
    def setUp(self):
        self.user = CustomUser.objects.create_user(username='alert_login', password='Str0ng!Pass#1')
        self.body = {'username': 'alert_login', 'password': 'Str0ng!Pass#1'}

    def _post(self, **extra):
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post('/api/auth/login/', {**self.body, **extra}, format='json',
                                    HTTP_USER_AGENT=CHROME_WIN)

    def test_login_stores_device_id_and_alerts_only_for_a_new_one(self):
        self.assertEqual(self._post(device_model='Windows PC', device_id=DEV_OLD).status_code, 200)
        self.assertEqual(UserLoginLog.objects.get(status='SUCCESS').metadata, {'device_key': device_key(DEV_OLD)})
        self.assertEqual(Notification.objects.filter(notification_type='first_login').count(), 1)
        self.assertEqual(self._post(device_model='Windows PC', device_id=DEV_OLD).status_code, 200)
        self.assertEqual(Notification.objects.filter(notification_type='new_device_login').count(), 0)
        self.assertEqual(self._post(device_model='Windows PC', device_id=DEV_NEW).status_code, 200)
        self.assertEqual(Notification.objects.filter(notification_type='new_device_login').count(), 1)

    def test_ended_device_alerts_again_on_its_next_login(self):
        self._post(device_model='Windows PC', device_id=DEV_OLD)
        self._post(device_model='Galaxy A54', device_id=DEV_NEW)
        self.assertEqual(Notification.objects.filter(notification_type='new_device_login').count(), 1)
        phone, pc = APIClient(), APIClient()
        phone.force_authenticate(self.user)
        pc.force_authenticate(self.user)
        phone.post('/api/auth/telemetry/heartbeat/', {'tab_id': 'tab_phone', 'device_model': 'Galaxy A54',
                                                      'os_name': 'Android'}, format='json', HTTP_X_DEVICE_ID=DEV_NEW)
        pc.post('/api/auth/telemetry/heartbeat/', {'tab_id': 'tab_pc', 'device_model': 'Windows PC'},
                format='json', HTTP_X_DEVICE_ID=DEV_OLD)
        session = UserDeviceSession.objects.get(tab_id='tab_phone')
        self.assertEqual(session.device_key, device_key(DEV_NEW))
        res = pc.post(f'/api/auth/telemetry/my-devices/{session.id}/end/', {}, format='json',
                      HTTP_X_CLIENT_TAB_ID='tab_pc', HTTP_X_DEVICE_ID=DEV_OLD)
        self.assertEqual(res.status_code, 200)
        # until it logs in again the ended phone cannot clear any login alert
        alert = Notification.objects.get(notification_type='first_login')
        self.assertEqual(phone.post(f'/api/notifications/{alert.id}/mark-read/',
                                    HTTP_X_DEVICE_ID=DEV_NEW).status_code, 403)
        self._post(device_model='Galaxy A54', device_id=DEV_NEW)
        self.assertEqual(Notification.objects.filter(notification_type='new_device_login').count(), 2)
        self._post(device_model='Galaxy A54', device_id=DEV_NEW)
        self.assertEqual(Notification.objects.filter(notification_type='new_device_login').count(), 2)
        # the other device stays known
        self._post(device_model='Windows PC', device_id=DEV_OLD)
        self.assertEqual(Notification.objects.filter(notification_type='new_device_login').count(), 2)

    def test_invalid_device_id_is_ignored_not_rejected(self):
        self.assertEqual(self._post(device_id='x' * 500).status_code, 200)
        self.assertEqual(UserLoginLog.objects.get(status='SUCCESS').metadata, {})

    @override_settings(AXES_FAILURE_LIMIT=3)
    def test_lockout_sends_one_notice(self):
        from django.core.cache import cache
        cache.delete(f'login_locked_notice:{self.user.pk}')
        for _ in range(5):
            with self.captureOnCommitCallbacks(execute=True):
                self.client.post('/api/auth/login/', {'username': 'alert_login', 'password': 'wrong'},
                                 format='json')
        self.assertEqual(Notification.objects.filter(recipient=self.user,
                                                     notification_type='login_locked').count(), 1)

    def test_few_wrong_passwords_send_nothing(self):
        with self.captureOnCommitCallbacks(execute=True):
            self.client.post('/api/auth/login/', {'username': 'alert_login', 'password': 'wrong'}, format='json')
        self.assertFalse(Notification.objects.filter(notification_type='login_locked').exists())


class ClientIpTests(TestCase):
    def _ip(self, remote, forwarded=None):
        extra = {'REMOTE_ADDR': remote}
        if forwarded is not None:
            extra['HTTP_X_FORWARDED_FOR'] = forwarded
        return get_client_ip(RequestFactory().get('/', **extra))

    def test_forged_left_entry_is_ignored_behind_local_proxy(self):
        self.assertEqual(self._ip('127.0.0.1', '6.6.6.6, 5.5.5.5'), '5.5.5.5')

    def test_header_is_ignored_from_a_direct_client(self):
        self.assertEqual(self._ip('8.8.8.8', '6.6.6.6'), '8.8.8.8')

    def test_garbage_and_loopback_entries_are_skipped(self):
        self.assertEqual(self._ip('::1', '5.5.5.5, junk, 127.0.0.1'), '5.5.5.5')
        self.assertEqual(self._ip('127.0.0.1'), '127.0.0.1')


