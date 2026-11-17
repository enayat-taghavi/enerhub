"""
آزمون‌های کلید یکتایی سراسری (طرح حسابداری آفلاین‌محور، گام ۲، بند ۳.۳).
نقطهٔ پایانی نمونه از هسته است (/api/org/projects/) تا آزمون هسته به ماژولی وابسته نباشد.
"""
import threading
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.db import connection
from django.http import HttpResponse, JsonResponse
from django.test import RequestFactory, TestCase, TransactionTestCase
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from companies.models import Company, Project
from idempotency.middleware import IdempotencyMiddleware
from idempotency.models import IdempotencyRecord

User = get_user_model()
URL = '/api/org/projects/'
KEY = '0b7f2c1e-0000-4000-8000-00000000abcd'


def _client(user):
    # توکن واقعی JWT: این لایه کاربر را مثل درخواست واقعی از سرتیتر Authorization می‌شناسد
    # (force_authenticate فقط در DRF است و به میان‌افزار نمی‌رسد).
    c = APIClient()
    c.credentials(HTTP_AUTHORIZATION=f'Bearer {AccessToken.for_user(user)}')
    return c


class IdempotencyLayerTests(TestCase):
    def setUp(self):
        self.co = Company.objects.create(code='IDM1', name='شرکت کلید یکتا', is_active=True)
        self.admin = User.objects.create_superuser(username='idm_admin', password='x', email='idm@example.com')
        self.other = User.objects.create_superuser(username='idm_other', password='x', email='idm2@example.com')

    def body(self, code='IDM-P1'):
        return {'company': self.co.pk, 'code': code, 'name': 'پروژه کلید یکتا'}

    def post(self, user, data, key=KEY, **extra):
        headers = {'HTTP_X_COMPANY_ID': str(self.co.pk)}
        if key is not None:
            headers['HTTP_IDEMPOTENCY_KEY'] = key
        headers.update(extra)
        return _client(user).post(URL, data, format='json', **headers)

    def test_replay_returns_first_answer_without_running_again(self):
        first = self.post(self.admin, self.body())
        self.assertEqual(first.status_code, 201, first.content)
        again = self.post(self.admin, self.body())
        self.assertEqual(again.status_code, 201, again.content)
        self.assertEqual(again.json()['id'], first.json()['id'])
        self.assertEqual(again['Idempotent-Replay'], 'true')
        self.assertEqual(Project.objects.filter(company=self.co).count(), 1)
        rec = IdempotencyRecord.objects.get(user=self.admin, key=KEY)
        self.assertEqual((rec.method, rec.path, rec.company_id, rec.response_status), ('POST', URL, self.co.pk, 201))

    def test_same_key_other_body_is_conflict(self):
        self.assertEqual(self.post(self.admin, self.body()).status_code, 201)
        res = self.post(self.admin, self.body(code='IDM-P2'))
        self.assertEqual(res.status_code, 409, res.content)
        self.assertEqual(res.json()['code'], 'idempotency_conflict')
        self.assertEqual(Project.objects.filter(company=self.co).count(), 1)

    def test_same_key_other_company_header_is_conflict(self):
        co2 = Company.objects.create(code='IDM2', name='شرکت دوم کلید', is_active=True)
        self.assertEqual(self.post(self.admin, self.body()).status_code, 201)
        res = self.post(self.admin, self.body(), HTTP_X_COMPANY_ID=str(co2.pk))
        self.assertEqual(res.status_code, 409, res.content)

    def test_key_order_of_json_fields_does_not_matter(self):
        self.assertEqual(self.post(self.admin, self.body()).status_code, 201)
        reordered = {'name': 'پروژه کلید یکتا', 'code': 'IDM-P1', 'company': self.co.pk}
        self.assertEqual(self.post(self.admin, reordered)['Idempotent-Replay'], 'true')

    def test_key_is_per_user(self):
        self.assertEqual(self.post(self.admin, self.body()).status_code, 201)
        res = self.post(self.other, self.body(code='IDM-P3'))
        self.assertEqual(res.status_code, 201, res.content)
        self.assertFalse(res.has_header('Idempotent-Replay'))
        self.assertEqual(IdempotencyRecord.objects.filter(key=KEY).count(), 2)

    def test_without_key_nothing_is_stored(self):
        self.assertEqual(self.post(self.admin, self.body(), key=None).status_code, 201)
        self.assertEqual(IdempotencyRecord.objects.count(), 0)

    def test_explicit_4xx_is_stored_and_replayed(self):
        bad = {'company': self.co.pk, 'name': ''}
        first = self.post(self.admin, bad)
        self.assertEqual(first.status_code, 400, first.content)
        again = self.post(self.admin, bad)
        self.assertEqual(again.status_code, 400)
        self.assertEqual(again['Idempotent-Replay'], 'true')
        self.assertEqual(again.content, first.content)

    def test_invalid_key_is_rejected(self):
        res = self.post(self.admin, self.body(), key='short')
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.json()['code'], 'idempotency_key_invalid')
        self.assertEqual(Project.objects.filter(company=self.co).count(), 0)

    def _make_legacy(self, data):
        """ردیف ساخته‌شده با نسخهٔ پیشین (درهم sha256 بی‌کلید) را شبیه‌سازی می‌کند."""
        from idempotency.middleware import legacy_request_fingerprint
        req = RequestFactory().post(URL, data, content_type='application/json',
                                    HTTP_X_COMPANY_ID=str(self.co.pk))
        first = self.post(self.admin, data)
        self.assertEqual(first.status_code, 201, first.content)
        rec = IdempotencyRecord.objects.get(user=self.admin, key=KEY)
        rec.body_hash = legacy_request_fingerprint(req)
        rec.save(update_fields=['body_hash'])
        return first

    def test_stored_fingerprint_is_keyed_not_plain_sha256(self):
        import hashlib
        from idempotency.middleware import legacy_request_fingerprint
        self.assertEqual(self.post(self.admin, self.body()).status_code, 201)
        req = RequestFactory().post(URL, self.body(), content_type='application/json',
                                    HTTP_X_COMPANY_ID=str(self.co.pk))
        stored = IdempotencyRecord.objects.get(user=self.admin, key=KEY).body_hash
        self.assertEqual(len(stored), 64)
        self.assertNotEqual(stored, legacy_request_fingerprint(req))
        self.assertNotEqual(stored, hashlib.sha256(b'').hexdigest())

    def test_legacy_record_same_body_still_replays(self):
        first = self._make_legacy(self.body())
        again = self.post(self.admin, self.body())
        self.assertEqual(again.status_code, 201, again.content)
        self.assertEqual(again['Idempotent-Replay'], 'true')
        self.assertEqual(again.json()['id'], first.json()['id'])
        self.assertEqual(Project.objects.filter(company=self.co).count(), 1)

    def test_legacy_record_other_body_is_still_conflict(self):
        self._make_legacy(self.body())
        res = self.post(self.admin, self.body(code='IDM-P9'))
        self.assertEqual(res.status_code, 409, res.content)
        self.assertEqual(res.json()['code'], 'idempotency_conflict')

    def test_anonymous_request_passes_through(self):
        res = APIClient().post(URL, self.body(), format='json', HTTP_IDEMPOTENCY_KEY=KEY)
        self.assertEqual(res.status_code, 401)
        self.assertEqual(IdempotencyRecord.objects.count(), 0)


