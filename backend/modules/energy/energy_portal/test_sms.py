"""
آزمون‌های ه۵: فرستنده‌ی کاوه‌نگار با انتقال ساختگی (هیچ آزمونی به اینترنت نمی‌رود)، حساب پیامک در پنل کارکنان،
معمای محاسباتی و فاصله‌ی فزاینده‌ی کدها.
"""
import io
import json
import logging
import time
import urllib.error
from datetime import timedelta
from unittest import mock

from django.core.cache import cache
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from django.apps import apps as django_apps
from importlib import import_module

from accounts.models import AuditLog, CustomUser
from integrations.config import get_config, get_secrets
from integrations.crypto import encrypt_json
from integrations.models import IntegrationCall, IntegrationConfig
from settings_core.google_drive_client import encrypt_secret

from . import kavenegar
from .integration import mask_mobile
from .kavenegar import HttpTransport, KavenegarClient, KavenegarError
from .models import LoginCode, PortalSmsAccount, SubscriberAccount
from .pow import make_challenge, solve
from .test_login import CHALLENGE, REQUEST, VERIFY, solved

MOBILE = '09171234567'
API_KEY = '4F6A2B7C3D8E9F0A1B2C3D4E5F6A7B8C9D0E1F2A3B4C5D6E7F8A9B0C1D2E3F4A'


class FakeTransport:
    """به‌جای کاوه‌نگار: تماس‌ها را نگه می‌دارد و پاسخ آماده برمی‌گرداند (یا خطا می‌دهد)."""

    def __init__(self, status=200, entries=None, error=None):
        self.calls = []
        self.status, self.error = status, error
        self.entries = entries if entries is not None else [{'messageid': 1, 'status': 5, 'cost': 1200}]

    def call(self, api_key, method, params=None):
        self.calls.append((api_key, method, dict(params or {})))
        if self.error:
            raise KavenegarError(self.error)
        entries = self.entries
        if method == 'account/info':
            entries = {'remaincredit': 1500000, 'expiredate': 0, 'type': 'master'}
        return {'return': {'status': self.status, 'message': '-'}, 'entries': entries}


def use_transport(test, transport):
    patcher = mock.patch.object(kavenegar, 'get_transport', return_value=transport)
    patcher.start()
    test.addCleanup(patcher.stop)
    return transport


def configure_account(template='enerhub-login', active=True, api_key=API_KEY, daily_cap=100, fake_mode=False):
    config = get_config('kavenegar')
    values = {k: v for k, v in (('api_key', api_key), ('template', template)) if v}
    config.secrets = encrypt_json(values)
    config.enabled, config.daily_cap, config.fake_mode = active, daily_cap, fake_mode
    config.save()
    return config


# ---------------------------------------------------------------- ورود با کاوه‌نگار

