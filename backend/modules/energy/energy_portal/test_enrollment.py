"""
آزمون‌های ثبت اشتراک توسط مشترک (ه۳) روی شبیه‌ساز کاروران: چرخه‌ی کامل، اشتراک دیگران (MOBILE_MISMATCH
بی‌پیامک)، جدایی حساب‌ها، «اشتراک‌های من»، پرتال بسته، سقف‌ها و ممیزی.
"""
from datetime import timedelta
from unittest import mock

from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import AuditLog, CustomUser
from companies.models import Company, Project, ProjectSection, SectionAssignment
from energy import services
from energy.karvar import clear_token_cache
from energy.karvar import simulator as sim_mod
from energy.models import EnrollmentRequest, KarvarCallLog, KarvarSimRequest

from .models import PortalEnrollment
from .test_login import solved

OTP = '12345'
OWNER = '09123456789'          # در شبیه‌ساز برای هر اشتراکی که ۷ رقم آخرش 3456789 است ثبت شده
KEY = '5123456789'
KEY_SAME_OWNER = '5133456789'
OTHERS_KEY = '5111111111'      # موبایل ثبت‌شده‌اش 09121111111 است


@override_settings(KARVAR_BACKEND='simulator', KARVAR_SIM_PROVINCES=(5,), KARVAR_SIM_OTP=OTP,
                   PORTAL_SMS_BACKEND='test', PORTAL_SMS_TEST_CODE='123456', ENERGY_PORTAL_COMPANY='EN-P',
                   PORTAL_POW_MAX=200)