class IdempotencyMiddlewareUnitTests(TestCase):
    """5xx و پاسخ‌های «دوباره بفرست» هیچ ردیفی نمی‌گذارند؛ ارسال دوباره واقعاً اجرا می‌شود."""

    def setUp(self):
        self.user = User.objects.create_user(username='idm_unit', password='x')
        self.co = Company.objects.create(code='IDM3', name='شرکت آزمون واحد', is_active=True)
        self.calls = 0

    def request(self):
        req = RequestFactory().post('/api/unit/thing/', data='{"a":1}', content_type='application/json',
                                    HTTP_IDEMPOTENCY_KEY=KEY,
                                    HTTP_AUTHORIZATION=f'Bearer {AccessToken.for_user(self.user)}')
        req.user = self.user
        return req

    def run_with(self, status, write=False):
        def view(_request):
            self.calls += 1
            if write:
                Company.objects.create(code=f'IDMW{self.calls}', name='نوشتهٔ نما', is_active=True)
            return JsonResponse({'ok': status < 400}, status=status)
        return IdempotencyMiddleware(view)(self.request())

    def test_server_error_rolls_back_and_retry_runs_again(self):
        res = self.run_with(500, write=True)
        self.assertEqual(res.status_code, 500)
        self.assertFalse(IdempotencyRecord.objects.exists())
        self.assertFalse(Company.objects.filter(code__startswith='IDMW').exists())
        res = self.run_with(201, write=True)
        self.assertEqual(res.status_code, 201)
        self.assertEqual(self.calls, 2)
        self.assertEqual(Company.objects.filter(code__startswith='IDMW').count(), 1)

    def test_retryable_statuses_are_not_stored(self):
        for status in (401, 403, 408, 425, 429):
            res = self.run_with(status)
            self.assertEqual(res.status_code, status)
            self.assertFalse(IdempotencyRecord.objects.exists(), status)
        self.assertEqual(self.run_with(200).status_code, 200)
        self.assertEqual(self.calls, 6)
        self.assertEqual(self.run_with(200)['Idempotent-Replay'], 'true')
        self.assertEqual(self.calls, 6)

    def test_download_responses_are_not_stored(self):
        def view(_request):
            self.calls += 1
            res = HttpResponse(b'file', content_type='application/pdf')
            res['Content-Disposition'] = 'attachment; filename="a.pdf"'
            return res
        mw = IdempotencyMiddleware(view)
        self.assertEqual(mw(self.request()).status_code, 200)
        self.assertEqual(mw(self.request()).status_code, 200)
        self.assertEqual(self.calls, 2)
        self.assertFalse(IdempotencyRecord.objects.exists())

    def test_expired_record_is_not_replayed(self):
        self.assertEqual(self.run_with(201).status_code, 201)
        IdempotencyRecord.objects.update(created_at=timezone.now() - timedelta(days=181))
        res = self.run_with(201)
        self.assertFalse(res.has_header('Idempotent-Replay'))
        self.assertEqual(self.calls, 2)
        self.assertEqual(IdempotencyRecord.objects.count(), 1)

    def test_replay_rechecks_token(self):
        req = self.request()  # token issued before the password change
        self.assertEqual(self.run_with(201).status_code, 201)
        User.objects.filter(pk=self.user.pk).update(password_changed_at=timezone.now() + timedelta(seconds=5))
        self.user.refresh_from_db()
        req.user = self.user
        res = IdempotencyMiddleware(lambda r: JsonResponse({}, status=201))(req)
        self.assertEqual(res.status_code, 401)
        self.assertFalse(res.has_header('Idempotent-Replay'))
        self.assertTrue(IdempotencyRecord.objects.filter(user=self.user, key=KEY).exists())

    def test_get_and_non_api_paths_are_untouched(self):
        mw = IdempotencyMiddleware(lambda r: HttpResponse('x'))
        for req in (RequestFactory().get('/api/unit/thing/', HTTP_IDEMPOTENCY_KEY=KEY),
                    RequestFactory().post('/admin/x/', HTTP_IDEMPOTENCY_KEY=KEY),
                    RequestFactory().post('/api/auth/login/', HTTP_IDEMPOTENCY_KEY=KEY)):
            req.user = self.user
            mw(req)
        self.assertFalse(IdempotencyRecord.objects.exists())


