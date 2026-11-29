"""
تست‌های بخش «سامانه‌های خارجی» و سرویس جیبیت (گام C2). همه با FakeTransport؛ هیچ تماس واقعی گرفته نمی‌شود.
استعلام بانکی برای هر عضو شرکت آزاد است (بی مجوز جدا، تصمیم کاربر ۶ آذر ۱۴۰۵)؛ سقف روزانه مثل قبل می‌ماند.
"""
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import AuditLog
from companies.models import Company
from companies.testing import grant_membership
from platform_core import registry as platform_registry

from integrations.config import get_config, get_secrets, update_config
from integrations.crypto import decrypt_json, encrypt_json
from integrations.models import BankInquiryResult, IntegrationCall
from integrations.providers.jibit import services
from integrations.providers.jibit.fake import FakeTransport, build_iban

API_KEY = 'test-api-key-0123456789'
SECRET_KEY = 'test-secret-key-9876543210'

IBAN_OK = build_iban('018', '123456789')
IBAN_OK_2 = build_iban('012', '555666777')
IBAN_NOT_FOUND = build_iban('018', '1234567890')
ZWNJ = '‌'


def _luhn_complete(prefix15: str) -> str:
    for check in '0123456789':
        if services.luhn_ok(prefix15 + check):
            return prefix15 + check
    raise AssertionError('no luhn digit')


CARD_OK = _luhn_complete('603799123456781')

LOCMEM = {'default': {'BACKEND': 'django.core.cache.backends.locmem.LocMemCache', 'LOCATION': 'integrations-tests'}}

def _entity_company(entity_id):
    return _ENTITY_COMPANIES.get(int(entity_id))


_ENTITY_COMPANIES: dict = {}