class PortalEnrollmentTests(TestCase):
    def setUp(self):
        cache.clear()
        clear_token_cache()
        patcher = mock.patch.object(sim_mod, 'RATE_PER_SECOND', 1000)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.company = Company.objects.create(code='EN-P', name='کارور پرتال')
        project = Project.objects.create(company=self.company, code='PP', name='پروژه')
        ProjectSection.objects.create(project=project, code='SP', name='بخش')
        self.staff = CustomUser.objects.create_user(username='staff_p', password='x')
        SectionAssignment.objects.create(user=self.staff, company=self.company, role='energy_admin')
        services.save_account(self.company, self.staff, 'karvar_p', 'pw-p')
        self.owner = self.portal_client(OWNER)

    def portal_client(self, mobile, ip='10.0.0.1'):
        client = APIClient(REMOTE_ADDR=ip)
        self.assertEqual(client.post('/api/portal/auth/request-code/', {'mobile': mobile, 'pow': solved(client)},
                                     format='json').status_code, 200)
        res = client.post('/api/portal/auth/verify-code/', {'mobile': mobile, 'code': '123456'}, format='json')
        self.assertEqual(res.status_code, 200, res.data)
        client.credentials(HTTP_AUTHORIZATION=f'Subscriber {res.data["token"]}')
        return client

    def submit(self, keyno=KEY, client=None):
        return (client or self.owner).post('/api/portal/subscriptions/', {'keyno': keyno}, format='json')

    def events(self):
        return list(AuditLog.objects.filter(module='energy', details__channel='subscriber')
                    .order_by('id').values_list('details__event', flat=True))

    # ---------------------------------------------------------------- چرخه‌ی کامل

    def test_full_cycle_with_own_mobile(self):
        res = self.submit()
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual((res.data['status'], res.data['mine'], res.data['keyno']), ('pending', True, KEY))
        self.assertEqual((res.data['name'], res.data['city_name']), ('', ''))     # پیش از تأیید کد پنهان
        self.assertEqual(res['Cache-Control'], 'no-store')
        req = EnrollmentRequest.objects.get(pk=res.data['id'])
        self.assertEqual((req.company, req.channel, req.created_by, req.mobile),
                         (self.company, 'subscriber', None, OWNER))
        self.assertTrue(PortalEnrollment.objects.filter(request=req, account__mobile=OWNER).exists())

        wrong = self.owner.post(f'/api/portal/requests/{req.pk}/verify/', {'otp': '00000'}, format='json')
        self.assertEqual((wrong.status_code, wrong.data['error']), (400, 'INVALID_OTP'))
        self.assertEqual(wrong.data['request']['remaining_attempts'], 4)

        ok = self.owner.post(f'/api/portal/requests/{req.pk}/verify/', {'otp': OTP}, format='json')
        self.assertEqual((ok.status_code, ok.data['status']), (200, 'verified'))
        listed = self.owner.get('/api/portal/subscriptions/').data['results']
        self.assertEqual([(r['keyno'], r['status'], r['mine']) for r in listed], [(KEY, 'verified', True)])
        self.assertTrue(listed[0]['name'])
        self.assertEqual(self.events(), ['PORTAL_SUBMIT', 'PORTAL_VERIFY_FAILED', 'PORTAL_VERIFY'])
        for log in AuditLog.objects.filter(details__channel='subscriber'):
            self.assertIsNone(log.user_id)
            self.assertNotIn(OTP, str(log.details))
            self.assertNotIn(OWNER, str(log.details))

    def test_mobile_comes_from_account_not_browser(self):
        res = self.owner.post('/api/portal/subscriptions/', {'keyno': OTHERS_KEY, 'mobile': '09121111111'},
                              format='json')
        self.assertEqual(res.data['error'], 'CANNOT_REGISTER')
        self.assertEqual(AuditLog.objects.get(details__event='PORTAL_SUBMIT_FAILED').details['error'], 'MOBILE_MISMATCH')

    # ---------------------------------------------------------------- اشتراک دیگران

    def test_others_subscription_refused_without_sms(self):
        before = KarvarSimRequest.objects.count()
        res = self.submit(OTHERS_KEY)
        self.assertEqual((res.status_code, res.data['error']), (400, 'CANNOT_REGISTER'))
        self.assertIn('کارشناس', res.data['message'])
        # نبودن اشتراک همان پاسخ را می‌گیرد (کاویدن شماره‌ی دیگران چیزی نمی‌گوید)
        missing = self.submit('5123456404')
        self.assertEqual((missing.status_code, missing.data), (res.status_code, res.data))
        log = AuditLog.objects.filter(details__event='PORTAL_SUBMIT_FAILED').order_by('id').first()
        self.assertEqual((log.details['error'], log.details['keyno']), ('MOBILE_MISMATCH', OTHERS_KEY))
        AuditLog.objects.filter(details__keyno='5123456404').delete()
        self.assertEqual(KarvarSimRequest.objects.count(), before)     # هیچ کدی به مشترک دیگر نرفت
        self.assertFalse(EnrollmentRequest.objects.exists())
        self.assertFalse(PortalEnrollment.objects.exists())
        self.assertEqual(self.events(), ['PORTAL_SUBMIT_FAILED'])
        call = KarvarCallLog.objects.latest('id')
        self.assertEqual((call.method, call.ok, call.user_id), ('submit-key', False, None))

    def test_other_account_cannot_touch_request(self):
        req_id = self.submit().data['id']
        stranger = self.portal_client('09353456789', ip='10.0.0.2')   # او هم موبایل ثبت‌شده‌ی همین اشتراک است
        for method, url, body in (('get', f'/api/portal/requests/{req_id}/', None),
                                  ('post', f'/api/portal/requests/{req_id}/verify/', {'otp': OTP}),
                                  ('post', f'/api/portal/requests/{req_id}/resend/', None)):
            res = getattr(stranger, method)(url, body, format='json')
            self.assertEqual(res.status_code, 404, url)
        self.assertEqual(stranger.get('/api/portal/subscriptions/').data['results'], [])
        self.assertEqual(EnrollmentRequest.objects.get(pk=req_id).status, 'pending')

    def test_staff_request_cannot_be_verified_from_portal(self):
        req = services.submit(self.company, self.staff, KEY)
        res = self.owner.post(f'/api/portal/requests/{req.pk}/verify/', {'otp': OTP}, format='json')
        self.assertEqual(res.status_code, 404)

    # ---------------------------------------------------------------- اشتراک‌های من

    def test_staff_verified_with_same_mobile_is_listed(self):
        req = services.submit(self.company, self.staff, KEY, mobile=OWNER)
        self.assertEqual(self.owner.get('/api/portal/subscriptions/').data['results'], [])   # هنوز در انتظار
        services.verify(req, self.staff, OTP)
        listed = self.owner.get('/api/portal/subscriptions/').data['results']
        self.assertEqual([(r['keyno'], r['status'], r['mine'], r['id']) for r in listed],
                         [(KEY, 'verified', False, None)])
        other = self.portal_client('09353456789', ip='10.0.0.2')
        self.assertEqual(other.get('/api/portal/subscriptions/').data['results'], [])

    def test_list_shows_one_row_per_subscription(self):
        first = self.submit().data['id']
        # درخواست اول در کاروران و نزد ما پس از سه روز منقضی شده است
        past = timezone.now() - timedelta(days=4)
        EnrollmentRequest.objects.filter(pk=first).update(expires_at=past + timedelta(days=3))
        KarvarSimRequest.objects.update(requested_at=past, last_sms_at=past)
        second = self.submit()
        self.assertEqual(second.status_code, 201, second.data)
        listed = self.owner.get('/api/portal/subscriptions/').data['results']
        self.assertEqual([(r['id'], r['status']) for r in listed], [(second.data['id'], 'pending')])

    # ---------------------------------------------------------------- ارسال دوباره و سقف‌ها

    def test_resend_gap_then_ok(self):
        req_id = self.submit().data['id']
        res = self.owner.post(f'/api/portal/requests/{req_id}/resend/')
        self.assertEqual((res.status_code, res.data['error']), (429, 'RESEND_TOO_SOON'))
        self.assertIn('Retry-After', res)
        EnrollmentRequest.objects.filter(pk=req_id).update(last_sent_at=timezone.now() - timedelta(seconds=121))
        KarvarSimRequest.objects.update(last_sms_at=timezone.now() - timedelta(seconds=121))
        res = self.owner.post(f'/api/portal/requests/{req_id}/resend/')
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual((res.data['resends_left'], res.data['resend_in'] > 0), (3, True))

    @override_settings(PORTAL_SUBMIT_DAILY_PER_ACCOUNT=1)
    def test_daily_cap_per_account(self):
        self.assertEqual(self.submit().status_code, 201)
        res = self.submit(KEY_SAME_OWNER)
        self.assertEqual((res.status_code, res.data['error']), (429, 'DAILY_LIMIT_EXCEEDED'))

    def test_pending_request_blocks_new_submit(self):
        services.submit(self.company, self.staff, KEY)
        res = self.submit()     # درخواست در جریانِ دیگری: پاسخ یکسان
        self.assertEqual((res.status_code, res.data['error']), (400, 'CANNOT_REGISTER'))

    def test_own_pending_request_gets_exact_message(self):
        self.assertEqual(self.submit().status_code, 201)
        res = self.submit()
        self.assertEqual((res.status_code, res.data['error']), (409, 'PENDING_REQUEST_EXISTS'))

    def test_link_written_in_same_transaction(self):
        from django.db import IntegrityError
        with mock.patch.object(PortalEnrollment.objects, 'create', side_effect=IntegrityError('boom')):
            res = self.submit()
        self.assertEqual((res.status_code, res.data['error']), (409, 'REQUEST_STATE_CHANGED'))
        self.assertFalse(EnrollmentRequest.objects.exists())     # درخواست بی‌صاحب نمی‌ماند

    def test_input_validation(self):
        for body in ({}, {'keyno': ''}, {'keyno': '1' * 40}, {'keyno': 5}):
            self.assertEqual(self.owner.post('/api/portal/subscriptions/', body, format='json').status_code, 400)
        self.assertEqual(self.submit('abc').data['error'], 'INVALID_KEYNO')
        cache.clear()       # سقف ۵ ثبت در دقیقه جدا آزموده نمی‌شود
        req_id = self.submit().data['id']
        res = self.owner.post(f'/api/portal/requests/{req_id}/verify/', {'otp': ''}, format='json')
        self.assertEqual(res.data['error'], 'OTP_REQUIRED')

    # ---------------------------------------------------------------- پرتال بسته

    def test_portal_closed(self):
        for code in ('', 'NOPE'):
            with override_settings(ENERGY_PORTAL_COMPANY=code):
                res = self.submit()
                self.assertEqual((res.status_code, res.data['error']), (503, 'PORTAL_CLOSED'))
        Company.objects.filter(pk=self.company.pk).update(is_active=False)
        self.assertEqual(self.submit().status_code, 503)
        self.assertFalse(EnrollmentRequest.objects.exists())

    def test_requires_subscriber_session(self):
        anon = APIClient()
        self.assertEqual(anon.get('/api/portal/subscriptions/').status_code, 401)
        staff = APIClient()
        staff.force_authenticate(self.staff)
        self.assertEqual(staff.post('/api/portal/subscriptions/', {'keyno': KEY}, format='json').status_code, 403)
