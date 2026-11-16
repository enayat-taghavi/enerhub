# -*- coding: utf-8 -*-
"""دستگاه‌های فعال خودِ کاربر، بستن نشست دستگاه دیگر و اعلان ورود از دستگاه تازه."""
from django.test import TestCase
from rest_framework.test import APIClient, APITestCase

from accounts.login_alerts import device_signature, notify_if_new_device
from accounts.models import AuditLog, CustomUser, UserDeviceSession, UserLoginLog
from notifications.models import Notification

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


class NewDeviceLoginAlertTests(TestCase):
    def setUp(self):
        self.user = CustomUser.objects.create_user(username='alert_user', password='Str0ng!Pass#1')

    def _logged_in_before(self, user_agent, device_model):
        UserLoginLog.objects.create(user=self.user, username_attempted=self.user.username, status='SUCCESS',
                                    user_agent=user_agent, device_model=device_model)

    def _notify(self, user_agent, device_model):
        with self.captureOnCommitCallbacks(execute=True):
            return notify_if_new_device(self.user, user_agent=user_agent, device_model=device_model,
                                        ip_address='10.0.0.9')

    def test_first_login_ever_sends_nothing(self):
        self.assertFalse(self._notify(CHROME_WIN, 'Windows PC'))
        self.assertEqual(Notification.objects.count(), 0)

    def test_known_device_sends_nothing_even_after_browser_update(self):
        self._logged_in_before(CHROME_WIN, 'Windows PC')
        self.assertEqual(device_signature(CHROME_WIN, 'Windows PC'), device_signature(CHROME_WIN_NEXT, 'Windows PC'))
        self.assertFalse(self._notify(CHROME_WIN_NEXT, 'Windows PC'))
        self.assertEqual(Notification.objects.count(), 0)

    def test_new_device_notifies_the_user_with_link_to_my_devices(self):
        self._logged_in_before(CHROME_WIN, 'Windows PC')
        self.assertTrue(self._notify(CHROME_ANDROID, 'Galaxy A54'))
        note = Notification.objects.get()
        self.assertEqual(note.recipient_id, self.user.id)
        self.assertEqual(note.notification_type, 'new_device_login')
        self.assertEqual(note.url, '/app/my-devices')
        self.assertIn('Galaxy A54', note.message)

    def test_failed_logins_do_not_make_a_device_known(self):
        self._logged_in_before(CHROME_WIN, 'Windows PC')
        UserLoginLog.objects.create(user=self.user, username_attempted=self.user.username,
                                    status='FAILED_CREDENTIALS', user_agent=CHROME_ANDROID, device_model='Galaxy A54')
        self.assertTrue(self._notify(CHROME_ANDROID, 'Galaxy A54'))


class LoginEndpointAlertTests(APITestCase):
    def test_login_from_a_second_device_creates_the_notification(self):
        user = CustomUser.objects.create_user(username='alert_login', password='Str0ng!Pass#1')
        body = {'username': 'alert_login', 'password': 'Str0ng!Pass#1'}
        with self.captureOnCommitCallbacks(execute=True):
            first = self.client.post('/api/auth/login/', {**body, 'device_model': 'Windows PC'}, format='json',
                                     HTTP_USER_AGENT=CHROME_WIN)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(Notification.objects.filter(recipient=user).count(), 0)
        with self.captureOnCommitCallbacks(execute=True):
            second = self.client.post('/api/auth/login/', {**body, 'device_model': 'Galaxy A54'}, format='json',
                                      HTTP_USER_AGENT=CHROME_ANDROID)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(Notification.objects.filter(recipient=user, notification_type='new_device_login').count(), 1)
