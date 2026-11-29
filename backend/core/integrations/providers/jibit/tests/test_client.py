"""Unit tests for JibitClient, base URL validation, auth flows, and error mapping."""

from __future__ import annotations

import unittest
from urllib.parse import parse_qs, urlsplit

from ..client import DEFAULT_BASES, DEFAULT_TIMEOUT, InMemoryTokenStore, JibitClient, validate_base_url
from ..errors import ERROR_MESSAGES, JibitError
from ..fake import FakeTransport


class BaseUrlValidationTests(unittest.TestCase):
    def test_accepts_default_bases_and_jibit_subdomains_with_trailing_slash(self) -> None:
        self.assertEqual(validate_base_url(DEFAULT_BASES['ir']), 'https://napi.jibit.ir/ide')
        self.assertEqual(validate_base_url(DEFAULT_BASES['io']), 'https://napi.jibit.io/ide')
        self.assertEqual(validate_base_url('  https://x.jibit.io/ide/  '), 'https://x.jibit.io/ide')
        self.assertEqual(validate_base_url('https://jibit.io/ide'), 'https://jibit.io/ide')
        self.assertEqual(validate_base_url('https://napi.jibit.ir:443/ide'), 'https://napi.jibit.ir:443/ide')

    def test_rejects_disallowed_urls(self) -> None:
        invalid_urls = [
            'http://napi.jibit.ir/ide',
            'https://evil.com/ide',
            'https://napi.jibit.io.evil.com/ide',
            'https://eviljibit.io/ide',
            'https://user:pass@napi.jibit.io/ide',
            'https://napi.jibit.io/ide?foo=bar',
            'https://napi.jibit.io/ide?',
            'https://napi.jibit.io/ide#section',
            'https://napi.jibit.io:8443/ide',
            '',
        ]
        for url in invalid_urls:
            with self.subTest(url=url):
                with self.assertRaises(ValueError) as ctx:
                    validate_base_url(url)
                self.assertEqual(str(ctx.exception), 'آدرس جیبیت مجاز نیست')

    def test_constructor_validates_base_url(self) -> None:
        with self.assertRaises(ValueError):
            JibitClient('https://evil.com/ide', 'k', 's', token_store=InMemoryTokenStore(), transport=FakeTransport())