@override_settings(CACHES=LOCMEM)
class IntegrationsTestBase(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        platform_registry.contribute('company_of:integ_test_entity', _entity_company)

    @classmethod
    def tearDownClass(cls):
        items = platform_registry._CONTRIBUTIONS.get('company_of:integ_test_entity', [])
        if _entity_company in items:
            items.remove(_entity_company)
        super().tearDownClass()

    def setUp(self):
        cache.clear()
        User = get_user_model()
        self.company_a = Company.objects.create(code='INT-A', name='شرکت الف')
        self.company_b = Company.objects.create(code='INT-B', name='شرکت ب')
        _ENTITY_COMPANIES.clear()
        _ENTITY_COMPANIES.update({1: self.company_a.id, 2: self.company_b.id})
        self.admin = User.objects.create_superuser(username='int_admin', password='x-Pass-123', email='a@x.test')
        self.user_a = User.objects.create_user(username='int_user_a', password='x-Pass-123')
        self.user_b = User.objects.create_user(username='int_user_b', password='x-Pass-123')
        self.plain = User.objects.create_user(username='int_plain', password='x-Pass-123')
        grant_membership(self.user_a, self.company_a)
        grant_membership(self.user_b, self.company_b)
        grant_membership(self.plain, self.company_a)
        self.outsider = User.objects.create_user(username='int_outsider', password='x-Pass-123')
        self.transport = FakeTransport()
        patcher_fake = mock.patch.object(services, '_fake_transport', lambda: self.transport)
        patcher_live = mock.patch.object(services, '_live_transport', lambda: self.transport)
        patcher_fake.start()
        patcher_live.start()
        self.addCleanup(patcher_fake.stop)
        self.addCleanup(patcher_live.stop)
        self.config = get_config('jibit')

    def client_for(self, user):
        client = APIClient()
        client.force_authenticate(user=get_user_model().objects.get(pk=user.pk))
        return client

    def enable(self, *, fake=True, **extra):
        data = {'enabled': True, 'fake_mode': fake}
        data.update(extra)
        update_config(self.config, data, self.admin)
        self.config.refresh_from_db()

    def enable_paid(self, **extra):
        update_config(self.config, {'secrets': {'api_key': API_KEY, 'secret_key': SECRET_KEY}}, self.admin)
        self.enable(fake=False, **extra)

    def lookup(self, user, value, kind='iban', company=None, **extra):
        body = {'kind': kind, 'value': value, 'company_id': (company or self.company_a).id, 'origin': 'form'}
        body.update(extra)
        return self.client_for(user).post('/api/integrations/jibit/lookup/', body, format='json')

    def endpoint_calls(self, endpoint):
        return sum(1 for _m, ep, _h in self.transport.calls if ep == endpoint)


class CryptoAndSettingsTests(IntegrationsTestBase):
    def test_crypto_round_trip_and_bad_token(self):
        token = encrypt_json({'api_key': API_KEY})
        self.assertFalse(API_KEY in token)
        self.assertTrue(decrypt_json(token) == {'api_key': API_KEY})
        self.assertEqual(decrypt_json('not-a-token'), {})
        self.assertEqual(decrypt_json(''), {})

    def test_secrets_stored_encrypted(self):
        update_config(self.config, {'secrets': {'api_key': API_KEY, 'secret_key': SECRET_KEY}}, self.admin)
        self.config.refresh_from_db()
        self.assertFalse(API_KEY in self.config.secrets or SECRET_KEY in self.config.secrets)
        self.assertTrue(get_secrets(self.config) == {'api_key': API_KEY, 'secret_key': SECRET_KEY})

    def test_settings_get_hides_secrets(self):
        update_config(self.config, {'secrets': {'api_key': API_KEY}}, self.admin)
        res = self.client_for(self.admin).get('/api/integrations/admin/jibit/settings/')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()['secrets'], {'api_key': True, 'secret_key': False})
        self.assertFalse(API_KEY in res.content.decode('utf-8'), 'secret leaked in settings response')

    def test_empty_secret_keeps_and_null_clears(self):
        update_config(self.config, {'secrets': {'api_key': API_KEY, 'secret_key': SECRET_KEY}}, self.admin)
        res = self.client_for(self.admin).post(
            '/api/integrations/admin/jibit/settings/', {'secrets': {'api_key': '', 'secret_key': None}}, format='json')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()['secrets'], {'api_key': True, 'secret_key': False})
        self.config.refresh_from_db()
        self.assertTrue(get_secrets(self.config) == {'api_key': API_KEY})

    def test_bases_validation(self):
        client = self.client_for(self.admin)
        ok = client.post('/api/integrations/admin/jibit/settings/',
                         {'bases': {'ir': 'https://napi.jibit.io/ide'}}, format='json')
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.json()['bases'], {'ir': 'https://napi.jibit.io/ide'})
        bad = client.post('/api/integrations/admin/jibit/settings/',
                          {'bases': {'ir': 'https://evil.com/ide'}}, format='json')
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(bad.json()['detail'], 'آدرس جیبیت مجاز نیست')
        reset = client.post('/api/integrations/admin/jibit/settings/', {'bases': {'ir': ''}}, format='json')
        self.assertEqual(reset.json()['bases'], {})

    def test_invalid_base_and_caps_rejected(self):
        client = self.client_for(self.admin)
        self.assertEqual(client.post('/api/integrations/admin/jibit/settings/', {'base': 'xx'}, format='json')
                         .status_code, 400)
        self.assertEqual(client.post('/api/integrations/admin/jibit/settings/', {'daily_cap': -1}, format='json')
                         .status_code, 400)
        self.assertEqual(client.post('/api/integrations/admin/jibit/settings/', {'user_daily_cap': 100001},
                                     format='json').status_code, 400)
        self.assertEqual(client.post('/api/integrations/admin/jibit/settings/', {'enabled': 'yes'}, format='json')
                         .status_code, 400)
        ok = client.post('/api/integrations/admin/jibit/settings/', {'base': 'io', 'daily_cap': 0}, format='json')
        self.assertEqual(ok.status_code, 200)
        self.assertEqual((ok.json()['base'], ok.json()['daily_cap']), ('io', 0))

    def test_settings_update_is_audited_without_secret_values(self):
        update_config(self.config, {'enabled': True, 'secrets': {'api_key': API_KEY}}, self.admin)
        log = AuditLog.objects.filter(module='integrations', action='update_settings').latest('id')
        self.assertEqual(log.target_model, 'IntegrationConfig')
        text = f'{log.before_state} {log.after_state} {log.details}'
        self.assertFalse(API_KEY in text, 'secret leaked in audit')
        self.assertEqual(log.after_state.get('enabled'), True)

    def test_non_admin_gets_403_on_admin_endpoints(self):
        client = self.client_for(self.user_a)
        for method, url in (
            ('get', '/api/integrations/admin/providers/'),
            ('get', '/api/integrations/admin/jibit/settings/'),
            ('post', '/api/integrations/admin/jibit/settings/'),
            ('post', '/api/integrations/admin/jibit/test-connection/'),
            ('get', '/api/integrations/admin/jibit/usage/'),
            ('get', '/api/integrations/admin/calls/'),
        ):
            with self.subTest(url=url, method=method):
                self.assertEqual(getattr(client, method)(url, {}, format='json').status_code, 403)

    def test_admin_providers_list(self):
        res = self.client_for(self.admin).get('/api/integrations/admin/providers/')
        self.assertEqual(res.status_code, 200)
        codes = [p['code'] for p in res.json()['results']]
        self.assertIn('jibit', codes)
        jibit = next(p for p in res.json()['results'] if p['code'] == 'jibit')
        self.assertEqual(jibit['label_fa'], 'جیبیت')
        self.assertFalse(jibit['enabled'])

    def test_test_connection_and_usage(self):
        client = self.client_for(self.admin)
        res = client.post('/api/integrations/admin/jibit/test-connection/', {}, format='json')
        self.assertEqual(res.json()['ok'], False)
        self.assertEqual(res.json()['message'], 'کلید جیبیت ثبت نشده')
        self.enable(fake=True)
        res = client.post('/api/integrations/admin/jibit/test-connection/', {}, format='json')
        self.assertEqual((res.json()['ok'], res.json()['message']), (True, 'اتصال برقرار است'))
        self.config.refresh_from_db()
        self.assertTrue(self.config.last_test_ok)
        usage = client.get('/api/integrations/admin/jibit/usage/').json()
        self.assertEqual([b['type'] for b in usage['balances']], ['WLT', 'WAW'])
        self.assertEqual(usage['balance_labels']['WLT'], 'کیف پول')
        self.assertIn('by_company', usage['today'])
        self.assertEqual(usage['jibit_daily']['services'][0]['count'], 1)
        self.assertNotIn('error', usage['jibit_daily'])

    def test_usage_daily_report_sends_shamsi_yymmdd(self):
        import datetime
        from urllib.parse import parse_qs, urlsplit
        import jdatetime

        seen_queries = []
        inner = self.transport

        def recording_transport(method, url, headers, json_body, timeout):
            if '/v1/reports/daily' in url:
                seen_queries.append(parse_qs(urlsplit(url).query).get('yearMonthDay', [None])[0])
            return inner(method, url, headers, json_body, timeout)

        self.enable(fake=True)
        with mock.patch.object(services, '_fake_transport', lambda: recording_transport):
            with mock.patch('integrations.providers.jibit.services.timezone.localdate',
                            return_value=datetime.date(2026, 11, 29)):
                res = self.client_for(self.admin).get('/api/integrations/admin/jibit/usage/')
        self.assertEqual(res.status_code, 200)
        expected_ymd = jdatetime.date.fromgregorian(date=datetime.date(2026, 11, 29)).strftime('%y%m%d')
        self.assertEqual(expected_ymd, '050908')
        self.assertEqual(seen_queries, ['050908'])
        self.assertEqual(res.json()['jibit_daily'], {
            'services': [{'service': 'CARD_TO_IBAN', 'persian_name': 'تبدیل کارت به شبا', 'count': 1}],
        })