@override_settings(PORTAL_SMS_BACKEND='kavenegar', KARVAR_BACKEND='simulator', PORTAL_POW_MAX=200)
class KavenegarLoginTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient(REMOTE_ADDR='10.0.0.1')

    def ask(self, mobile=MOBILE):
        return self.client.post(REQUEST, {'mobile': mobile, 'pow': solved(self.client)}, format='json')

    def test_real_code_sent_with_template_and_accepted(self):
        configure_account()
        fake = use_transport(self, FakeTransport())
        with self.assertLogs('energy_portal', level='DEBUG') as logs:
            logging.getLogger('energy_portal').debug('start')
            res = self.ask()
        self.assertEqual(res.status_code, 200, res.data)
        (key, method, params), = fake.calls
        self.assertEqual((key, method, params['receptor'], params['template']),
                         (API_KEY, 'verify/lookup', MOBILE, 'enerhub-login'))
        code = params['token']
        self.assertTrue(code.isdigit() and len(code) == 6)
        self.assertNotIn(code, LoginCode.objects.get().code_hash)
        self.assertFalse(any(code in line or API_KEY in line for line in logs.output))
        res = self.client.post(VERIFY, {'mobile': MOBILE, 'code': code}, format='json')
        self.assertEqual(res.status_code, 200)
        self.assertTrue(SubscriberAccount.objects.filter(mobile=MOBILE).exists())

    def test_random_codes_differ(self):
        configure_account()
        fake = use_transport(self, FakeTransport())
        self.assertEqual(self.ask('09170000001').status_code, 200)
        self.assertEqual(self.ask('09170000002').status_code, 200)
        self.assertEqual(len({params['token'] for _k, _m, params in fake.calls}), 2)

    def test_provider_errors_expire_code_and_are_recorded(self):
        configure_account()
        for index, (status, error, expected) in enumerate((
                (418, None, 'KAVENEGAR_418'),        # اعتبار کافی نیست
                (424, None, 'KAVENEGAR_424'),        # الگو پیدا نشد
                (426, None, 'KAVENEGAR_426'),        # طرح پیشرفته لازم است
                (200, 'NETWORK_ERROR', 'NETWORK_ERROR'),
                (200, 'BAD_RESPONSE', 'BAD_RESPONSE'))):
            cache.clear()
            use_transport(self, FakeTransport(status=status, error=error))
            mobile = f'0917000000{index}'
            with self.assertLogs('energy_portal', level='ERROR') as logs:
                res = self.ask(mobile)
            self.assertEqual((res.status_code, res.data['code']), (503, 'SMS_FAILED'), expected)
            row = LoginCode.objects.get(mobile=mobile)
            self.assertLessEqual(row.expires_at, timezone.now())       # کد نرسیده پذیرفته نمی‌شود
            call = IntegrationCall.objects.get(provider='kavenegar', value=mask_mobile(mobile))
            self.assertEqual((call.outcome, call.error_code, call.charged), ('error', expected, False))
            self.assertFalse(any(API_KEY in line for line in logs.output))

    def test_empty_entries_is_failure(self):
        configure_account()
        use_transport(self, FakeTransport(entries=[]))
        self.assertEqual(self.ask().status_code, 503)

    def test_not_configured_or_inactive_closes_login(self):
        use_transport(self, FakeTransport())
        self.assertEqual(self.ask('09170000001').status_code, 503)
        configure_account(active=False)
        self.assertEqual(self.ask('09170000002').status_code, 503)
        configure_account(template='')
        self.assertEqual(self.ask('09170000003').status_code, 503)
        configure_account(api_key='')
        self.assertEqual(self.ask('09170000004').status_code, 503)
        configure_account(template='bad name')
        self.assertEqual(self.ask('09170000005').status_code, 503)
        cache.clear()                                        # محدودیت درخواست هر نشانی، نه موضوع این آزمون
        configure_account(fake_mode=True)                    # حالت آزمایشی کد ثابت را باز نمی‌کند
        self.assertEqual(self.ask('09170000006').status_code, 503)
        self.assertFalse(LoginCode.objects.exists())

    def test_bad_service_address_is_clean_failure(self):
        configure_account()
        patcher = mock.patch.object(kavenegar, 'get_transport', side_effect=ValueError('https only'))
        patcher.start()
        self.addCleanup(patcher.stop)
        with self.assertLogs('energy_portal', level='ERROR'):
            res = self.ask()
        self.assertEqual((res.status_code, res.data['code']), (503, 'SMS_FAILED'))
        self.assertLessEqual(LoginCode.objects.get().expires_at, timezone.now())

    def test_each_send_recorded_masked_and_daily_cap_closes_login(self):
        configure_account(daily_cap=2)
        fake = use_transport(self, FakeTransport())
        self.assertEqual(self.ask('09170000001').status_code, 200)
        self.assertEqual(self.ask('09170000002').status_code, 200)
        calls = IntegrationCall.objects.filter(provider='kavenegar')
        self.assertEqual(sorted(calls.values_list('value', flat=True)), ['0917***0001', '0917***0002'])
        self.assertTrue(all(c.outcome == 'success' and c.charged for c in calls))
        codes = {params['token'] for _k, _m, params in fake.calls}
        for call in calls:
            self.assertFalse(any(code in f'{call.value}{call.error_code}{call.track_id}' for code in codes))
        self.assertEqual(self.ask('09170000003').status_code, 503)    # سقف روزانه‌ی صفحه‌ی سامانه‌ها
        self.assertEqual(len(fake.calls), 2)

    def test_real_transport_refused_in_tests(self):
        with self.assertRaises(RuntimeError):
            kavenegar.get_transport()


