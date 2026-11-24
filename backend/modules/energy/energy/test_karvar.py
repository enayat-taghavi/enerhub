"""
آزمون‌های اتصال کاروران: یکسان‌سازی، کلاینت و شبیه‌ساز (راهنمای ۱.۰.۷). هیچ تماس شبکه‌ای واقعی ندارد.
"""
from datetime import timedelta
from unittest import mock

from django.test import SimpleTestCase, TestCase, override_settings

from energy.karvar import client as client_mod
from energy.karvar.client import KarvarClient, OutboundLimiter, clear_token_cache
from energy.karvar.errors import ERROR_MESSAGES, KarvarError, message_for
from energy.karvar.normalize import normalize_keyno, normalize_mobile, province_code, province_name
from energy.karvar import simulator as sim_mod
from energy.karvar.simulator import SimulatorTransport

FARS_KEY = '5123456789'       # ده‌رقمی → کد استان ۵ (فارس)
TEHRAN_KEY = '3123456789'     # ده‌رقمی → کد استان ۳ (تهران؛ در شبیه‌ساز مجاز نیست)
OTP = '12345'


class NormalizeTests(SimpleTestCase):
    def test_keyno_persian_digits_and_leading_zeros(self):
        self.assertEqual(normalize_keyno('۰۰۵۱۲۳۴۵۶۷۸۹'), '5123456789')
        self.assertEqual(normalize_keyno(' 23046636640 '), '23046636640')
        self.assertEqual(normalize_keyno(''), '')
        with self.assertRaises(ValueError):
            normalize_keyno('51-23')

    def test_province_code_rule(self):
        self.assertEqual(province_code('5123456789'), 5)       # ده‌رقمی: رقم اول
        self.assertEqual(province_code('23046633640'), 23)     # بقیه: دو رقم اول
        self.assertIsNone(province_code('11123456789'))        # ۱۱ کد استان نیست
        self.assertEqual(province_name('23046633640'), 'اردبیل')

    def test_mobile_formats(self):
        for raw in ('09143513139', '9143513139', '989143513139', '+989143513139', '۰۹۱۴۳۵۱۳۱۳۹'):
            self.assertEqual(normalize_mobile(raw), '09143513139', raw)
        self.assertEqual(normalize_mobile(None), '')
        with self.assertRaises(ValueError):
            normalize_mobile('0214433')

    def test_every_documented_code_has_persian_message(self):
        documented = {
            'TOKEN_MISSING', 'UNAUTHORIZED', 'INVALID_CREDENTIALS', 'KEYNO_REQUIRED', 'INVALID_KEYNO',
            'INVALID_MOBILE_FORMAT', 'INVALID_PROVINCE_CODE', 'PROVINCE_DENIED', 'PENDING_REQUEST_EXISTS',
            'SUBSCRIPTION_NOT_FOUND', 'MOBILE_MISMATCH', 'NO_MOBILE_REGISTERED', 'UPSTREAM_API_ERROR',
            'SMS_SEND_FAILED', 'MISSING_PARAMETERS', 'INVALID_OTP_FORMAT', 'INVALID_OTP', 'OTP_EXPIRED',
            'MAX_ATTEMPTS_EXCEEDED', 'REQUEST_NOT_FOUND', 'REQUEST_STATE_CHANGED', 'RATE_LIMIT_EXCEEDED',
            'RESEND_TOO_SOON', 'RESEND_LIMIT_EXCEEDED', 'INVALID_STATUS', 'NOT_FOUND',
        }
        self.assertFalse(documented - set(ERROR_MESSAGES))
        self.assertIn('دیگری', message_for('ALREADY_ACTIVE', 403))
        self.assertIn('همین شرکت', message_for('ALREADY_ACTIVE', 409))
        self.assertIn('4 فرصت', message_for('INVALID_OTP', 400, remaining_attempts=4))