class StatusAndPermissionTests(IntegrationsTestBase):
    def status(self, user, company):
        return self.client_for(user).get('/api/integrations/jibit/status/', {'company_id': company.id})

    def test_status_disabled(self):
        res = self.status(self.user_a, self.company_a)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {'enabled': False, 'fake_mode': False, 'can_use': False, 'can_refresh': False})

    def test_status_open_to_member_and_missing_company(self):
        self.enable()
        res = self.status(self.plain, self.company_a)
        self.assertEqual(res.status_code, 200)
        self.assertEqual((res.json()['can_use'], res.json()['can_refresh']), (True, True))
        self.assertEqual(self.client_for(self.plain).get('/api/integrations/jibit/status/').status_code, 400)

    def test_status_only_in_own_company(self):
        self.enable()
        body = self.status(self.user_a, self.company_a).json()
        self.assertEqual((body['enabled'], body['can_use'], body['can_refresh']), (True, True, True))
        # همان کاربر در شرکتی که عضوش نیست اجازه ندارد
        other = self.status(self.user_a, self.company_b).json()
        self.assertEqual((other['can_use'], other['can_refresh']), (False, False))
        self.assertFalse(self.status(self.outsider, self.company_a).json()['can_use'])

    def test_permission_helpers(self):
        from integrations import permissions
        self.assertTrue(permissions.can_refresh(self.plain, self.company_a.id))
        self.assertFalse(permissions.can_refresh(self.plain, self.company_b.id))
        self.assertFalse(permissions.can_use(self.outsider, self.company_a.id))
        self.assertFalse(permissions.can_use(self.plain, True))
        self.assertFalse(permissions.can_use(None, self.company_a.id))
        self.assertTrue(permissions.can_use(self.admin, self.company_b.id))
        self.assertFalse(permissions.can_use(self.admin, 999999))
        self.plain.is_active = False
        self.assertFalse(permissions.can_use(self.plain, self.company_a.id))

    def test_lookup_denied_for_other_company(self):
        self.enable()
        res = self.lookup(self.user_b, IBAN_OK, company=self.company_a)
        self.assertEqual(res.status_code, 403)
        self.assertEqual(res.json()['detail'], 'اجازهٔ استعلام بانکی ندارید')
        self.assertFalse(IntegrationCall.objects.exists())

    def test_lookup_open_to_member_and_missing_company(self):
        self.enable()
        self.assertEqual(self.lookup(self.plain, IBAN_OK).status_code, 200)
        self.assertEqual(self.lookup(self.plain, IBAN_OK, refresh=True).status_code, 200)
        self.assertEqual(self.lookup(self.outsider, IBAN_OK).status_code, 403)
        res = self.client_for(self.user_a).post(
            '/api/integrations/jibit/lookup/', {'kind': 'iban', 'value': IBAN_OK}, format='json')
        self.assertEqual(res.status_code, 400)

    def test_lookup_disabled_returns_409(self):
        res = self.lookup(self.user_a, IBAN_OK)
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.json()['detail'], 'استعلام بانکی خاموش است')