# ---------------------------------------------------------------- انتقال HTTP و کلاینت

class _Resp(io.BytesIO):
    def __init__(self, status, body: bytes):
        super().__init__(body)
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class KavenegarTransportTests(SimpleTestCase):
    def transport(self, opener_result=None, opener_error=None):
        transport = HttpTransport('https://api.example.test/v1')
        opener = mock.Mock()
        if opener_error:
            opener.open.side_effect = opener_error
        else:
            opener.open.return_value = opener_result
        transport._opener = opener
        return transport, opener

    def test_https_only(self):
        with self.assertRaises(ValueError):
            HttpTransport('http://api.kavenegar.com/v1')

    def test_post_form_with_key_in_path(self):
        body = json.dumps({'return': {'status': 200}, 'entries': [{'messageid': 1}]}).encode()
        transport, opener = self.transport(_Resp(200, body))
        KavenegarClient('K/EY+1', transport).lookup('09171234567', 'tpl', '123456')
        req = opener.open.call_args[0][0]
        self.assertEqual(req.get_method(), 'POST')
        self.assertEqual(req.full_url, 'https://api.example.test/v1/K%2FEY%2B1/verify/lookup.json')
        self.assertIn(b'token=123456', req.data)
        self.assertIn(b'template=tpl', req.data)

    def test_error_status_from_body_or_http(self):
        body = json.dumps({'return': {'status': 418, 'message': 'x'}, 'entries': None}).encode()
        transport, _ = self.transport(_Resp(418, body))
        with self.assertRaises(KavenegarError) as ctx:
            KavenegarClient('k', transport).lookup('09171234567', 'tpl', '1')
        self.assertEqual(ctx.exception.code, 'KAVENEGAR_418')
        http_error = urllib.error.HTTPError('u', 502, 'bad', {}, io.BytesIO(b'<html>gateway</html>'))
        transport, _ = self.transport(opener_error=http_error)
        with self.assertRaises(KavenegarError) as ctx:
            KavenegarClient('k', transport).lookup('09171234567', 'tpl', '1')
        self.assertEqual(ctx.exception.code, 'KAVENEGAR_502')

    def test_network_and_bad_responses(self):
        cases = (
            (None, urllib.error.URLError('down'), 'NETWORK_ERROR'),
            (None, TimeoutError(), 'NETWORK_ERROR'),
            (_Resp(200, b'not json'), None, 'BAD_RESPONSE'),
            (_Resp(200, b'[]'), None, 'BAD_RESPONSE'),
            (_Resp(200, b'{"return": {"status": "200"}}'), None, 'BAD_RESPONSE'),
            (_Resp(200, b'x' * (2 * 1024 * 1024 + 10)), None, 'BAD_RESPONSE'),
        )
        for result, error, expected in cases:
            transport, _ = self.transport(result, error)
            with self.assertRaises(KavenegarError) as ctx:
                KavenegarClient('secret-key', transport).lookup('09171234567', 'tpl', '1')
            self.assertEqual(ctx.exception.code, expected)
            self.assertNotIn('secret-key', str(ctx.exception))

    def test_remain_credit(self):
        body = json.dumps({'return': {'status': 200}, 'entries': {'remaincredit': 2500000}}).encode()
        transport, _ = self.transport(_Resp(200, body))
        self.assertEqual(KavenegarClient('k', transport).remain_credit(), 2500000)
        transport, _ = self.transport(_Resp(200, json.dumps({'return': {'status': 200}, 'entries': {}}).encode()))
        with self.assertRaises(KavenegarError):
            KavenegarClient('k', transport).remain_credit()


