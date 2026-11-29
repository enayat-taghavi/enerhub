"""
آزمون‌های API ثبت اشتراک (api/energy/) روی شبیه‌ساز: چرخه‌ی کامل، جدایی شرکت‌ها، مجوز، حصار مدیر کل،
محرمانه ماندن رمز و ثبت ممیزی.
"""
from datetime import timedelta
from unittest import mock

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import AuditLog, CustomUser
from accounts.superuser_fence import is_fenced_write
from companies.models import Company, Project, ProjectSection, SectionAssignment
from energy import services
from energy.karvar import clear_token_cache
from energy.karvar import simulator as sim_mod
from energy.models import EnrollmentRequest, KarvarAccount, KarvarCallLog, Subscription, TargetImportBatch, TargetSubscriber

KEY = '5123456789'
OTP = '12345'


@override_settings(KARVAR_BACKEND='simulator', KARVAR_SIM_PROVINCES=(5,), KARVAR_SIM_OTP=OTP)
class EnergyApiTests(TestCase):
    def setUp(self):
        clear_token_cache()
        patcher = mock.patch.object(sim_mod, 'RATE_PER_SECOND', 1000)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.a = Company.objects.create(code='EN-A', name='کارور الف')
        self.b = Company.objects.create(code='EN-B', name='کارور ب')
        for company, code in ((self.a, 'A'), (self.b, 'B')):
            project = Project.objects.create(company=company, code=f'P{code}', name=f'پروژه {code}')
            ProjectSection.objects.create(project=project, code=f'S{code}', name=f'بخش {code}')
        self.staff_a = CustomUser.objects.create_user(username='staff_a', password='x')
        SectionAssignment.objects.create(user=self.staff_a, company=self.a, role='energy_member')
        self.staff_b = CustomUser.objects.create_user(username='staff_b', password='x')
        SectionAssignment.objects.create(user=self.staff_b, company=self.b, role='energy_member')
        self.outsider = CustomUser.objects.create_user(username='outsider', password='x')
        self.admin_a = CustomUser.objects.create_user(username='admin_a', password='x')
        SectionAssignment.objects.create(user=self.admin_a, company=self.a, role='energy_admin')
        services.save_account(self.a, self.admin_a, 'karvar_a', 'pw-a')
        services.save_account(self.b, self.admin_a, 'karvar_b', 'pw-b')

    def api(self, user, company):
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY_ID=str(company.pk))
        return client

    # ---------- حساب کاروران ----------
    def test_account_password_never_returned_and_encrypted(self):
        client = self.api(self.admin_a, self.a)
        res = client.put('/api/energy/karvar-account/', {'username': 'karvar_a2', 'password': 'new-secret'},
                         format='json')
        self.assertEqual(res.status_code, 200)
        self.assertNotIn('new-secret', res.content.decode())
        self.assertTrue(res.data['has_password'])
        stored = KarvarAccount.objects.get(company=self.a).password_encrypted
        self.assertNotIn('new-secret', stored)
        # رمز خالی یعنی رمز قبلی بماند
        res = client.put('/api/energy/karvar-account/', {'username': 'karvar_a2', 'password': ''}, format='json')
        self.assertEqual(KarvarAccount.objects.get(company=self.a).password_encrypted, stored)
        log = AuditLog.objects.filter(module='energy', target_model='KarvarAccount').latest('id')
        self.assertNotIn('new-secret', str(log.before_state) + str(log.after_state) + str(log.details))

    def test_account_requires_settings_permission(self):
        self.assertEqual(self.api(self.staff_a, self.a).get('/api/energy/karvar-account/').status_code, 403)
        # مدیر شرکت الف حساب شرکت ب را نمی‌بیند و عوض نمی‌کند (مجوز در همان شرکت لازم است)
        self.assertEqual(self.api(self.admin_a, self.b).get('/api/energy/karvar-account/').status_code, 403)
        self.assertEqual(self.api(self.admin_a, self.b).put('/api/energy/karvar-account/',
                                                            {'username': 'x', 'password': 'y'},
                                                            format='json').status_code, 403)

    def test_local_guards_before_calling_karvar(self):
        client = self.api(self.staff_a, self.a)
        client.post('/api/energy/enrollments/', {'keyno': KEY}, format='json')
        calls = KarvarCallLog.objects.count()
        res = client.post('/api/energy/enrollments/', {'keyno': KEY}, format='json')
        self.assertEqual(res.data['error'], 'PENDING_REQUEST_EXISTS')
        self.assertEqual(KarvarCallLog.objects.count(), calls)       # بدون تماس با کاروران
        with override_settings(KARVAR_DAILY_USER_CAP=1):
            res = client.post('/api/energy/enrollments/', {'keyno': '5123450001'}, format='json')
            self.assertEqual(res.status_code, 429)
            self.assertEqual(res.data['error'], 'DAILY_LIMIT_EXCEEDED')

    def test_account_connection_test(self):
        res = self.api(self.admin_a, self.a).post('/api/energy/karvar-account/test/')
        self.assertTrue(res.data['last_check_ok'])
        services.save_account(self.a, self.admin_a, 'karvar_a', 'invalid')
        res = self.api(self.admin_a, self.a).post('/api/energy/karvar-account/test/')
        self.assertFalse(res.data['last_check_ok'])
        self.assertEqual(res.data['last_error_code'], 'INVALID_CREDENTIALS')

    # ---------- چرخه‌ی کامل ----------
    def test_full_cycle_submit_wrong_code_resend_verify(self):
        client = self.api(self.staff_a, self.a)
        res = client.post('/api/energy/enrollments/', {'keyno': '۰' + KEY}, format='json')
        self.assertEqual(res.status_code, 201, res.data)
        req_id = res.data['id']
        self.assertEqual(res.data['province'], 'فارس')
        self.assertEqual(res.data['status'], 'pending')

        res = client.post(f'/api/energy/enrollments/{req_id}/verify/', {'otp': '00000'}, format='json')
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data['error'], 'INVALID_OTP')
        self.assertEqual(res.data['request']['remaining_attempts'], 4)

        res = client.post(f'/api/energy/enrollments/{req_id}/resend/')
        self.assertEqual(res.status_code, 429)
        self.assertEqual(res.data['error'], 'RESEND_TOO_SOON')
        self.assertGreater(res.data['retry_after'], 0)

        res = client.post(f'/api/energy/enrollments/{req_id}/verify/', {'otp': OTP}, format='json')
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data['status'], 'verified')
        self.assertIsNotNone(res.data['verified_at'])

        events = set(AuditLog.objects.filter(module='energy').values_list('details__event', flat=True))
        self.assertTrue({'ENROLLMENT_SUBMIT', 'ENROLLMENT_VERIFY_FAILED', 'ENROLLMENT_RESEND_FAILED',
                         'ENROLLMENT_VERIFY'} <= events)
        # کد تأیید در هیچ لاگی نیست
        for log in AuditLog.objects.filter(module='energy'):
            self.assertNotIn(OTP, str(log.details) + str(log.after_state))
        self.assertTrue(KarvarCallLog.objects.filter(company=self.a, method='verify-otp', ok=True).exists())

    def test_karvar_error_returned_with_persian_message(self):
        res = self.api(self.staff_a, self.a).post('/api/energy/enrollments/', {'keyno': '3123456789'}, format='json')
        self.assertEqual(res.status_code, 403)
        self.assertEqual(res.data['error'], 'PROVINCE_DENIED')
        self.assertIn('استان', res.data['message'])
        res = self.api(self.staff_a, self.a).post('/api/energy/enrollments/', {'keyno': '5123456500'}, format='json')
        self.assertEqual(res.status_code, 503)
        self.assertEqual(res.data['error'], 'UPSTREAM_API_ERROR')

    def test_max_attempts_voids_request(self):
        client = self.api(self.staff_a, self.a)
        req_id = client.post('/api/energy/enrollments/', {'keyno': KEY}, format='json').data['id']
        for _ in range(4):
            client.post(f'/api/energy/enrollments/{req_id}/verify/', {'otp': '00000'}, format='json')
        res = client.post(f'/api/energy/enrollments/{req_id}/verify/', {'otp': '00000'}, format='json')
        self.assertEqual(res.data['error'], 'MAX_ATTEMPTS_EXCEEDED')
        self.assertEqual(EnrollmentRequest.objects.get(pk=req_id).status, 'voided')
        # ثبت دوباره پذیرفته می‌شود و درخواست تازه‌ای ساخته می‌شود؛ ردیف قبلی حذف نمی‌شود
        res = client.post('/api/energy/enrollments/', {'keyno': KEY}, format='json')
        self.assertEqual(res.status_code, 201)
        self.assertEqual(EnrollmentRequest.objects.filter(subscription__keyno=KEY).count(), 2)

    # ---------- جدایی و مجوز ----------
    def test_company_isolation(self):
        req_id = self.api(self.staff_a, self.a).post('/api/energy/enrollments/', {'keyno': KEY},
                                                     format='json').data['id']
        client_b = self.api(self.staff_b, self.b)
        self.assertEqual(client_b.get('/api/energy/enrollments/?page=1').data['count'], 0)
        self.assertEqual(client_b.get(f'/api/energy/enrollments/{req_id}/').status_code, 404)
        self.assertEqual(client_b.post(f'/api/energy/enrollments/{req_id}/verify/', {'otp': OTP},
                                       format='json').status_code, 404)
        # کارمند ب با سرآیند شرکت الف هم چیزی نمی‌بیند (مجوز در شرکت الف ندارد)
        self.assertEqual(self.api(self.staff_b, self.a).get('/api/energy/enrollments/').status_code, 403)

    def test_user_without_permission(self):
        client = self.api(self.outsider, self.a)
        self.assertEqual(client.get('/api/energy/enrollments/').status_code, 403)
        self.assertEqual(client.post('/api/energy/enrollments/', {'keyno': KEY}, format='json').status_code, 403)

    def test_list_is_paginated_filtered_and_audited(self):
        client = self.api(self.staff_a, self.a)
        client.post('/api/energy/enrollments/', {'keyno': KEY}, format='json')
        res = client.get('/api/energy/enrollments/?status=pending')
        self.assertEqual(res.data['count'], 1)
        self.assertEqual(client.get('/api/energy/enrollments/?status=verified').data['count'], 0)
        self.assertEqual(client.get('/api/energy/enrollments/?status=bogus').status_code, 400)
        self.assertTrue(AuditLog.objects.filter(module='energy', action='VIEW',
                                                details__event='ENROLLMENT_LIST').exists())

    def test_superuser_fence_covers_enrollment_writes(self):
        self.assertTrue(is_fenced_write('POST', '/api/energy/enrollments/'))
        self.assertTrue(is_fenced_write('POST', '/api/energy/enrollments/3/verify/'))
        self.assertFalse(is_fenced_write('PUT', '/api/energy/karvar-account/'))
        self.assertFalse(is_fenced_write('POST', '/api/energy/enrollments/sync/'))

    def test_not_configured_account(self):
        KarvarAccount.objects.filter(company=self.a).update(is_active=False)
        res = self.api(self.staff_a, self.a).post('/api/energy/enrollments/', {'keyno': KEY}, format='json')
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data['error'], 'NOT_CONFIGURED')

    # ---------- هم‌خوان‌سازی ----------
    def test_sync_marks_expired_and_scheduler_interval(self):
        client = self.api(self.staff_a, self.a)
        req_id = client.post('/api/energy/enrollments/', {'keyno': KEY}, format='json').data['id']
        later = timezone.now() + timedelta(days=3, minutes=1)
        EnrollmentRequest.objects.filter(pk=req_id).update(expires_at=timezone.now() - timedelta(minutes=1))
        with mock.patch.object(sim_mod, '_now', return_value=later):
            self.assertEqual(services.scheduler_step(timezone.now(), None), 1)
            # دور بعدی پیش از فاصله‌ی KARVAR_SYNC_MINUTES کاری نمی‌کند
            self.assertEqual(services.scheduler_step(timezone.now(), None), 0)
        self.assertEqual(EnrollmentRequest.objects.get(pk=req_id).status, 'expired')

    def test_sync_marks_verified_from_key_list(self):
        client = self.api(self.staff_a, self.a)
        req_id = client.post('/api/energy/enrollments/', {'keyno': KEY}, format='json').data['id']
        # تأیید بیرون از این درخواست (مثلاً از نشست دیگر) فقط در کاروران ثبت شده است
        services._client(KarvarAccount.objects.get(company=self.a)).verify_otp(KEY, OTP)
        res = client.post('/api/energy/enrollments/sync/')
        self.assertEqual(res.data['changed'], 1)
        self.assertEqual(EnrollmentRequest.objects.get(pk=req_id).status, 'verified')

    def test_sync_imports_external_verified_and_pending_from_key_list(self):
        karvar_client = services._client(KarvarAccount.objects.get(company=self.a))
        karvar_client.submit_key(KEY)
        karvar_client.submit_key('5123450001')
        karvar_client.verify_otp('5123450001', OTP)

        client = self.api(self.staff_a, self.a)
        res = client.post('/api/energy/enrollments/sync/')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['changed'], 2)

        listed = client.get('/api/energy/enrollments/').data['results']
        by_key = {row['keyno']: row for row in listed}
        self.assertEqual(set(by_key), {KEY, '5123450001'})
        self.assertEqual(by_key[KEY]['status'], 'pending')
        self.assertEqual(by_key['5123450001']['status'], 'verified')
        self.assertIsNotNone(by_key['5123450001']['verified_at'])
        self.assertTrue(by_key['5123450001']['name'])
        self.assertEqual(by_key['5123450001']['mobile'], '09123450001')

        # اجرای دوباره‌ی هم‌خوان‌سازی تکراری نمی‌سازد و شرکت دیگر چیزی نمی‌بیند
        KarvarAccount.objects.filter(company=self.a).update(last_synced_at=timezone.now() - timedelta(minutes=5))
        res_again = client.post('/api/energy/enrollments/sync/')
        self.assertEqual(res_again.data['changed'], 0)
        self.assertEqual(EnrollmentRequest.objects.filter(company=self.a).count(), 2)
        self.assertEqual(self.api(self.staff_b, self.b).get('/api/energy/enrollments/').data['count'], 0)

    def test_sync_updates_coverage_for_target_and_outside_subscriptions(self):
        batch = TargetImportBatch.objects.create(
            company=self.a, contract='residential', file_name='t.xlsx', file_path='x',
            file_sha256='0' * 64, status='done')
        TargetSubscriber.objects.create(
            company=self.a, contract='residential', keyno=KEY, name='هدف',
            first_batch=batch, last_batch=batch)
        karvar_client = services._client(KarvarAccount.objects.get(company=self.a))
        karvar_client.submit_key(KEY)
        karvar_client.verify_otp(KEY, OTP)
        karvar_client.submit_key('5123450001')
        karvar_client.verify_otp('5123450001', OTP)

        client = self.api(self.staff_a, self.a)
        self.assertEqual(client.post('/api/energy/enrollments/sync/').data['changed'], 2)
        cov = client.get('/api/energy/targets/coverage/').data
        self.assertEqual((cov['total']['targets'], cov['total']['covered']), (1, 1))
        self.assertEqual(cov['registered_outside'], 1)
        targets = client.get('/api/energy/targets/').data['results']
        self.assertEqual(targets[0]['registration'], 'covered')

    def test_sync_preserves_old_expired_history_and_skips_stale_pending_race(self):
        sub = Subscription.objects.create(company=self.a, keyno=KEY)
        old_time = timezone.now() - timedelta(days=40)
        old_req = EnrollmentRequest.objects.create(
            company=self.a, subscription=sub, status='expired', requested_at=old_time,
            expires_at=old_time + timedelta(days=3), last_sent_at=old_time)

        karvar_client = services._client(KarvarAccount.objects.get(company=self.a))
        karvar_client.submit_key(KEY)
        karvar_client.verify_otp(KEY, OTP)

        self.assertEqual(services.sync_company(KarvarAccount.objects.get(company=self.a)), 1)
        self.assertEqual(EnrollmentRequest.objects.get(pk=old_req.pk).status, 'expired')
        self.assertEqual(EnrollmentRequest.objects.filter(subscription=sub, status='verified').count(), 1)

        # جلوگیری از بازگشت درخواست تازه‌باطل‌شده از پاسخ قدیمی key-list
        sub2 = Subscription.objects.create(company=self.a, keyno='5123450002')
        now = timezone.now()
        EnrollmentRequest.objects.create(
            company=self.a, subscription=sub2, status='voided', requested_at=now,
            expires_at=now + timedelta(days=3), last_sent_at=now)
        stale_pending = {
            'is_verified': False, 'name': 'تست', 'city_name': 'شیراز', 'mobile': '09123450002',
            'requested_at': now, 'verified_at': None,
        }
        changed = services._sync_chunk(
            KarvarAccount.objects.get(company=self.a), ['5123450002'], {'5123450002': stale_pending}, now)
        self.assertEqual(changed, 0)
        self.assertFalse(EnrollmentRequest.objects.filter(subscription=sub2, status='pending').exists())