@override_settings(KARVAR_SIM_PROVINCES=(5,), KARVAR_SIM_OTP=OTP)
class SimulatorFlowTests(TestCase):
    def setUp(self):
        clear_token_cache()
        # آزمون‌های جریان در یک ثانیه بیش از ۵ تأیید می‌فرستند؛ سقف شبیه‌ساز جدا آزموده می‌شود
        patcher = mock.patch.object(sim_mod, 'RATE_PER_SECOND', 1000)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.transport = SimulatorTransport()
        self.client_a = KarvarClient(self.transport, 'karvar_a', 'pw', cache_key='a')
        self.client_b = KarvarClient(self.transport, 'karvar_b', 'pw', cache_key='b')

    def assertCode(self, code, func, *args, status=None, **kwargs):
        with self.assertRaises(KarvarError) as ctx:
            func(*args, **kwargs)
        self.assertEqual(ctx.exception.code, code)
        if status is not None:
            self.assertEqual(ctx.exception.http_status, status)
        return ctx.exception

    # ---------- ورود و توکن ----------
    def test_invalid_credentials(self):
        bad = KarvarClient(self.transport, 'karvar_a', 'invalid', cache_key='bad')
        self.assertCode('INVALID_CREDENTIALS', bad.login, status=401)

    def test_token_reused_then_relogin_after_expiry(self):
        self.client_a.submit_key(FARS_KEY)
        with mock.patch.object(self.transport, '_login', wraps=self.transport._login) as login:
            self.client_a.key_list()
            self.assertEqual(login.call_count, 0)              # توکن حافظه دوباره به کار رفت
            self.transport.expire_tokens()                      # مثل گذشت یک ساعت یا راه‌اندازی دوباره
            self.client_a.key_list()
            self.assertEqual(login.call_count, 1)              # UNAUTHORIZED → یک بار ورود دوباره

    def test_token_missing_and_unknown_path(self):
        self.assertEqual(self.transport.request('POST', 'submit-key', body={'keyno': FARS_KEY})[1]['error'],
                         'TOKEN_MISSING')
        self.assertEqual(self.transport.request('POST', 'unverified-list')[0], 404)

    # ---------- submit-key ----------
    def test_submit_success_returns_details(self):
        details = self.client_a.submit_key('۰' + FARS_KEY)
        self.assertEqual(details['mobile'], '09123456789')
        self.assertEqual(details['cityName'], 'شیراز')

    def test_submit_input_errors(self):
        self.assertCode('KEYNO_REQUIRED', self.client_a.submit_key, '', status=400)
        self.assertCode('INVALID_KEYNO', self.client_a.submit_key, '51a2', status=400)
        self.assertCode('INVALID_MOBILE_FORMAT', self.client_a.submit_key, FARS_KEY, '12345', status=400)
        self.assertCode('INVALID_PROVINCE_CODE', self.client_a.submit_key, '11123456789', status=400)
        self.assertCode('PROVINCE_DENIED', self.client_a.submit_key, TEHRAN_KEY, status=403)

    def test_submit_gas_company_errors(self):
        self.assertCode('SUBSCRIPTION_NOT_FOUND', self.client_a.submit_key, '5123456404', status=404)
        self.assertCode('UPSTREAM_API_ERROR', self.client_a.submit_key, '5123456500', status=500)
        self.assertCode('NO_MOBILE_REGISTERED', self.client_a.submit_key, '5123456000', status=400)
        self.assertCode('MOBILE_MISMATCH', self.client_a.submit_key, FARS_KEY, '09120000000', status=400)
        self.assertCode('SMS_SEND_FAILED', self.client_a.submit_key, '5123456501', status=500)
        # پس از خطای پیامک درخواستی ثبت نشده و تکرار فوری ممکن است (در شبیه‌ساز همان پایان شماره دوباره خطا می‌دهد)
        self.assertFalse(sim_mod.SimulatorTransport._model().objects.filter(keyno='5123456501').exists())

    def test_submit_with_second_registered_mobile(self):
        details = self.client_a.submit_key(FARS_KEY, '9353456789')
        self.assertEqual(details['mobile'], '09353456789')

    def test_uniqueness_rules(self):
        self.client_a.submit_key(FARS_KEY)
        self.assertCode('PENDING_REQUEST_EXISTS', self.client_a.submit_key, FARS_KEY, status=409)
        self.assertCode('PENDING_REQUEST_EXISTS', self.client_b.submit_key, FARS_KEY, status=409)
        self.client_a.verify_otp(FARS_KEY, OTP)
        self.assertCode('ALREADY_ACTIVE', self.client_a.submit_key, FARS_KEY, status=409)
        err = self.assertCode('ALREADY_ACTIVE', self.client_b.submit_key, FARS_KEY, status=403)
        self.assertIn('دیگری', err.message)

    def test_expired_request_allows_new_submit(self):
        self.client_a.submit_key(FARS_KEY)
        later = sim_mod._now() + timedelta(days=3, seconds=1)
        with mock.patch.object(sim_mod, '_now', return_value=later):
            self.assertCode('OTP_EXPIRED', self.client_a.verify_otp, FARS_KEY, OTP, status=400)
            self.assertCode('OTP_EXPIRED', self.client_a.resend_otp, FARS_KEY, status=400)
            self.client_b.submit_key(FARS_KEY)                # کارور دیگر پس از انقضا ثبت می‌کند

    # ---------- verify-otp ----------
    def test_verify_errors_and_attempt_limit(self):
        self.assertCode('MISSING_PARAMETERS', self.client_a.verify_otp, FARS_KEY, '', status=400)
        self.assertCode('REQUEST_NOT_FOUND', self.client_a.verify_otp, FARS_KEY, OTP, status=404)
        self.client_a.submit_key(FARS_KEY)
        self.assertCode('INVALID_OTP_FORMAT', self.client_a.verify_otp, FARS_KEY, '12a45', status=400)
        self.assertCode('MOBILE_MISMATCH', self.client_a.verify_otp, FARS_KEY, OTP, '09353456789', status=400)
        # کارور دیگر روی درخواست این کارور اثری ندارد
        self.assertCode('REQUEST_NOT_FOUND', self.client_b.verify_otp, FARS_KEY, '00000', status=404)
        for remaining in (4, 3, 2, 1):
            err = self.assertCode('INVALID_OTP', self.client_a.verify_otp, FARS_KEY, '00000', status=400)
            self.assertEqual(err.remaining_attempts, remaining)
        self.assertCode('MAX_ATTEMPTS_EXCEEDED', self.client_a.verify_otp, FARS_KEY, '00000', status=403)
        self.assertCode('MAX_ATTEMPTS_EXCEEDED', self.client_a.verify_otp, FARS_KEY, OTP, status=403)
        self.assertCode('MAX_ATTEMPTS_EXCEEDED', self.client_a.resend_otp, FARS_KEY, status=403)
        # پس از ابطال، ثبت دوباره پذیرفته می‌شود و شمارنده از نو است
        self.client_a.submit_key(FARS_KEY)
        self.client_a.verify_otp(FARS_KEY, '۱۲۳۴۵')

    def test_verify_already_active(self):
        self.client_a.submit_key(FARS_KEY)
        self.client_a.verify_otp(FARS_KEY, OTP)
        self.assertCode('ALREADY_ACTIVE', self.client_a.verify_otp, FARS_KEY, OTP, status=409)
        self.assertCode('ALREADY_ACTIVE', self.client_b.verify_otp, FARS_KEY, OTP, status=403)

    # ---------- resend-otp ----------
    def test_resend_gap_and_limit(self):
        self.client_a.submit_key(FARS_KEY)
        err = self.assertCode('RESEND_TOO_SOON', self.client_a.resend_otp, FARS_KEY, status=429)
        self.assertGreater(err.retry_after, 0)
        now = sim_mod._now()
        for i in range(1, 5):
            with mock.patch.object(sim_mod, '_now', return_value=now + timedelta(seconds=121 * i)):
                result = self.client_a.resend_otp(FARS_KEY)
                self.assertEqual(result['remaining_resends'], 4 - i)
                self.assertEqual(result['next_resend_after'], 120)
        with mock.patch.object(sim_mod, '_now', return_value=now + timedelta(seconds=121 * 6)):
            self.assertCode('RESEND_LIMIT_EXCEEDED', self.client_a.resend_otp, FARS_KEY, status=429)

    def test_resend_sms_failure_and_not_found(self):
        self.assertCode('KEYNO_REQUIRED', self.client_a.resend_otp, '', status=400)
        self.assertCode('REQUEST_NOT_FOUND', self.client_a.resend_otp, FARS_KEY, status=404)
        self.client_a.submit_key('5123456502')
        later = sim_mod._now() + timedelta(seconds=121)
        with mock.patch.object(sim_mod, '_now', return_value=later):
            self.assertCode('SMS_SEND_FAILED', self.client_a.resend_otp, '5123456502', status=500)

    @mock.patch.object(sim_mod, 'RATE_PER_SECOND', 5)
    def test_our_limiter_stays_under_karvar_rate(self):
        """با محدودکننده‌ی سمت ما (۴ در ثانیه) هیچ تماسی به سقف ۵ در ثانیه‌ی کاروران نمی‌خورد."""
        limited = KarvarClient(self.transport, 'karvar_a', 'pw', cache_key='lim',
                               limiter=OutboundLimiter(per_second=4, max_wait=5))
        limited.submit_key(FARS_KEY)
        for _ in range(4):
            self.assertCode('INVALID_OTP', limited.verify_otp, FARS_KEY, '00000')
        for _ in range(4):
            self.assertCode('RESEND_TOO_SOON', limited.resend_otp, FARS_KEY)

    @mock.patch.object(sim_mod, 'RATE_PER_SECOND', 5)
    def test_simulator_rate_limit(self):
        self.client_a.submit_key(FARS_KEY)
        self.client_a.login()
        token = client_mod._TOKENS[self.client_a._cache_key][0]
        codes = [self.transport.request('POST', 'resend-otp', body={'keyno': FARS_KEY}, token=token)[1]['error']
                 for _ in range(6)]
        self.assertEqual(codes[-1], 'RATE_LIMIT_EXCEEDED')

    # ---------- key-list ----------
    def test_key_list_filters_and_fields(self):
        self.client_a.submit_key(FARS_KEY)
        self.client_a.submit_key('5123450001')
        self.client_a.verify_otp('5123450001', OTP)
        self.client_b.submit_key('5123450002')
        pending = self.client_a.key_list('pending')
        self.assertEqual([r['KeyNo'] for r in pending['data']], [int(FARS_KEY)])
        self.assertEqual(pending['data'][0]['MobNo'], 9123456789)
        self.assertIsNone(pending['data'][0]['AcceptTime'])
        verified = self.client_a.key_list('verified')
        self.assertEqual(verified['data'][0]['Status'], 1)
        self.assertEqual(self.client_a.key_list('all')['pagination']['total_records'], 2)
        self.assertCode('INVALID_STATUS', self.client_a.key_list, 'expired', status=400)
        raw = self.transport.request('GET', 'key-list', query={'status': 'x'},
                                     token=client_mod._TOKENS[self.client_a._cache_key][0])
        self.assertEqual(raw[1]['error'], 'INVALID_STATUS')