class LookupTests(IntegrationsTestBase):
    def test_fake_lookup_creates_result_and_call(self):
        self.enable()
        res = self.lookup(self.user_a, IBAN_OK, expected_name='کاربر آزمایشی')
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        self.assertTrue(body['fake'])
        self.assertFalse(body['from_cache'])
        self.assertEqual(body['bank_code'], '018')
        self.assertEqual(body['bank_name'], 'بانک تجارت')
        self.assertEqual(body['owners'], ['کاربر آزمایشی'])
        self.assertNotIn(ZWNJ, body['owner_name'])
        self.assertEqual(body['status_fa'], 'فعال')
        self.assertEqual(body['compare'], 'match')
        row = BankInquiryResult.objects.get(kind='iban', value=IBAN_OK)
        self.assertEqual(row.source, 'fake')
        call = IntegrationCall.objects.get()
        self.assertEqual((call.outcome, call.charged, call.company_id, call.origin), ('fake', False, self.company_a.id, 'form'))

    def test_second_lookup_is_cached_without_transport_call(self):
        self.enable()
        self.lookup(self.user_a, IBAN_OK)
        before = self.endpoint_calls('/v1/ibans')
        res = self.lookup(self.user_a, ' ' + IBAN_OK.lower() + ' ')
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json()['from_cache'])
        self.assertEqual(self.endpoint_calls('/v1/ibans'), before)
        last = IntegrationCall.objects.order_by('-id').first()
        self.assertEqual((last.outcome, last.charged), ('cached', False))

    def cached(self, user, value, company=None, **extra):
        body = {'kind': 'iban', 'value': value, 'company_id': (company or self.company_a).id}
        body.update(extra)
        return self.client_for(user).post('/api/integrations/jibit/cached/', body, format='json')

    def test_cached_endpoint_reads_without_call(self):
        self.enable()
        res = self.cached(self.user_a, IBAN_OK)
        self.assertEqual(res.status_code, 200)
        self.assertIsNone(res.json()['result'])
        self.lookup(self.user_a, IBAN_OK)
        before_calls = IntegrationCall.objects.count()
        before_transport = self.endpoint_calls('/v1/ibans')
        body = self.cached(self.user_a, IBAN_OK, expected_name='کاربر آزمایشی').json()['result']
        self.assertTrue(body['from_cache'])
        self.assertEqual(body['compare'], 'match')
        self.assertEqual(IntegrationCall.objects.count(), before_calls)
        self.assertEqual(self.endpoint_calls('/v1/ibans'), before_transport)

    def test_cached_endpoint_permissions_and_disabled(self):
        self.enable()
        self.lookup(self.user_a, IBAN_OK)
        self.assertEqual(self.cached(self.user_b, IBAN_OK).status_code, 403)
        self.assertEqual(self.cached(self.outsider, IBAN_OK).status_code, 403)
        self.assertEqual(self.cached(self.user_a, IBAN_OK, kind='x').status_code, 400)
        update_config(self.config, {'enabled': False}, self.admin)
        self.assertIsNone(self.cached(self.user_a, IBAN_OK).json()['result'])

    def test_refresh_forces_new_call(self):
        self.enable()
        self.lookup(self.user_a, IBAN_OK)
        before = self.endpoint_calls('/v1/ibans')
        res = self.lookup(self.user_a, IBAN_OK, refresh=True)
        self.assertEqual(res.status_code, 200)
        self.assertFalse(res.json()['from_cache'])
        self.assertEqual(self.endpoint_calls('/v1/ibans'), before + 1)

    def test_card_lookup_creates_derived_iban(self):
        self.enable_paid()
        res = self.lookup(self.user_a, CARD_OK, kind='card')
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        self.assertEqual(body['card_type'], 'DEBIT')
        derived = BankInquiryResult.objects.get(kind='iban', value=body['iban'])
        self.assertEqual(derived.source, 'derived')
        card_call = IntegrationCall.objects.get(kind='card')
        self.assertEqual((card_call.outcome, card_call.charged, card_call.price_rials), ('success', True, 6000))
        before = self.endpoint_calls('/v1/ibans')
        again = self.lookup(self.user_a, body['iban'])
        self.assertTrue(again.json()['from_cache'])
        self.assertEqual(self.endpoint_calls('/v1/ibans'), before)

    def test_daily_cap_and_cached_calls_do_not_count(self):
        self.enable_paid(daily_cap=1)
        self.assertEqual(self.lookup(self.user_a, IBAN_OK).status_code, 200)
        cached = self.lookup(self.user_a, IBAN_OK)
        self.assertEqual(cached.status_code, 200)
        self.assertTrue(cached.json()['from_cache'])
        res = self.lookup(self.user_a, IBAN_OK_2)
        self.assertEqual(res.status_code, 429)
        self.assertEqual(res.json()['detail'], 'سقف روزانهٔ استعلام برنامه پر شده')
        self.assertEqual(IntegrationCall.objects.filter(charged=True).count(), 1)
        self.assertEqual(IntegrationCall.objects.filter(outcome='limit').count(), 1)

    def test_user_daily_cap(self):
        self.enable_paid(user_daily_cap=1)
        self.assertEqual(self.lookup(self.user_a, IBAN_OK).status_code, 200)
        res = self.lookup(self.user_a, IBAN_OK_2)
        self.assertEqual(res.status_code, 429)
        self.assertEqual(res.json()['detail'], 'سقف روزانهٔ استعلام شما پر شده')
        self.assertEqual(self.lookup(self.user_b, IBAN_OK_2, company=self.company_b).status_code, 200)

    def test_not_found_is_logged_and_not_stored(self):
        self.enable_paid()
        res = self.lookup(self.user_a, IBAN_NOT_FOUND)
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.json()['code'], 'iban.not_found')
        self.assertFalse(BankInquiryResult.objects.exists())
        call = IntegrationCall.objects.get()
        self.assertEqual((call.outcome, call.charged, call.error_code), ('not_found', False, 'iban.not_found'))

    def test_timeout_is_logged_once_without_retry(self):
        self.transport.timeout_paths = {'/v1/ibans'}
        self.enable_paid()
        res = self.lookup(self.user_a, IBAN_OK)
        self.assertEqual(res.status_code, 502)
        self.assertEqual(res.json()['category'], 'timeout')
        self.assertEqual(self.endpoint_calls('/v1/ibans'), 1)
        call = IntegrationCall.objects.get()
        self.assertEqual((call.outcome, call.charged), ('timeout', False))
        self.assertFalse(BankInquiryResult.objects.exists())

    def test_invalid_values_rejected(self):
        self.enable()
        res = self.lookup(self.user_a, IBAN_OK[:-1] + ('1' if IBAN_OK[-1] != '1' else '2'))
        self.assertEqual((res.status_code, res.json()['detail']), (400, 'شبا نامعتبر است'))
        res = self.lookup(self.user_a, CARD_OK[:-1] + str((int(CARD_OK[-1]) + 1) % 10), kind='card')
        self.assertEqual((res.status_code, res.json()['detail']), (400, 'شماره کارت اشتباه است'))
        self.assertEqual(self.lookup(self.user_a, IBAN_OK, kind='deposit').status_code, 400)
        self.assertFalse(IntegrationCall.objects.exists())

    def test_fake_row_ignored_when_fake_mode_off(self):
        self.enable()
        self.lookup(self.user_a, IBAN_OK)
        self.enable_paid()
        res = self.lookup(self.user_a, IBAN_OK)
        self.assertEqual(res.status_code, 200)
        self.assertFalse(res.json()['from_cache'])
        self.assertFalse(res.json()['fake'])
        self.assertEqual(BankInquiryResult.objects.get(kind='iban', value=IBAN_OK).source, 'jibit')

    def test_match_national_code(self):
        self.enable()
        url = '/api/integrations/jibit/match-national-code/'
        body = {'iban': IBAN_OK, 'national_code': '0012345678', 'birth_date': '1370/01/01',
                'company_id': self.company_a.id}
        self.assertEqual(self.client_for(self.user_b).post(url, body, format='json').status_code, 403)
        first = self.client_for(self.user_a).post(url, body, format='json')
        self.assertEqual(first.status_code, 200, first.content)
        self.assertEqual((first.json()['matched'], first.json()['from_cache']), (True, False))
        second = self.client_for(self.user_a).post(url, body, format='json')
        self.assertTrue(second.json()['from_cache'])


