"""Tests for Kavenegar services: credentials, masking, call recording, and send_lookup."""
from __future__ import annotations

from unittest import mock

from django.test import TestCase

from integrations.config import get_config
from integrations.crypto import encrypt_json
from integrations.models import IntegrationCall

from .. import client
from ..client import BASE_URL, KavenegarError
from ..services import (
    KavenegarNotConfigured,
    credentials,
    mask_mobile,
    record_call,
    send_lookup,
    service_url,
)
from .test_client import FakeTransport

API_KEY = '4F6A2B7C3D8E9F0A1B2C3D4E5F6A7B8C9D0E1F2A3B4C5D6E7F8A9B0C1D2E3F4A'
MOBILE = '09123454567'


def _configure(template='otp-template', enabled=True, api_key=API_KEY, daily_cap=100, fake_mode=False):
    config = get_config('kavenegar')
    values = {k: v for k, v in (('api_key', api_key), ('template', template)) if v}
    config.secrets = encrypt_json(values)
    config.enabled = enabled
    config.daily_cap = daily_cap
    config.fake_mode = fake_mode
    config.save()
    return config


class KavenegarServicesTests(TestCase):
    def test_mask_mobile(self):
        self.assertEqual(mask_mobile('09123454567'), '0912***4567')
        self.assertEqual(mask_mobile(' 09171234567 '), '0917***4567')
        self.assertEqual(mask_mobile('1234567'), '***')
        self.assertEqual(mask_mobile(''), '***')

    def test_credentials_and_service_url(self):
        config = _configure(api_key=API_KEY, template='otp_1')
        self.assertEqual(credentials(config), (API_KEY, 'otp_1'))
        self.assertEqual(service_url(config), BASE_URL)

        for bad_key, bad_tpl in (
            ('', 'otp_1'),
            ('short', 'otp_1'),
            ('has space ' + 'a' * 20, 'otp_1'),
            (API_KEY, ''),
            (API_KEY, 'bad name'),
        ):
            config = _configure(api_key=bad_key, template=bad_tpl)
            self.assertEqual(credentials(config), ('', ''))

    def test_record_call_masks_mobile_and_marks_charged_only_on_success(self):
        record_call(MOBILE, 'success', kind='login_otp')
        record_call(MOBILE, 'error', 'KAVENEGAR_418', kind='login_otp')

        ok_row = IntegrationCall.objects.get(outcome='success')
        err_row = IntegrationCall.objects.get(outcome='error')
        self.assertEqual((ok_row.provider, ok_row.kind, ok_row.value, ok_row.charged),
                         ('kavenegar', 'login_otp', '0912***4567', True))
        self.assertEqual((err_row.provider, err_row.kind, err_row.value, err_row.charged, err_row.error_code),
                         ('kavenegar', 'login_otp', '0912***4567', False, 'KAVENEGAR_418'))

    def test_send_lookup_rejects_disabled_fake_and_bad_credentials(self):
        fake = FakeTransport()

        # Disabled by default
        with self.assertRaises(KavenegarNotConfigured) as ctx:
            send_lookup(MOBILE, '123456', transport=fake)
        self.assertEqual(ctx.exception.code, 'DISABLED')

        _configure(fake_mode=True)
        with self.assertRaises(KavenegarNotConfigured) as ctx:
            send_lookup(MOBILE, '123456', transport=fake)
        self.assertEqual(ctx.exception.code, 'FAKE_MODE')

        for kwargs in (
            {'api_key': '', 'template': 'otp-tpl'},
            {'api_key': 'bad', 'template': 'otp-tpl'},
            {'api_key': API_KEY, 'template': ''},
            {'api_key': API_KEY, 'template': 'bad template'},
        ):
            _configure(**kwargs)
            with self.assertRaises(KavenegarNotConfigured) as ctx:
                send_lookup(MOBILE, '123456', transport=fake)
            self.assertEqual(ctx.exception.code, 'NOT_CONFIGURED')

        _configure(template='otp-tpl')
        with self.assertRaises(KavenegarNotConfigured) as ctx:
            send_lookup(MOBILE, '123456', template='bad template', transport=fake)
        self.assertEqual(ctx.exception.code, 'NOT_CONFIGURED')
        self.assertEqual(fake.calls, [])
        self.assertFalse(IntegrationCall.objects.exists())

    def test_send_lookup_success_records_call_without_leaking_secrets(self):
        _configure(template='default-tpl')
        fake = FakeTransport()

        send_lookup(MOBILE, '654321', transport=fake)
        send_lookup(MOBILE, '111222', template='custom-tpl', kind='alert', transport=fake)

        self.assertEqual(len(fake.calls), 2)
        self.assertEqual(fake.calls[0], (API_KEY, 'verify/lookup', {
            'receptor': MOBILE, 'template': 'default-tpl', 'token': '654321',
        }))
        self.assertEqual(fake.calls[1], (API_KEY, 'verify/lookup', {
            'receptor': MOBILE, 'template': 'custom-tpl', 'token': '111222',
        }))

        calls = list(IntegrationCall.objects.filter(provider='kavenegar').order_by('id'))
        self.assertEqual(len(calls), 2)
        self.assertEqual((calls[0].kind, calls[0].value, calls[0].outcome, calls[0].charged),
                         ('sms', '0912***4567', 'success', True))
        self.assertEqual((calls[1].kind, calls[1].value, calls[1].outcome, calls[1].charged),
                         ('alert', '0912***4567', 'success', True))
        for call in calls:
            joined = f'{call.value}{call.error_code}{call.track_id}{call.kind}'
            for secret in (API_KEY, 'default-tpl', 'custom-tpl', '654321', '111222', MOBILE):
                self.assertNotIn(secret, joined)

    def test_send_lookup_daily_cap_counts_only_charged_calls(self):
        _configure(daily_cap=2)
        fake_err = FakeTransport(status=418)
        with self.assertRaises(KavenegarError):
            send_lookup('09120000001', '111111', transport=fake_err)

        fake = FakeTransport()
        send_lookup('09120000002', '222222', transport=fake)
        send_lookup('09120000003', '333333', transport=fake)

        with self.assertRaises(KavenegarNotConfigured) as ctx:
            send_lookup('09120000004', '444444', transport=fake)
        self.assertEqual(ctx.exception.code, 'DAILY_CAP')
        self.assertEqual(len(fake.calls), 2)

    def test_send_lookup_provider_errors_recorded_and_reraised(self):
        _configure()
        for idx, (status, err, expected) in enumerate((
            (418, None, 'KAVENEGAR_418'),
            (424, None, 'KAVENEGAR_424'),
            (200, 'NETWORK_ERROR', 'NETWORK_ERROR'),
            (200, 'BAD_RESPONSE', 'BAD_RESPONSE'),
        )):
            mobile = f'0912000000{idx}'
            with self.subTest(expected=expected):
                with self.assertRaises(KavenegarError) as ctx:
                    send_lookup(mobile, '987654', kind='otp', transport=FakeTransport(status=status, error=err))
                self.assertEqual(ctx.exception.code, expected)
                row = IntegrationCall.objects.get(provider='kavenegar', value=f'0912***000{idx}')
                self.assertEqual((row.outcome, row.error_code, row.charged, row.kind),
                                 ('error', expected, False, 'otp'))

    def test_send_lookup_bad_service_url_records_config_error(self):
        _configure()
        with mock.patch.object(client, 'get_transport', side_effect=ValueError('https only')):
            with self.assertRaises(KavenegarError) as ctx:
                send_lookup(MOBILE, '123456', kind='otp')
        self.assertEqual(ctx.exception.code, 'CONFIG')
        row = IntegrationCall.objects.get(provider='kavenegar')
        self.assertEqual((row.outcome, row.error_code, row.charged, row.kind),
                         ('error', 'CONFIG', False, 'otp'))

    def test_send_lookup_refuses_real_transport_in_tests(self):
        _configure()
        with self.assertRaises(RuntimeError):
            send_lookup(MOBILE, '123456')