class ClientErrorParsingTests(SimpleTestCase):
    """رفتار کلاینت روی پاسخ‌هایی که شبیه‌ساز نمی‌سازد (شبکه، پاسخ خراب، REQUEST_STATE_CHANGED)."""

    def _client(self, responses):
        transport = mock.Mock()
        transport.request.side_effect = responses
        clear_token_cache()
        return KarvarClient(transport, 'u', 'p', cache_key='t')

    def test_state_changed_and_upstream_codes_are_kept(self):
        login = (200, {'status': True, 'access_token': 'x', 'expire': 9999999999})
        client = self._client([login, (409, {'status': False, 'error': 'REQUEST_STATE_CHANGED'})])
        with self.assertRaises(KarvarError) as ctx:
            client.verify_otp(FARS_KEY, OTP)
        self.assertEqual(ctx.exception.code, 'REQUEST_STATE_CHANGED')
        self.assertTrue(ctx.exception.retryable)

    def test_unknown_404_without_body_is_not_found(self):
        login = (200, {'status': True, 'access_token': 'x', 'expire': 9999999999})
        client = self._client([login, (404, {})])
        with self.assertRaises(KarvarError) as ctx:
            client.key_list()
        self.assertEqual(ctx.exception.code, 'NOT_FOUND')

    def test_errors_never_contain_secrets(self):
        client = self._client([(401, {'status': False, 'error': 'INVALID_CREDENTIALS'})])
        client._password = 'super-secret'
        with self.assertRaises(KarvarError) as ctx, self.assertLogs('energy.karvar', 'INFO') as logs:
            client.login()
        text = str(ctx.exception) + ctx.exception.message + ' '.join(logs.output)
        self.assertNotIn('super-secret', text)

    def test_unknown_upstream_values_are_bounded(self):
        err = KarvarError('X' * 80, 400, remaining_attempts='many', retry_after=-5)
        self.assertEqual(err.code, 'BAD_RESPONSE')
        self.assertIsNone(err.remaining_attempts)
        self.assertIsNone(err.retry_after)

    def test_real_transport_requires_https(self):
        from energy.karvar.client import HttpTransport
        with self.assertRaises(ValueError):
            HttpTransport('http://karvar.artadata.ir/api')

    def test_submit_key_gets_longer_timeout(self):
        """submit-key مهلت ۶۰ ثانیه دارد و بقیه همان پیش‌فرض؛ هیچ تماس واقعی برقرار نمی‌شود."""
        import io
        from unittest import mock
        from energy.karvar.client import HttpTransport
        transport = HttpTransport('https://karvar.artadata.ir/api')
        seen = []

        def fake_open(req, timeout):
            seen.append((req.full_url.rsplit('/', 1)[-1], timeout))
            resp = mock.MagicMock(status=200)
            resp.__enter__.return_value = resp
            resp.read.return_value = b'{"status": true}'
            return resp

        with mock.patch.object(transport._opener, 'open', side_effect=fake_open):
            transport.request('POST', 'submit-key', body={'keyno': '5123456789'})
            transport.request('POST', 'login', body={})
        self.assertEqual(seen, [('submit-key', 60), ('login', 20)])

    def test_submit_key_concurrency_cap(self):
        """وقتی همه‌ی جاهای submit-key پر است، درخواست بی‌تماس با کاروران رد می‌شود و جا پس از کار آزاد می‌شود."""
        from unittest import mock
        from energy.karvar import client as client_mod
        transport = mock.MagicMock()
        transport.request.return_value = (200, {'status': True, 'details': {}})
        karvar = client_mod.KarvarClient(transport, 'u', 'p', cache_key='cap-test')
        karvar._token = lambda: 'tok'
        with mock.patch.object(client_mod, '_SUBMIT_SLOTS', client_mod.threading.BoundedSemaphore(1)) as slots:
            slots.acquire()
            with self.assertRaises(KarvarError) as ctx:
                karvar.submit_key('5123456789')
            self.assertEqual(ctx.exception.code, 'RATE_LIMIT_EXCEEDED')
            transport.request.assert_not_called()
            slots.release()
            karvar.submit_key('5123456789')
            self.assertTrue(slots.acquire(blocking=False))     # پس از تماس جا آزاد شده است

    def test_outbound_limiter_rejects_when_full(self):
        limiter = OutboundLimiter(per_second=2, max_wait=0)
        limiter.acquire()
        limiter.acquire()
        with self.assertRaises(KarvarError) as ctx:
            limiter.acquire()
        self.assertEqual(ctx.exception.code, 'RATE_LIMIT_EXCEEDED')
