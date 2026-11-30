"""Tests for Kavenegar ProviderSpec registration, settings API, and test-connection."""
from __future__ import annotations

import json
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import AuditLog
from integrations import registry
from integrations.config import get_config, get_secrets
from integrations.crypto import encrypt_json
from integrations.models import IntegrationConfig

from .. import client
from ..services import validate_base
from ..spec import SPEC
from .test_client import FakeTransport

API_KEY = '4F6A2B7C3D8E9F0A1B2C3D4E5F6A7B8C9D0E1F2A3B4C5D6E7F8A9B0C1D2E3F4A'


def _configure(template='tpl-login', active=True, api_key=API_KEY, daily_cap=100, fake_mode=False):
    config = get_config('kavenegar')
    values = {k: v for k, v in (('api_key', api_key), ('template', template)) if v}
    config.secrets = encrypt_json(values)
    config.enabled = active
    config.daily_cap = daily_cap
    config.fake_mode = fake_mode
    config.save()
    return config


class KavenegarSpecTests(TestCase):
    SETTINGS = '/api/integrations/admin/kavenegar/settings/'
    TEST = '/api/integrations/admin/kavenegar/test-connection/'

    def setUp(self):
        cache.clear()
        User = get_user_model()
        self.admin = User.objects.create_superuser(username='kav_admin', password='x-Pass-123', email='k@x.test')
        self.staff = User.objects.create_user(username='kav_staff', password='x-Pass-123')

    def _api(self, user):
        api_client = APIClient()
        api_client.force_authenticate(user=user)
        return api_client

    def test_spec_registered_with_expected_metadata(self):
        registered = registry.get('kavenegar')
        self.assertIs(registered, SPEC)
        self.assertEqual(SPEC.code, 'kavenegar')
        self.assertEqual(SPEC.label_fa, 'کاوه‌نگار')
        self.assertEqual(SPEC.description_fa, 'ارسال پیامک با الگو (مثل کد یک‌بارمصرف)')
        self.assertEqual(SPEC.base_labels, {'ir': 'ایران'})
        self.assertEqual(SPEC.default_bases, {'ir': 'https://api.kavenegar.com/v1'})
        self.assertEqual(SPEC.secret_fields, (('api_key', 'کلید API'), ('template', 'نام الگوی پیامک')))
        codes = [p.code for p in registry.all_providers()]
        self.assertIn('jibit', codes)
        self.assertIn('kavenegar', codes)

    def test_validate_base_accepts_only_official_url(self):
        self.assertEqual(validate_base('https://api.kavenegar.com/v1'), 'https://api.kavenegar.com/v1')
        self.assertEqual(validate_base('  https://api.kavenegar.com/v1/  '), 'https://api.kavenegar.com/v1')
        for bad in (
            'http://api.kavenegar.com/v1',
            'https://evil.example/v1',
            'https://api.kavenegar.com.evil/v1',
            'https://api.kavenegar.com:8443/v1',
            'https://user:pass@api.kavenegar.com/v1',
            'https://api.kavenegar.com/v1?x=1',
            'https://api.kavenegar.com/v2',
            '',
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    validate_base(bad)

    def test_listed_and_only_platform_admin(self):
        res = self._api(self.admin).get('/api/integrations/admin/providers/')
        self.assertEqual(res.status_code, 200)
        codes = [p['code'] for p in res.data['results']]
        self.assertIn('kavenegar', codes)

        self.assertEqual(self._api(self.staff).get(self.SETTINGS).status_code, 403)
        self.assertEqual(self._api(self.staff).post(self.SETTINGS, {'enabled': True}, format='json').status_code, 403)
        self.assertEqual(APIClient().get(self.SETTINGS).status_code, 401)

    def test_values_encrypted_never_returned_and_audited(self):
        api = self._api(self.admin)
        res = api.post(
            self.SETTINGS,
            {'enabled': True, 'secrets': {'api_key': API_KEY, 'template': 'tpl-login'}},
            format='json',
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data['secrets'], {'api_key': True, 'template': True})
        body_text = res.content.decode('utf-8')
        self.assertNotIn(API_KEY, body_text)
        self.assertNotIn('tpl-login', body_text)

        config = IntegrationConfig.objects.get(code='kavenegar')
        self.assertNotIn(API_KEY, config.secrets)
        self.assertEqual(get_secrets(config), {'api_key': API_KEY, 'template': 'tpl-login'})

        log = AuditLog.objects.filter(module='integrations', target_model='IntegrationConfig').latest('pk')
        audit_text = json.dumps([log.before_state, log.after_state, log.details], ensure_ascii=False, default=str)
        self.assertNotIn(API_KEY, audit_text)
        self.assertNotIn('tpl-login', audit_text)

    def test_other_service_address_refused(self):
        api = self._api(self.admin)
        for url in ('https://evil.example/v1', 'http://api.kavenegar.com/v1', 'https://api.kavenegar.com.evil/v1'):
            res = api.post(self.SETTINGS, {'bases': {'ir': url}}, format='json')
            self.assertEqual(res.status_code, 400, url)
        self.assertEqual(IntegrationConfig.objects.get(code='kavenegar').bases, {})

    def test_connection_reads_credit_without_sms(self):
        api = self._api(self.admin)
        res = api.post(self.TEST, {}, format='json')
        self.assertFalse(res.data['ok'])

        _configure()
        fake = FakeTransport()
        with mock.patch.object(client, 'get_transport', return_value=fake):
            res = api.post(self.TEST, {}, format='json')
        self.assertTrue(res.data['ok'], res.data)
        self.assertIn('1,500,000', res.data['message'])
        self.assertEqual([method for _k, method, _p in fake.calls], ['account/info'])
        self.assertNotIn(API_KEY, res.content.decode('utf-8'))

        fake_err = FakeTransport(status=403)
        with mock.patch.object(client, 'get_transport', return_value=fake_err):
            res = api.post(self.TEST, {}, format='json')
        self.assertFalse(res.data['ok'])
        self.assertIn('KAVENEGAR_403', res.data['message'])
        self.assertNotIn(API_KEY, res.content.decode('utf-8'))

        _configure(fake_mode=True)
        self.assertFalse(api.post(self.TEST, {}, format='json').data['ok'])

    def test_preview_test_connection_does_not_save_config(self):
        api = self._api(self.admin)
        fake = FakeTransport()
        with mock.patch.object(client, 'get_transport', return_value=fake):
            res = api.post(
                self.TEST,
                {'secrets': {'api_key': API_KEY, 'template': 'tpl-login'}},
                format='json',
            )
        self.assertTrue(res.data['ok'], res.data)
        self.assertTrue(res.data['preview'])
        config = IntegrationConfig.objects.get(code='kavenegar')
        self.assertEqual(get_secrets(config), {})
        self.assertIsNone(config.last_test_at)

    def test_real_transport_refused_for_connection_test(self):
        _configure()
        with self.assertRaises(RuntimeError):
            self._api(self.admin).post(self.TEST, {}, format='json')