class AcknowledgeAndCallsTests(IntegrationsTestBase):
    URL = '/api/integrations/jibit/acknowledge/'

    def test_acknowledge_writes_audit(self):
        res = self.client_for(self.user_a).post(self.URL, {
            'entity_type': 'integ_test_entity', 'entity_id': 1, 'warnings': ['نام جور نیست'], 'note': 'تأیید شد',
        }, format='json')
        self.assertEqual(res.status_code, 200, res.content)
        log = AuditLog.objects.get(module='integrations', action='bank_warning_accepted')
        self.assertEqual((log.target_model, log.target_object_id, log.company_id),
                         ('integ_test_entity', '1', self.company_a.id))
        self.assertEqual(log.details['warnings'], ['نام جور نیست'])

    def test_acknowledge_rejects_other_company_and_unknown(self):
        client = self.client_for(self.user_a)
        res = client.post(self.URL, {'entity_type': 'integ_test_entity', 'entity_id': 2, 'warnings': []},
                          format='json')
        self.assertEqual(res.status_code, 403)
        res = client.post(self.URL, {'entity_type': 'integ_test_entity', 'entity_id': 99, 'warnings': []},
                          format='json')
        self.assertEqual(res.status_code, 404)
        res = client.post(self.URL, {'entity_type': 'no_such_kind', 'entity_id': 1}, format='json')
        self.assertEqual(res.status_code, 404)
        self.assertFalse(AuditLog.objects.filter(action='bank_warning_accepted').exists())

    def test_calls_list_masks_values_and_filters(self):
        self.enable()
        self.lookup(self.user_a, IBAN_OK)
        IntegrationCall.objects.create(provider='other', kind='x', value='ABCDEFGH', outcome='error')
        client = self.client_for(self.admin)
        res = client.get('/api/integrations/admin/calls/', {'provider': 'jibit'})
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body['count'], 1)
        item = body['results'][0]
        self.assertEqual(item['value'], '*' * (len(IBAN_OK) - 4) + IBAN_OK[-4:])
        self.assertNotIn(IBAN_OK, res.content.decode('utf-8'))
        self.assertEqual(item['company_id'], self.company_a.id)
        all_calls = client.get('/api/integrations/admin/calls/', {'page_size': 500, 'ordering': '-duration_ms'})
        self.assertEqual(all_calls.json()['count'], 2)
        self.assertEqual(client.get('/api/integrations/admin/calls/', {'date_from': 'bad'}).status_code, 400)
        self.assertEqual(client.get('/api/integrations/admin/calls/', {'company': self.company_b.id})
                         .json()['count'], 0)