class IdempotencyConcurrencyTests(TransactionTestCase):
    """دو درخواست هم‌زمان با یک کلید: فقط یک پروژه ساخته می‌شود و هر دو همان پاسخ را می‌گیرند."""

    def test_parallel_same_key_creates_once(self):
        co = Company.objects.create(code='IDMC', name='شرکت هم‌زمانی', is_active=True)
        admin = User.objects.create_superuser(username='idm_conc', password='x', email='idmc@example.com')
        body = {'company': co.pk, 'code': 'IDMC-P', 'name': 'پروژه هم‌زمان'}
        barrier = threading.Barrier(2)
        results = []

        def worker():
            try:
                barrier.wait(timeout=10)
                res = _client(admin).post(URL, body, format='json', HTTP_X_COMPANY_ID=str(co.pk),
                                          HTTP_IDEMPOTENCY_KEY=KEY)
                results.append((res.status_code, res.json().get('id')))
            finally:
                connection.close()

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=60)

        self.assertEqual(len(results), 2, results)
        self.assertEqual({s for s, _ in results}, {201}, results)
        self.assertEqual(len({i for _, i in results}), 1, results)
        self.assertEqual(Project.objects.filter(company=co).count(), 1)
        self.assertEqual(IdempotencyRecord.objects.filter(user=admin, key=KEY).count(), 1)