# ---------------------------------------------------------------- معمای محاسباتی و فاصله‌ی فزاینده

@override_settings(PORTAL_SMS_BACKEND='test', PORTAL_SMS_TEST_CODE='123456', KARVAR_BACKEND='simulator',
                   PORTAL_POW_MAX=200)
class PowAndGapTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient(REMOTE_ADDR='10.0.0.1')

    def ask(self, pow_answer='solve', mobile=MOBILE):
        if pow_answer == 'solve':
            pow_answer = solved(self.client)
        return self.client.post(REQUEST, {'mobile': mobile, 'pow': pow_answer}, format='json')

    def age(self, seconds):
        LoginCode.objects.update(created_at=timezone.now() - timedelta(seconds=seconds))
        cache.clear()       # سقف ۵ در دقیقه‌ی هر IP اینجا آزموده نمی‌شود

    def test_challenge_shape_and_no_storage(self):
        res = self.client.post(CHALLENGE, {}, format='json')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(set(res.data), {'algorithm', 'challenge', 'salt', 'signature', 'max'})
        self.assertEqual((res.data['algorithm'], res.data['max']), ('SHA-256', 200))
        self.assertEqual(res['Cache-Control'], 'no-store')
        self.assertFalse(LoginCode.objects.exists())

    def test_bad_answers_rejected_without_code(self):
        good = solved(self.client)
        wrong = dict(good, number=(good['number'] + 1) % 201)
        tampered = dict(good, signature='0' * 64)
        other_salt = dict(good, salt='a' * 24 + '.9999999999')
        for answer in (None, {}, 'x', wrong, tampered, other_salt, dict(good, number=True),
                       dict(good, number=-1), dict(good, number=10 ** 9)):
            cache.clear()
            res = self.ask(answer)
            self.assertEqual((res.status_code, res.data['code']), (400, 'BAD_CHALLENGE'), answer)
        self.assertFalse(LoginCode.objects.exists())

    def test_expired_challenge_rejected(self):
        with mock.patch('energy_portal.pow.time.time', return_value=time.time() - 400):
            data = make_challenge().as_dict()
        res = self.ask(solve(data))
        self.assertEqual((res.status_code, res.data['code']), (400, 'BAD_CHALLENGE'))

    def test_each_challenge_opens_one_code_only(self):
        answer = solved(self.client)
        self.assertEqual(self.ask(answer).status_code, 200)
        res = self.ask(answer, mobile='09170000009')
        self.assertEqual((res.status_code, res.data['code']), (400, 'BAD_CHALLENGE'))
        self.assertEqual(LoginCode.objects.count(), 1)

    def test_growing_gap_and_reset_after_login(self):
        res = self.ask()
        self.assertEqual(res.data['resend_in'], 120)
        self.age(100)
        self.assertEqual(self.ask().status_code, 429)
        self.age(121)
        res = self.ask()
        self.assertEqual((res.status_code, res.data['resend_in']), (200, 300))
        self.age(200)
        res = self.ask()
        self.assertEqual((res.status_code, res.data['code']), (429, 'WAIT'))
        self.assertTrue(90 <= int(res['Retry-After']) <= 101)
        self.age(301)
        self.assertEqual(self.ask().data['resend_in'], 900)
        self.age(901)
        self.assertEqual(self.ask().data['resend_in'], 3600)
        self.age(3601)
        self.assertEqual(self.ask().data['resend_in'], 3600)
        # ورود موفق شمارش را صفر می‌کند
        self.age(3601)
        self.assertEqual(self.ask().status_code, 200)
        self.assertEqual(self.client.post(VERIFY, {'mobile': MOBILE, 'code': '123456'},
                                          format='json').status_code, 200)
        self.assertEqual(self.ask().status_code, 429)       # فاصله‌ی پایه‌ی ۲ دقیقه همیشه برقرار است
        self.age(121)
        self.assertEqual(self.ask().data['resend_in'], 120)

    def test_other_network_cannot_push_owner_into_long_wait(self):
        attacker = APIClient(REMOTE_ADDR='10.9.9.9')
        for _ in range(4):        # مزاحم از شبکه‌ی خودش فاصله را تا یک ساعت بالا می‌برد
            res = attacker.post(REQUEST, {'mobile': MOBILE, 'pow': solved(attacker)}, format='json')
            self.assertEqual(res.status_code, 200, res.data)
            self.age(3700)
        self.assertEqual(res.data['resend_in'], 3600)
        LoginCode.objects.update(created_at=timezone.now() - timedelta(seconds=130))
        cache.clear()
        # صاحب موبایل از شبکه‌ی خودش فقط فاصله‌ی پایه‌ی ۲ دقیقه را می‌بیند
        res = self.ask()
        self.assertEqual((res.status_code, res.data['resend_in']), (200, 120))
        # ولی دو کد پشت هم از دو شبکه‌ی مختلف ممکن نیست
        res = attacker.post(REQUEST, {'mobile': MOBILE, 'pow': solved(attacker)}, format='json')
        self.assertEqual((res.status_code, res.data['code']), (429, 'WAIT'))

    def test_failed_sends_do_not_grow_the_gap(self):
        self.assertEqual(self.ask().status_code, 200)
        # کدی که پیامکش نرسید: expires_at همان created_at
        LoginCode.objects.update(created_at=timezone.now() - timedelta(seconds=30),
                                 expires_at=timezone.now() - timedelta(seconds=30))
        res = self.ask()
        self.assertEqual((res.status_code, res.data['resend_in']), (200, 120))

    def test_non_ascii_digits_in_salt_rejected_cleanly(self):
        good = solved(self.client)
        for salt in (good['salt'][:25] + '۱۲۳۴۵۶۷۸۹۰', good['salt'] + '\n'):
            cache.clear()
            res = self.ask(dict(good, salt=salt))
            self.assertEqual((res.status_code, res.data['code']), (400, 'BAD_CHALLENGE'))

    @override_settings(PORTAL_OTP_GAP_STEPS=(60,))
    def test_single_step_setting(self):
        self.assertEqual(self.ask().data['resend_in'], 60)


