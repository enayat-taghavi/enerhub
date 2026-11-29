"""Unit tests for FakeTransport and build_iban helper."""

from __future__ import annotations

import unittest

from ..client import DEFAULT_BASES, InMemoryTokenStore, JibitClient
from ..errors import JibitError
from ..fake import FakeTransport, build_iban
from ..names import display_name


class FakeTransportTests(unittest.TestCase):
    def test_build_iban_passes_iso_mod_97(self) -> None:
        for deposit in ('101234567', '1', '987654321012'):
            iban = build_iban('018', deposit)
            self.assertTrue(iban.startswith('IR'))
            self.assertEqual(len(iban), 26)
            self.assertEqual(iban[4:7], '018')
            rearranged = iban[4:] + '1827' + iban[2:4]
            self.assertEqual(int(rearranged) % 97, 1)

    def test_fake_iban_not_found_when_ending_in_zero(self) -> None:
        fake = FakeTransport()
        client = JibitClient(DEFAULT_BASES['io'], 'k', 's', token_store=InMemoryTokenStore(), transport=fake)
        with self.assertRaises(JibitError) as ctx:
            client.iban('IR123456789012345678901230')
        self.assertEqual(ctx.exception.code, 'iban.not_found')
        self.assertEqual(ctx.exception.category, 'not_found')

    def test_fake_iban_success_has_half_spaces_cleaned_by_display_name(self) -> None:
        fake = FakeTransport()
        client = JibitClient(DEFAULT_BASES['io'], 'k', 's', token_store=InMemoryTokenStore(), transport=fake)
        res = client.iban('IR120180000000000123456789')
        owner = res['owners'][0]
        self.assertIn('\u200c', owner['first_name'])
        self.assertEqual(display_name(owner['first_name'], owner['last_name']), 'کاربر آزمایشی')

    def test_fake_card_ending_00_is_invalid_and_valid_builds_mod97_iban(self) -> None:
        fake = FakeTransport()
        client = JibitClient(DEFAULT_BASES['io'], 'k', 's', token_store=InMemoryTokenStore(), transport=fake)

        with self.assertRaises(JibitError) as ctx:
            client.card_to_iban('6273531012345600')
        self.assertEqual(ctx.exception.code, 'card.not_valid')
        self.assertEqual(ctx.exception.category, 'invalid')

        res = client.card_to_iban('6273539876543211')
        self.assertEqual(res['deposit_number'], '987654321')
        self.assertEqual(res['iban'], build_iban('018', '987654321'))
        rearranged = res['iban'][4:] + '1827' + res['iban'][2:4]
        self.assertEqual(int(rearranged) % 97, 1)

    def test_fake_wrong_api_key_returns_invalid_credentials(self) -> None:
        fake = FakeTransport()
        client = JibitClient(DEFAULT_BASES['ir'], 'wrong', 'sec', token_store=InMemoryTokenStore(), transport=fake)
        with self.assertRaises(JibitError) as ctx:
            client.test_connection()
        self.assertEqual(ctx.exception.code, 'invalid.credentials')
        self.assertEqual(ctx.exception.category, 'auth')

    def test_fake_calls_record_method_path_and_headers(self) -> None:
        fake = FakeTransport()
        client = JibitClient(DEFAULT_BASES['io'], 'k', 's', token_store=InMemoryTokenStore(), transport=fake)
        client.balances()
        self.assertEqual(len(fake.calls), 2)
        for method, path, headers in fake.calls:
            self.assertIn(method, ('GET', 'POST'))
            self.assertTrue(path.startswith('/v1/'))
            self.assertIn('X-TRACK-ID', headers)

    def test_fake_daily_report_rejects_gregorian_and_invalid_dates(self) -> None:
        fake = FakeTransport()
        client = JibitClient(DEFAULT_BASES['io'], 'k', 's', token_store=InMemoryTokenStore(), transport=fake)

        ok = client.daily_report('050905')
        self.assertEqual(
            ok['services'],
            [{'service': 'CARD_TO_IBAN', 'persian_name': 'تبدیل کارت به شبا', 'count': 1}],
        )

        for bad_ymd in ('261129', '14050908', '051301', ''):
            with self.subTest(ymd=bad_ymd):
                with self.assertRaises(JibitError) as ctx:
                    client.daily_report(bad_ymd)
                self.assertEqual(ctx.exception.code, 'yearMonthDay.not_valid')
                self.assertEqual(ctx.exception.category, 'invalid')
