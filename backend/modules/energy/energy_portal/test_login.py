"""
آزمون‌های ورود مشترک (ه۱ و ه۲): درخواست و تأیید کد، سقف‌ها، نشست، جدایی توکن مشترک و کارمند.
همه با فرستنده‌ی آزمایشی (کد ثابت)؛ هیچ پیامکی نمی‌رود.
"""
import hashlib
import os
from datetime import timedelta
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import AuditLog

from .models import LoginCode, SubscriberAccount, SubscriberSession
from .pow import solve

MOBILE = '09171234567'
CODE = '123456'
REQUEST = '/api/portal/auth/request-code/'
CHALLENGE = '/api/portal/auth/challenge/'
VERIFY = '/api/portal/auth/verify-code/'


def solved(client):
    """معمای تازه را از سرور می‌گیرد و حل می‌کند (همان کاری که مرورگر می‌کند)."""
    res = client.post(CHALLENGE, {}, format='json')
    assert res.status_code == 200, res.status_code
    return solve(res.data)


@override_settings(PORTAL_SMS_BACKEND='test', PORTAL_SMS_TEST_CODE=CODE, KARVAR_BACKEND='simulator',
                   PORTAL_POW_MAX=200)
class PortalLoginTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient(REMOTE_ADDR='10.0.0.1')

    def ask(self, mobile=MOBILE, client=None):
        client = client or self.client
        return client.post(REQUEST, {'mobile': mobile, 'pow': solved(client)}, format='json')

    def verify(self, code=CODE, mobile=MOBILE):
        return self.client.post(VERIFY, {'mobile': mobile, 'code': code}, format='json')

    def login(self, mobile=MOBILE):
        self.assertEqual(self.ask(mobile).status_code, 200)
        res = self.verify(mobile=mobile)
        self.assertEqual(res.status_code, 200, res.data)
        return res.data['token']

    def age_codes(self, seconds=600):
        LoginCode.objects.update(created_at=timezone.now() - timedelta(seconds=seconds))

    # ---------------------------------------------------------------- درخواست کد

    def test_request_code_stores_only_hash(self):
        res = self.ask('۰۹۱۷ ۱۲۳ ۴۵۶۷')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data, {'expires_in': 120, 'resend_in': 120})
        self.assertEqual(res['Cache-Control'], 'no-store')
        row = LoginCode.objects.get()
        self.assertEqual((row.mobile, row.ip, row.attempts), (MOBILE, '10.0.0.1', 0))
        self.assertNotIn(CODE, row.code_hash)
        self.assertEqual(len(row.code_hash), 64)
        self.assertFalse(SubscriberAccount.objects.exists())     # حساب فقط در ورود موفق ساخته می‌شود

    def test_same_answer_for_new_and_existing_account(self):
        SubscriberAccount.objects.create(mobile='09170000001')
        first = self.ask('09170000001')
        second = self.ask('09170000002')
        self.assertEqual((first.status_code, first.data), (second.status_code, second.data))

    def test_invalid_mobile(self):
        for value in ('', '0917123', '02171234567', 'abc', None, '9' * 30):
            cache.clear()       # سقف ۵ در دقیقه‌ی هر IP جدا آزموده می‌شود
            res = self.client.post(REQUEST, {'mobile': value}, format='json')
            self.assertEqual((res.status_code, res.data['code']), (400, 'INVALID_MOBILE'), value)
        self.assertFalse(LoginCode.objects.exists())

    def test_resend_wait(self):
        self.ask()
        res = self.ask()
        self.assertEqual((res.status_code, res.data['code']), (429, 'WAIT'))
        self.assertTrue(1 <= int(res['Retry-After']) <= 121)
        self.age_codes(121)
        self.assertEqual(self.ask().status_code, 200)

    @override_settings(PORTAL_OTP_DAILY_PER_MOBILE=3)
    def test_daily_cap_per_mobile(self):
        for _ in range(3):
            self.assertEqual(self.ask().status_code, 200)
            self.age_codes()
        res = self.ask()
        self.assertEqual((res.status_code, res.data['code']), (429, 'MOBILE_DAILY_LIMIT'))
        LoginCode.objects.update(created_at=timezone.now() - timedelta(hours=25))
        self.assertEqual(self.ask().status_code, 200)

    @override_settings(PORTAL_OTP_DAILY_PER_IP=2)
    def test_daily_cap_per_ip(self):
        self.assertEqual(self.ask('09170000001').status_code, 200)
        self.assertEqual(self.ask('09170000002').status_code, 200)
        res = self.ask('09170000003')
        self.assertEqual((res.status_code, res.data['code']), (429, 'IP_DAILY_LIMIT'))
        other = APIClient(REMOTE_ADDR='10.0.0.2')
        self.assertEqual(self.ask('09170000003', client=other).status_code, 200)

    @override_settings(PORTAL_OTP_DAILY_TOTAL=1)
    def test_daily_total_cap(self):
        self.assertEqual(self.ask('09170000001').status_code, 200)
        res = self.ask('09170000002', client=APIClient(REMOTE_ADDR='10.0.0.2'))
        self.assertEqual((res.status_code, res.data['code']), (503, 'SMS_UNAVAILABLE'))

    @override_settings(KARVAR_BACKEND='real')
    def test_test_sender_refused_on_production(self):
        res = self.ask()
        self.assertEqual((res.status_code, res.data['code']), (503, 'SMS_UNAVAILABLE'))
        self.assertFalse(LoginCode.objects.exists())

    def test_test_sender_refused_with_production_env(self):
        with mock.patch.dict(os.environ, {'DJANGO_ENV': 'production'}):
            res = self.ask()
        self.assertEqual((res.status_code, res.data['code']), (503, 'SMS_UNAVAILABLE'))
        self.assertFalse(LoginCode.objects.exists())

    @override_settings(PORTAL_SMS_BACKEND='')
    def test_login_closed_without_explicit_sender(self):
        # پیش‌فرض بسته است: بی‌تنظیم صریح، کد ثابت آزمایشی هرگز پذیرفته نمی‌شود
        self.assertEqual(self.ask().status_code, 503)
        self.assertFalse(LoginCode.objects.exists())

    @override_settings(PORTAL_OTP_DAILY_PER_IP=1)
    def test_ipv6_grouped_by_64_block(self):
        a = APIClient(REMOTE_ADDR='2001:db8:1:2::10')
        b = APIClient(REMOTE_ADDR='2001:db8:1:2:ffff::99')
        c = APIClient(REMOTE_ADDR='2001:db8:1:3::10')
        self.assertEqual(self.ask('09170000001', client=a).status_code, 200)
        self.assertEqual(LoginCode.objects.get().ip, '2001:db8:1:2::')
        res = self.ask('09170000002', client=b)
        self.assertEqual((res.status_code, res.data['code']), (429, 'IP_DAILY_LIMIT'))
        self.assertEqual(self.ask('09170000002', client=c).status_code, 200)

    @override_settings(PORTAL_SMS_BACKEND='real')
    def test_no_real_provider_yet(self):
        self.assertEqual(self.ask().status_code, 503)

    def test_request_code_throttle_per_ip(self):
        statuses = [self.ask(f'0917000000{i}').status_code for i in range(6)]
        self.assertEqual(statuses, [200] * 5 + [429])

    # ---------------------------------------------------------------- تأیید کد

    def test_login_creates_account_session_and_audit(self):
        token = self.login()
        account = SubscriberAccount.objects.get(mobile=MOBILE)
        session = SubscriberSession.objects.get()
        self.assertEqual(session.account, account)
        self.assertEqual(session.token_hash, hashlib.sha256(token.encode()).hexdigest())
        self.assertIsNotNone(account.last_login_at)
        log = AuditLog.objects.get(details__event='PORTAL_LOGIN')
        self.assertEqual((log.user_id, log.target_object_id), (None, str(account.pk)))
        self.assertNotIn(CODE, str(log.details))
        self.assertNotIn(token, str(log.details))
        # همان کد دوباره پذیرفته نیست
        self.assertEqual(self.verify().data['code'], 'CODE_EXPIRED')
        # ورود دوباره همان حساب را می‌گیرد
        self.age_codes()
        self.login()
        self.assertEqual(SubscriberAccount.objects.count(), 1)

    def test_wrong_code_counts_attempts_then_locks(self):
        self.ask()
        res = self.verify('000000')
        self.assertEqual((res.status_code, res.data['code'], res.data['attempts_left']), (400, 'WRONG_CODE', 4))
        self.assertEqual(LoginCode.objects.get().attempts, 1)     # تلاش ذخیره شد (با خطا برنگشت)
        for _ in range(3):
            self.verify('000000')
        res = self.verify('000000')
        self.assertEqual(res.data['code'], 'TOO_MANY_ATTEMPTS')
        res = self.verify(CODE)     # کد درست پس از سقف هم پذیرفته نیست
        self.assertEqual((res.status_code, res.data['code']), (400, 'CODE_EXPIRED'))
        self.assertFalse(SubscriberSession.objects.exists())

    def test_expired_code(self):
        self.ask()
        LoginCode.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.verify().data['code'], 'CODE_EXPIRED')

    def test_code_of_other_mobile_not_accepted(self):
        self.ask('09170000001')
        self.assertEqual(self.verify(mobile='09170000002').data['code'], 'CODE_EXPIRED')

    def test_invalid_code_format(self):
        self.ask()
        for value in ('12345', '1234567', 'abcdef', '', None):
            res = self.client.post(VERIFY, {'mobile': MOBILE, 'code': value}, format='json')
            self.assertEqual(res.data['code'], 'INVALID_CODE', value)
        self.assertEqual(LoginCode.objects.get().attempts, 0)
        self.assertEqual(self.verify('۱۲۳۴۵۶').status_code, 200)    # رقم فارسی پذیرفته است

    def test_disabled_account(self):
        SubscriberAccount.objects.create(mobile=MOBILE, is_active=False)
        self.ask()
        res = self.verify()
        self.assertEqual((res.status_code, res.data['code']), (403, 'ACCOUNT_DISABLED'))
        self.assertFalse(SubscriberSession.objects.exists())

    # ---------------------------------------------------------------- نشست

    def portal(self, token):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Subscriber {token}')
        return client

    def test_me_and_logout(self):
        token = self.login()
        res = self.portal(token).get('/api/portal/me/')
        self.assertEqual((res.status_code, res.data['mobile']), (200, MOBILE))
        self.assertEqual(res['Cache-Control'], 'no-store')
        self.assertEqual(self.portal(token).post('/api/portal/auth/logout/').status_code, 204)
        self.assertEqual(self.portal(token).get('/api/portal/me/').status_code, 401)

    def test_no_or_bad_token(self):
        res = APIClient().get('/api/portal/me/')
        self.assertEqual(res.status_code, 401)
        self.assertEqual(res['WWW-Authenticate'], 'Subscriber')
        for header in ('Subscriber', 'Subscriber a b', 'Subscriber nope', 'Subscriber ' + 'x' * 200):
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION=header)
            self.assertEqual(client.get('/api/portal/me/').status_code, 401, header)

    def test_expired_session_and_disabled_account(self):
        token = self.login()
        SubscriberSession.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.portal(token).get('/api/portal/me/').status_code, 401)
        SubscriberSession.objects.update(expires_at=timezone.now() + timedelta(days=1))
        SubscriberAccount.objects.update(is_active=False)
        self.assertEqual(self.portal(token).get('/api/portal/me/').status_code, 401)

    def test_session_slides(self):
        token = self.login()
        old = timezone.now() - timedelta(days=10)
        SubscriberSession.objects.update(last_used_at=old, expires_at=old + timedelta(days=30))
        self.assertEqual(self.portal(token).get('/api/portal/me/').status_code, 200)
        session = SubscriberSession.objects.get()
        self.assertGreater(session.expires_at, timezone.now() + timedelta(days=29))

    def test_staff_and_subscriber_tokens_do_not_cross(self):
        staff = get_user_model().objects.create_user(username='staff1', password='x-Strong-123')
        jwt = str(RefreshToken.for_user(staff).access_token)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {jwt}')
        self.assertEqual(client.get('/api/portal/me/').status_code, 401)
        token = self.login()
        for header in (f'Subscriber {token}', f'Bearer {token}'):
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION=header)
            self.assertEqual(client.get('/api/energy/enrollments/').status_code, 401, header)
            self.assertEqual(client.get('/api/accounts/users/').status_code, 401, header)