# ---------------------------------------------------------------- کاوه‌نگار در «سامانه‌های خارجی»

class KavenegarIntegrationTests(TestCase):
    SETTINGS = '/api/integrations/admin/kavenegar/settings/'
    TEST = '/api/integrations/admin/kavenegar/test-connection/'

    def setUp(self):
        cache.clear()
        self.admin = CustomUser.objects.create_superuser(username='root', password='x')
        self.staff = CustomUser.objects.create_user(username='staff', password='x')

    def api(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    def test_listed_and_only_platform_admin(self):
        res = self.api(self.admin).get('/api/integrations/admin/providers/')
        self.assertIn('kavenegar', [p['code'] for p in res.data['results']])
        self.assertEqual(self.api(self.staff).get(self.SETTINGS).status_code, 403)
        self.assertEqual(self.api(self.staff).post(self.SETTINGS, {'enabled': True}, format='json').status_code,
                         403)
        self.assertEqual(APIClient().get(self.SETTINGS).status_code, 401)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION='Subscriber ' + 'a' * 43)
        self.assertEqual(client.get(self.SETTINGS).status_code, 401)

    def test_values_encrypted_never_returned_and_audited(self):
        client = self.api(self.admin)
        res = client.post(self.SETTINGS, {'enabled': True, 'secrets': {'api_key': API_KEY,
                                                                        'template': 'enerhub-login'}},
                          format='json')
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data['secrets'], {'api_key': True, 'template': True})
        self.assertNotIn(API_KEY, res.content.decode())
        self.assertNotIn('enerhub-login', res.content.decode())
        config = IntegrationConfig.objects.get(code='kavenegar')
        self.assertNotIn(API_KEY, config.secrets)
        self.assertEqual(get_secrets(config), {'api_key': API_KEY, 'template': 'enerhub-login'})
        log = AuditLog.objects.filter(target_model='IntegrationConfig').latest('pk')
        self.assertNotIn(API_KEY, json.dumps([log.before_state, log.after_state, log.details], ensure_ascii=False,
                                             default=str))

    def test_other_service_address_refused(self):
        client = self.api(self.admin)
        for url in ('https://evil.example/v1', 'http://api.kavenegar.com/v1', 'https://api.kavenegar.com.evil/v1'):
            res = client.post(self.SETTINGS, {'bases': {'ir': url}}, format='json')
            self.assertEqual(res.status_code, 400, url)
        self.assertEqual(IntegrationConfig.objects.get(code='kavenegar').bases, {})

    def test_connection_reads_credit_without_sms(self):
        client = self.api(self.admin)
        res = client.post(self.TEST, {}, format='json')
        self.assertEqual(res.data['ok'], False)                     # هنوز کلید و الگو ثبت نشده
        configure_account()
        fake = use_transport(self, FakeTransport())
        res = client.post(self.TEST, {}, format='json')
        self.assertTrue(res.data['ok'], res.data)
        self.assertIn('1,500,000', res.data['message'])
        self.assertEqual([method for _k, method, _p in fake.calls], ['account/info'])
        use_transport(self, FakeTransport(status=403))
        res = client.post(self.TEST, {}, format='json')
        self.assertEqual(res.data['ok'], False)
        self.assertIn('KAVENEGAR_403', res.data['message'])
        self.assertNotIn(API_KEY, res.content.decode())
        configure_account(fake_mode=True)
        self.assertEqual(client.post(self.TEST, {}, format='json').data['ok'], False)

    def test_real_transport_refused_for_connection_test(self):
        configure_account()
        # بی‌انتقال ساختگی، آزمون هرگز به کاوه‌نگار واقعی نمی‌رود
        with self.assertRaises(RuntimeError):
            self.api(self.admin).post(self.TEST, {}, format='json')