class JibitClientAuthAndRequestsTests(unittest.TestCase):
    def test_token_generate_and_reuse_across_calls(self) -> None:
        fake = FakeTransport()
        store = InMemoryTokenStore()
        client = JibitClient(DEFAULT_BASES['io'], 'key-1', 'sec-1', token_store=store, transport=fake)

        bal = client.balances()
        iban_res = client.iban('IR123456789012345678901234')

        self.assertEqual([c[1] for c in fake.calls], ['/v1/tokens/generate', '/v1/balances', '/v1/ibans'])
        self.assertEqual(store.get(), {'accessToken': 'fake-access-token', 'refreshToken': 'fake-refresh-token'})
        self.assertEqual(len(bal['balances']), 2)
        self.assertEqual(bal['balances'][1], {'type': 'WAW', 'currency': 'IRR', 'amount': 10000000})
        self.assertEqual(iban_res['status'], 'ACTIVE')
        self.assertIn('track_id', bal)
        self.assertIn('raw', bal)

    def test_test_connection_generates_token_only(self) -> None:
        fake = FakeTransport()
        store = InMemoryTokenStore()
        client = JibitClient(DEFAULT_BASES['ir'], 'key-1', 'sec-1', token_store=store, transport=fake)

        res = client.test_connection()
        self.assertTrue(res['ok'])
        self.assertEqual(len(res['track_id']), 32)
        self.assertIn('accessToken', res['raw'])
        self.assertEqual([c[1] for c in fake.calls], ['/v1/tokens/generate'])

    def test_401_triggers_refresh_and_repeats_call_once(self) -> None:
        fake = FakeTransport(expire_first_call=True)
        store = InMemoryTokenStore()
        store.set({'accessToken': 'stale-access', 'refreshToken': 'valid-refresh'})
        client = JibitClient(DEFAULT_BASES['io'], 'key-1', 'sec-1', token_store=store, transport=fake)

        res = client.iban('IR123456789012345678901234')
        self.assertEqual(res['status'], 'ACTIVE')
        self.assertEqual(
            [c[1] for c in fake.calls],
            ['/v1/ibans', '/v1/tokens/refresh', '/v1/ibans'],
        )
        self.assertEqual(fake.calls[0][2]['Authorization'], 'Bearer stale-access')
        self.assertEqual(fake.calls[2][2]['Authorization'], 'Bearer fake-access-token-refreshed')

    def test_refresh_failure_falls_back_to_generate_once_and_repeats(self) -> None:
        calls: list[tuple[str, str, dict]] = []

        def transport(method, url, headers, json_body, timeout):
            path = urlsplit(url).path.removeprefix('/ide')
            calls.append((method, path, dict(headers)))
            if path == '/v1/balances':
                if headers.get('Authorization') == 'Bearer fresh-access':
                    return 200, {'balances': [{'balanceType': 'WLT', 'currency': 'IRR', 'amount': 500}]}
                return 401, {'code': 'token.expired'}
            if path == '/v1/tokens/refresh':
                return 400, {'code': 'invalid.credentials'}
            if path == '/v1/tokens/generate':
                return 200, {'accessToken': 'fresh-access', 'refreshToken': 'fresh-refresh'}
            return 500, {}

        store = InMemoryTokenStore()
        store.set({'accessToken': 'old-access', 'refreshToken': 'old-refresh'})
        client = JibitClient(DEFAULT_BASES['ir'], 'key', 'sec', token_store=store, transport=transport)

        res = client.balances()
        self.assertEqual(res['balances'][0]['amount'], 500)
        self.assertEqual(
            [c[1] for c in calls],
            ['/v1/balances', '/v1/tokens/refresh', '/v1/tokens/generate', '/v1/balances'],
        )

    def test_403_forbidden_retries_once_and_does_not_loop(self) -> None:
        calls: list[str] = []

        def transport(method, url, headers, json_body, timeout):
            path = urlsplit(url).path.removeprefix('/ide')
            calls.append(path)
            if path == '/v1/tokens/refresh':
                return 200, {'accessToken': 'new-access', 'refreshToken': 'new-refresh'}
            return 403, {'code': 'forbidden'}

        store = InMemoryTokenStore()
        store.set({'accessToken': 'old-access', 'refreshToken': 'old-refresh'})
        client = JibitClient(DEFAULT_BASES['ir'], 'key', 'sec', token_store=store, transport=transport)

        with self.assertRaises(JibitError) as ctx:
            client.balances()
        self.assertEqual(ctx.exception.category, 'forbidden')
        self.assertEqual(ctx.exception.status, 403)
        self.assertEqual(calls, ['/v1/balances', '/v1/tokens/refresh', '/v1/balances'])

    def test_timeout_raises_charged_unknown_and_never_retries(self) -> None:
        fake = FakeTransport(timeout_paths={'/v1/ibans'})
        store = InMemoryTokenStore()
        store.set({'accessToken': 'tok', 'refreshToken': 'ref'})
        client = JibitClient(DEFAULT_BASES['io'], 'key', 'sec', token_store=store, transport=fake)

        with self.assertRaises(JibitError) as ctx:
            client.iban('IR123456789012345678901234')

        err = ctx.exception
        self.assertEqual(err.code, 'timeout')
        self.assertEqual(err.category, 'timeout')
        self.assertTrue(err.charged_unknown)
        self.assertIsNone(err.status)
        self.assertEqual(len(err.track_id), 32)
        self.assertEqual(len(fake.calls), 1)

    def test_network_failure_raises_network_error(self) -> None:
        def transport(method, url, headers, json_body, timeout):
            raise ConnectionError('dns fail')

        store = InMemoryTokenStore()
        store.set({'accessToken': 'tok', 'refreshToken': 'ref'})
        client = JibitClient(DEFAULT_BASES['io'], 'key', 'sec', token_store=store, transport=transport)

        with self.assertRaises(JibitError) as ctx:
            client.balances()

        self.assertEqual(ctx.exception.code, 'network')
        self.assertEqual(ctx.exception.category, 'network')
        self.assertFalse(ctx.exception.charged_unknown)
        self.assertIsNone(ctx.exception.status)

    def test_x_track_id_present_and_unique_on_every_request(self) -> None:
        fake = FakeTransport(expire_first_call=True)
        store = InMemoryTokenStore()
        client = JibitClient(DEFAULT_BASES['io'], 'key', 'sec', token_store=store, transport=fake)

        client.balances()
        client.card_to_iban('6273531012345678')

        track_ids = [headers.get('X-TRACK-ID') for _, _, headers in fake.calls]
        self.assertEqual(len(track_ids), 5)
        for tid in track_ids:
            self.assertIsInstance(tid, str)
            self.assertEqual(len(tid), 32)
            int(tid, 16)
        self.assertEqual(len(set(track_ids)), len(track_ids))

    def test_no_keys_or_tokens_leaked_in_jibit_error_string(self) -> None:
        secret_api = 'SUPER_SECRET_API_KEY_123'
        secret_key = 'SUPER_SECRET_KEY_456'
        secret_access = 'SUPER_SECRET_ACCESS_789'
        secret_refresh = 'SUPER_SECRET_REFRESH_000'

        def check_no_secrets(err: JibitError) -> None:
            text = f'{err!s} {err!r}'
            for secret in (secret_api, secret_key, secret_access, secret_refresh):
                self.assertNotIn(secret, text)

        # Auth failure on token generation
        fake_auth = FakeTransport()
        c_auth = JibitClient(
            DEFAULT_BASES['ir'],
            'wrong',
            secret_key,
            token_store=InMemoryTokenStore(),
            transport=fake_auth,
        )
        with self.assertRaises(JibitError) as ctx1:
            c_auth.test_connection()
        check_no_secrets(ctx1.exception)

        # 401/403 failure after refresh
        def failing_transport(method, url, headers, json_body, timeout):
            return 403, {'code': 'forbidden'}

        store = InMemoryTokenStore()
        store.set({'accessToken': secret_access, 'refreshToken': secret_refresh})
        c_forbidden = JibitClient(
            DEFAULT_BASES['io'],
            secret_api,
            secret_key,
            token_store=store,
            transport=failing_transport,
        )
        with self.assertRaises(JibitError) as ctx2:
            c_forbidden.balances()
        check_no_secrets(ctx2.exception)

        # Timeout
        fake_to = FakeTransport(timeout_paths={'/v1/balances'})
        c_to = JibitClient(DEFAULT_BASES['io'], secret_api, secret_key, token_store=store, transport=fake_to)
        with self.assertRaises(JibitError) as ctx3:
            c_to.balances()
        check_no_secrets(ctx3.exception)

    def test_every_error_mapping_row(self) -> None:
        expected_rows = {
            'iban.not_found': ('not_found', 'شبا پیدا نشد'),
            'iban.owner_not_found': ('not_found', 'صاحب شبا پیدا نشد'),
            'iban.not_valid': ('invalid', 'ورودی نامعتبر است'),
            'card.not_valid': ('invalid', 'کارت نامعتبر است'),
            'card.is_required': ('invalid', 'ورودی نامعتبر است'),
            'iban.is_required': ('invalid', 'ورودی نامعتبر است'),
            'invalid.request_body': ('invalid', 'ورودی نامعتبر است'),
            'parameters.not_acceptable': ('invalid', 'ورودی نامعتبر است'),
            'yearMonthDay.not_valid': ('invalid', 'سال، ماه و روز نامعتبر هستند'),
            'card.registered_as_lost': ('blocked', 'کارت مفقودی ثبت شده'),
            'card.registered_as_stolen': ('blocked', 'کارت سرقتی ثبت شده'),
            'card.is_expired': ('blocked', 'کارت منقضی است'),
            'card.black_listed': ('blocked', 'کارت فعال نیست'),
            'card.not_active': ('blocked', 'کارت فعال نیست'),
            'card.provider_is_not_active': ('blocked', 'کارت فعال نیست'),
            'card.source_bank_is_not_active': ('blocked', 'کارت فعال نیست'),
            'card_type.not_supported': ('invalid', 'این نوع کارت پشتیبانی نمیشود'),
            'conversion.failed': ('unavailable', 'تبدیل کارت ممکن نشد'),
            'daily_limit.reached': ('limit', 'سقف روزانهٔ استعلام پر شده'),
            'providers.not_available': ('unavailable', 'بانک فعلاً جواب نمیدهد'),
            'server.error': ('unavailable', 'بانک فعلاً جواب نمیدهد'),
            'invalid.credentials': ('auth', 'کلید جیبیت درست نیست'),
            'apiKey.length_exceeded': ('auth', 'کلید جیبیت درست نیست'),
            'secretKey.length_exceeded': ('auth', 'کلید جیبیت درست نیست'),
            'apiKey.is_required': ('auth', 'کلید جیبیت درست نیست'),
            'secretKey.is_required': ('auth', 'کلید جیبیت درست نیست'),
            'forbidden': ('forbidden', 'دسترسی جیبیت رد شد؛ آیپی این سرور ثبت نیست، حساب غیرفعال است یا آدرس اشتباه است'),
            'unknown': ('unknown', 'خطای ناشناخته از جیبیت'),
            'timeout': ('timeout', 'جیبیت در زمان مقرر جواب نداد؛ شاید آدرس باید «خارج از کشور» باشد'),
            'network': ('network', 'اتصال به جیبیت برقرار نشد'),
        }
        self.assertEqual(set(ERROR_MESSAGES.keys()), set(expected_rows.keys()))

        store = InMemoryTokenStore()
        store.set({'accessToken': 'tok', 'refreshToken': 'ref'})

        for code, (exp_cat, exp_msg) in expected_rows.items():
            if code in ('timeout', 'network'):
                continue
            with self.subTest(code=code):
                def transport(method, url, headers, json_body, timeout, err_code=code):
                    return 400, {'code': err_code}

                client = JibitClient(DEFAULT_BASES['ir'], 'k', 's', token_store=store, transport=transport)
                with self.assertRaises(JibitError) as ctx:
                    client.iban('IR1234')
                self.assertEqual(ctx.exception.code, code)
                self.assertEqual(ctx.exception.category, exp_cat)
                self.assertEqual(ctx.exception.message_fa, exp_msg)
                self.assertFalse(ctx.exception.charged_unknown)

        # Unmapped code falls back to unknown
        def unmapped_transport(method, url, headers, json_body, timeout):
            return 418, {'code': 'some.unseen_code'}

        client_unmapped = JibitClient(DEFAULT_BASES['ir'], 'k', 's', token_store=store, transport=unmapped_transport)
        with self.assertRaises(JibitError) as ctx_u:
            client_unmapped.iban('IR1234')
        self.assertEqual(ctx_u.exception.code, 'some.unseen_code')
        self.assertEqual(ctx_u.exception.category, 'unknown')
        self.assertEqual(ctx_u.exception.message_fa, 'خطای ناشناخته از جیبیت')

    def test_provider_persian_message_used_for_forbidden_and_unknown(self) -> None:
        store = InMemoryTokenStore()
        store.set({'accessToken': 'tok', 'refreshToken': 'ref'})

        def forbidden_with_msg(method, url, headers, json_body, timeout):
            return 403, {'code': 'forbidden', 'message': 'توکن نامعتبر است یا حساب کاربری شما غیرفعال است'}

        client = JibitClient(DEFAULT_BASES['ir'], 'k', 's', token_store=store, transport=forbidden_with_msg)
        self.assertEqual(client.timeout, DEFAULT_TIMEOUT)
        self.assertEqual(DEFAULT_TIMEOUT, 25)
        with self.assertRaises(JibitError) as ctx:
            client.iban('IR1234')
        self.assertEqual(ctx.exception.category, 'forbidden')
        self.assertEqual(ctx.exception.message_fa, 'توکن نامعتبر است یا حساب کاربری شما غیرفعال است')

        # Non-Persian or HTML provider messages fall back to safe Persian text
        for bad_msg in ('Access denied', '<html>520</html>'):
            with self.subTest(bad_msg=bad_msg):
                def forbidden_unsafe(method, url, headers, json_body, timeout, msg=bad_msg):
                    return 403, {'code': 'forbidden', 'message': msg}

                c_bad = JibitClient(DEFAULT_BASES['ir'], 'k', 's', token_store=store, transport=forbidden_unsafe)
                with self.assertRaises(JibitError) as ctx_bad:
                    c_bad.iban('IR1234')
                self.assertEqual(ctx_bad.exception.message_fa, ERROR_MESSAGES['forbidden'][1])

        def unmapped_persian(method, url, headers, json_body, timeout):
            return 503, {'code': 'some.unseen', 'message': 'سرویس موقتاً در دسترس نیست'}

        c_unmapped = JibitClient(DEFAULT_BASES['ir'], 'k', 's', token_store=store, transport=unmapped_persian)
        with self.assertRaises(JibitError) as ctx_un:
            c_unmapped.iban('IR1234')
        self.assertEqual(ctx_un.exception.category, 'unknown')
        self.assertEqual(ctx_un.exception.message_fa, 'سرویس موقتاً در دسترس نیست')

    def test_card_to_iban_without_card_info_real_shape(self) -> None:
        fake = FakeTransport()
        store = InMemoryTokenStore()
        client = JibitClient(DEFAULT_BASES['io'], 'k', 's', token_store=store, transport=fake)

        res = client.card_to_iban('6273531012345678')
        self.assertEqual(res['card_number'], '6273531012345678')
        self.assertEqual(res['card_type'], 'DEBIT')
        self.assertEqual(res['card_bank'], 'TEJARAT')
        self.assertIsNone(res['card_owner_name'])
        self.assertEqual(res['bank'], 'TEJARAT')
        self.assertEqual(res['deposit_number'], '101234567')
        self.assertEqual(res['status'], 'ACTIVE')
        self.assertEqual(len(res['owners']), 1)
        self.assertNotIn('cardInfo', res['raw'])

    def test_card_to_iban_with_card_info_optional_shape(self) -> None:
        def transport(method, url, headers, json_body, timeout):
            return 200, {
                'number': '6037991122334455',
                'cardInfo': {
                    'bank': 'MELLI',
                    'type': 'CREDIT',
                    'ownerName': 'علی رضایی',
                    'depositNumber': '99887766',
                },
                'ibanInfo': {
                    'bank': 'MELLI',
                    'depositNumber': '99887766',
                    'iban': 'IR000170000000000099887766',
                    'status': 'ACTIVE',
                    'owners': [{'firstName': 'علی', 'lastName': 'رضایی'}],
                },
            }

        store = InMemoryTokenStore()
        store.set({'accessToken': 'tok', 'refreshToken': 'ref'})
        client = JibitClient(DEFAULT_BASES['ir'], 'k', 's', token_store=store, transport=transport)

        res = client.card_to_iban('6037991122334455')
        self.assertEqual(res['card_type'], 'CREDIT')
        self.assertEqual(res['card_bank'], 'MELLI')
        self.assertEqual(res['card_owner_name'], 'علی رضایی')
        self.assertEqual(res['owners'], [{'first_name': 'علی', 'last_name': 'رضایی'}])

    def test_other_client_methods_and_query_encoding(self) -> None:
        seen_urls: list[str] = []
        fake = FakeTransport()

        def recording_transport(method, url, headers, json_body, timeout):
            seen_urls.append(url)
            return fake(method, url, headers, json_body, timeout)

        client = JibitClient(
            DEFAULT_BASES['io'],
            'k',
            's',
            token_store=InMemoryTokenStore(),
            transport=recording_transport,
        )

        dep = client.deposit_to_iban('TEJARAT', '123456')
        self.assertEqual(dep['bank'], 'TEJARAT')
        self.assertEqual(dep['deposit_number'], '123456')
        self.assertIn('raw', dep)

        avail = client.card_iban_availability()
        self.assertEqual(
            avail['banks'],
            [{'bank': 'TEJARAT', 'available': True}, {'bank': 'MELLI', 'available': False}],
        )

        match = client.match_iban_national_code('IR1234', '0011223344', '1370/01/01')
        self.assertTrue(match['matched'])
        matching_url = [u for u in seen_urls if '/v1/services/matching' in u][0]
        qs = parse_qs(urlsplit(matching_url).query)
        self.assertEqual(qs['birthDate'], ['1370/01/01'])
        self.assertEqual(qs['nationalCode'], ['0011223344'])

        daily = client.daily_report('050905')
        self.assertEqual(len(daily['services']), 1)
        self.assertEqual(daily['services'][0]['service'], 'CARD_TO_IBAN')
        self.assertEqual(daily['services'][0]['count'], 1)

    def test_daily_report_parses_real_nested_report_shape_and_invalid_date(self) -> None:
        store = InMemoryTokenStore()
        store.set({'accessToken': 'tok', 'refreshToken': 'ref'})

        def nested_transport(method, url, headers, json_body, timeout):
            return 200, {
                'report': [
                    {
                        'services': [
                            {'service': 'IBAN_INFO', 'persianName': 'استعلام شبا', 'count': 11},
                        ]
                    }
                ]
            }

        client = JibitClient(DEFAULT_BASES['io'], 'k', 's', token_store=store, transport=nested_transport)
        res = client.daily_report('050907')
        self.assertEqual(
            res['services'],
            [{'service': 'IBAN_INFO', 'persian_name': 'استعلام شبا', 'count': 11}],
        )

        def empty_transport(method, url, headers, json_body, timeout):
            return 200, {'report': [{'services': []}]}

        client_empty = JibitClient(DEFAULT_BASES['io'], 'k', 's', token_store=store, transport=empty_transport)
        self.assertEqual(client_empty.daily_report('050908')['services'], [])

        def invalid_date_transport(method, url, headers, json_body, timeout):
            return 400, {'code': 'yearMonthDay.not_valid', 'message': 'سال، ماه و روز نامعتبر هستند'}

        client_bad = JibitClient(DEFAULT_BASES['io'], 'k', 's', token_store=store, transport=invalid_date_transport)
        with self.assertRaises(JibitError) as ctx:
            client_bad.daily_report('261129')
        self.assertEqual(ctx.exception.code, 'yearMonthDay.not_valid')
        self.assertEqual(ctx.exception.category, 'invalid')
        self.assertEqual(ctx.exception.message_fa, 'سال، ماه و روز نامعتبر هستند')