# ---------------------------------------------------------------- مهاجرت حساب قدیمی

class OldAccountMigrationTests(TestCase):
    def forward(self):
        module = import_module('energy_portal.migrations.0004_kavenegar_to_integrations')
        module.forward(django_apps, None)

    def test_old_key_and_template_copied_and_old_row_kept(self):
        IntegrationConfig.objects.filter(code='kavenegar').delete()
        old = PortalSmsAccount.objects.create(pk=1, api_key_encrypted=encrypt_secret(API_KEY),
                                              template='enerhub-login', is_active=True)
        self.forward()
        config = IntegrationConfig.objects.get(code='kavenegar')
        self.assertEqual(get_secrets(config), {'api_key': API_KEY, 'template': 'enerhub-login'})
        self.assertTrue(config.enabled)
        self.assertEqual(config.daily_cap, 3000)
        old.refresh_from_db()
        self.assertEqual(old.template, 'enerhub-login')
        self.assertTrue(old.api_key_encrypted)

    def test_existing_new_key_never_overwritten(self):
        configure_account(api_key='N' * 32, template='new_tpl')
        PortalSmsAccount.objects.create(pk=1, api_key_encrypted=encrypt_secret(API_KEY), template='old_tpl')
        self.forward()
        self.assertEqual(get_secrets(IntegrationConfig.objects.get(code='kavenegar')),
                         {'api_key': 'N' * 32, 'template': 'new_tpl'})

    def test_no_old_row_creates_closed_config(self):
        IntegrationConfig.objects.filter(code='kavenegar').delete()
        self.forward()
        config = IntegrationConfig.objects.get(code='kavenegar')
        self.assertFalse(config.enabled)
        self.assertEqual(get_secrets(config), {})
