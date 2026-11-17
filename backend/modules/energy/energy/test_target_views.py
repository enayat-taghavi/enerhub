"""
آزمون‌های فهرست مشترکین هدف، صفحه‌ی مشترک، داشبورد پوشش و خروجی (مرحله‌ی د۳ تا د۵)، فقط با داده‌ی ساختگی:
شمارش «تحت پوشش» در هر وضعیت درخواست، فیلترها، شاخص ۱ با شمارش دستی، «تا تاریخ»، جدایی شرکت‌ها،
مجوز، ممیزی و no-store.
"""
import io
import shutil
import tempfile
from datetime import timedelta
from decimal import Decimal
from pathlib import Path

from unittest import mock

import openpyxl
from django.core.exceptions import ImproperlyConfigured
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import AuditLog, CustomUser
from companies.models import Company, Project, ProjectSection, SectionAssignment
from energy import target_exports, target_queries
from energy.models import (EnrollmentRequest, MonthlyConsumption, Subscription, TargetExportJob, TargetImportBatch,
                           TargetSubscriber)


class TargetViewsTests(TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='energy_export_')
        override = override_settings(MEDIA_ROOT=str(Path(self.tmp, 'media')),
                                     ENERGY_EXPORT_DIR=str(Path(self.tmp, 'exports')))
        override.enable()
        self.addCleanup(override.disable)
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.a = Company.objects.create(code='EN-A', name='کارور الف')
        self.b = Company.objects.create(code='EN-B', name='کارور ب')
        for company, code in ((self.a, 'A'), (self.b, 'B')):
            project = Project.objects.create(company=company, code=f'P{code}', name=f'پروژه {code}')
            ProjectSection.objects.create(project=project, code=f'S{code}', name=f'بخش {code}')
        self.admin_a = self.user('admin_a', self.a, 'energy_admin')
        self.member_a = self.user('member_a', self.a, 'energy_member')
        self.admin_b = self.user('admin_b', self.b, 'energy_admin')
        self.now = timezone.now()
        self.batch_a = self.batch(self.a)
        # الف: ۶ مشترک هدف؛ ۵۱۰۱ تا ۵۱۰۴ در قرارداد مسکونی، ۵۱۰۵ و ۵۱۰۶ گلخانه
        self.t = {}
        for i, (contract, region, usage, area) in enumerate((
                ('residential', 501, 40, 'urban'), ('residential', 501, 40, 'urban'),
                ('residential', 502, 41, 'rural'), ('residential', 502, 40, 'urban'),
                ('greenhouse', 501, 90, 'rural'), ('greenhouse', 503, 90, 'rural')), start=1):
            self.t[i] = TargetSubscriber.objects.create(
                company=self.a, contract=contract, keyno=f'510000000{i}', name=f'مشترک {i}',
                mobile='09171234567', address=f'شیراز کوچه {i}', region_code=region, region_name=f'ناحیه {region}',
                usage_code=usage, usage_type=f'نوع {usage}', area_kind=area,
                first_batch=self.batch_a, last_batch=self.batch_a)
        MonthlyConsumption.objects.create(target=self.t[1], year=1405, month=2, volume_m3=Decimal('20.5'))
        MonthlyConsumption.objects.create(target=self.t[1], year=1405, month=1, volume_m3=Decimal('10'))
        # ۱: تأییدشده (۱۰ روز پیش)؛ ۲: تأییدشده (امروز) و یک درخواست منقضی؛ ۳: در انتظار؛ ۴: باطل‌شده؛
        # ۵: تأییدشده؛ ۶: هیچ. بیرون از فهرست: ۵۱۹۹ تأییدشده و ۵۱۹۸ در انتظار.
        self.req('5100000001', 'verified', self.now - timedelta(days=10))
        self.req('5100000002', 'expired')
        self.req('5100000002', 'verified', self.now)
        self.req('5100000003', 'pending')
        self.req('5100000004', 'voided')
        self.req('5100000005', 'verified', self.now - timedelta(days=3))
        self.req('5100000199', 'verified', self.now - timedelta(days=1))
        self.req('5100000198', 'pending')
        # ب: همان شماره‌ی ۱ با ثبت تأییدشده در شرکت ب، ولی هدف شرکت ب نیست
        self.req('5100000006', 'verified', self.now, company=self.b)
        TargetSubscriber.objects.create(company=self.b, contract='residential', keyno='5100000001',
                                        first_batch=self.batch(self.b), last_batch=TargetImportBatch.objects.last())

    def user(self, username, company, role):
        user = CustomUser.objects.create_user(username=username, password='x')
        SectionAssignment.objects.create(user=user, company=company, role=role)
        return user

    def batch(self, company):
        return TargetImportBatch.objects.create(company=company, contract='residential', file_name='l.xlsx',
                                                file_path='x', file_sha256='0' * 64, status='done')

    def req(self, keyno, status, verified_at=None, company=None):
        company = company or self.a
        sub, _ = Subscription.objects.get_or_create(company=company, keyno=keyno)
        return EnrollmentRequest.objects.create(
            company=company, subscription=sub, status=status, requested_at=self.now, last_sent_at=self.now,
            expires_at=self.now + timedelta(days=3), verified_at=verified_at)

    def api(self, user=None, company=None):
        client = APIClient()
        client.force_authenticate(user or self.admin_a)
        client.credentials(HTTP_X_COMPANY_ID=str((company or self.a).pk))
        return client

    def keynos(self, **params):
        res = self.api().get('/api/energy/targets/', params)
        self.assertEqual(res.status_code, 200, res.content)
        return [r['keyno'][-1] for r in res.data['results']]

    # ---------------------------------------------------------------- د۳: پیوند و وضعیت ثبت

    def test_registration_status_per_request_state(self):
        rows = {r.keyno[-1]: r.registration for r in target_queries.with_registration(
            TargetSubscriber.objects.filter(company=self.a))}
        self.assertEqual(rows, {'1': 'covered', '2': 'covered', '3': 'pending', '4': 'none', '5': 'covered',
                                '6': 'none'})

    # ---------------------------------------------------------------- د۴: فهرست و فیلترها

    def test_list_filters(self):
        self.assertEqual(self.keynos(), ['1', '2', '3', '4', '5', '6'])
        self.assertEqual(self.keynos(contract='greenhouse'), ['5', '6'])
        self.assertEqual(self.keynos(region='501'), ['1', '2', '5'])
        self.assertEqual(self.keynos(usage='40'), ['1', '2', '4'])
        self.assertEqual(self.keynos(area='rural'), ['3', '5', '6'])
        self.assertEqual(self.keynos(registration='covered'), ['1', '2', '5'])
        self.assertEqual(self.keynos(registration='pending'), ['3'])
        self.assertEqual(self.keynos(registration='none'), ['4', '6'])
        self.assertEqual(self.keynos(search='510000000'), ['1', '2', '3', '4', '5', '6'])
        self.assertEqual(self.keynos(search='۵۱۰۰۰۰۰۰۰۳'), ['3'])
        self.assertEqual(self.keynos(search='کوچه 4'), ['4'])
        self.assertEqual(self.keynos(registration='covered', contract='residential', region='501'), ['1', '2'])

    def test_list_rows_hide_mobile_and_address_and_bad_filters_are_rejected(self):
        res = self.api().get('/api/energy/targets/')
        self.assertNotIn('mobile', res.data['results'][0])
        self.assertNotIn('address', res.data['results'][0])
        self.assertEqual(res['Cache-Control'], 'no-store')
        for params in ({'contract': 'x'}, {'region': 'abc'}, {'area': 'x'}, {'registration': 'x'}):
            self.assertEqual(self.api().get('/api/energy/targets/', params).status_code, 400)

    def test_list_is_audited_without_rows(self):
        self.api().get('/api/energy/targets/', {'contract': 'greenhouse', 'search': 'مشترک'})
        log = AuditLog.objects.get(module='energy', details__event='TARGET_LIST')
        self.assertEqual(log.details['filters'], {'contract': 'greenhouse', 'search': True})
        self.assertEqual(log.details['count'], 2)
        self.assertNotIn('مشترک', str(log.details))

    def test_options(self):
        res = self.api(self.member_a).get('/api/energy/targets/options/')
        self.assertEqual([r['code'] for r in res.data['regions']], [501, 502, 503])
        self.assertEqual(res.data['regions'][0]['count'], 3)
        self.assertEqual([u['code'] for u in res.data['usages']], [40, 41, 90])

    def test_detail_with_consumption_and_requests_is_audited(self):
        res = self.api(self.member_a).get(f'/api/energy/targets/{self.t[2].pk}/')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['mobile'], '09171234567')
        self.assertEqual(res.data['registration'], 'covered')
        self.assertEqual([r['status'] for r in res.data['requests']], ['verified', 'expired'])
        self.assertEqual(res['Cache-Control'], 'no-store')
        first = self.api().get(f'/api/energy/targets/{self.t[1].pk}/').data
        self.assertEqual([(c['year'], c['month'], c['volume_m3']) for c in first['consumptions']],
                         [(1405, 1, '10.000'), (1405, 2, '20.500')])
        self.assertEqual(AuditLog.objects.filter(module='energy', details__event='TARGET_VIEW').count(), 2)

    # ---------------------------------------------------------------- شاخص ۱

    def test_coverage_matches_manual_count(self):
        data = self.api(self.member_a).get('/api/energy/targets/coverage/').data
        # دستی: الف ۶ هدف، تحت پوشش ۱ و ۲ و ۵
        self.assertEqual(data['total'], {'targets': 6, 'covered': 3, 'percent': 50.0})
        self.assertEqual([(c['contract'], c['targets'], c['covered'], c['percent']) for c in data['contracts']],
                         [('residential', 4, 2, 50.0), ('greenhouse', 2, 1, 50.0)])
        self.assertEqual([(r['code'], r['targets'], r['covered'], r['percent']) for r in data['regions']],
                         [(501, 3, 3, 100.0), (502, 2, 0, 0.0), (503, 1, 0, 0.0)])
        self.assertEqual([(u['code'], u['covered']) for u in data['usages']], [(40, 2), (41, 0), (90, 1)])
        self.assertEqual(data['registered_outside'], 1)     # ۵۱۹۹؛ ۵۱۹۸ هنوز در انتظار است

    def test_coverage_rows_add_up_with_unknown_region_and_usage(self):
        # مشترک بی‌ناحیه و بی‌نوع مصرف از جدول‌های تفکیکی نمی‌افتد؛ ردیف «نامشخص» در پایان می‌آید
        TargetSubscriber.objects.create(
            company=self.a, contract='greenhouse', keyno='5100000007', name='مشترک ۷',
            first_batch=self.batch_a, last_batch=self.batch_a)
        data = self.api(self.member_a).get('/api/energy/targets/coverage/').data
        self.assertEqual(data['total']['targets'], 7)
        for key in ('regions', 'usages'):
            rows = data[key]
            self.assertEqual(sum(r['targets'] for r in rows), 7)
            self.assertEqual(sum(r['covered'] for r in rows), data['total']['covered'])
            self.assertEqual((rows[-1]['code'], rows[-1]['name'], rows[-1]['targets'], rows[-1]['percent']),
                             (None, 'نامشخص', 1, 0.0))

    def test_coverage_until_date(self):
        until = (timezone.localdate() - timedelta(days=5)).isoformat()
        data = self.api().get('/api/energy/targets/coverage/', {'until': until}).data
        self.assertEqual(data['until'], until)
        self.assertEqual(data['total']['covered'], 1)         # فقط ۱ (۱۰ روز پیش)
        self.assertEqual(data['registered_outside'], 0)
        self.assertEqual(self.api().get('/api/energy/targets/coverage/', {'until': '1405-13-01'}).status_code, 400)

    def test_coverage_of_empty_company(self):
        empty = Company.objects.create(code='EN-C', name='کارور ج')
        project = Project.objects.create(company=empty, code='PC', name='پروژه ج')
        ProjectSection.objects.create(project=project, code='SC', name='بخش ج')
        user = self.user('admin_c', empty, 'energy_admin')
        data = self.api(user, empty).get('/api/energy/targets/coverage/').data
        self.assertEqual(data['total'], {'targets': 0, 'covered': 0, 'percent': None})

    # ---------------------------------------------------------------- خروجی

    def start_export(self, user=None, **filters):
        with self.captureOnCommitCallbacks(execute=False):
            return self.api(user).post('/api/energy/targets/exports/', filters, format='json')

    def download(self, job_id, user=None):
        return self.api(user).get(f'/api/energy/targets/exports/{job_id}/download/')

    def test_export_job_with_filters_two_header_rows_and_audit(self):
        res = self.start_export(registration='covered', search='510')
        self.assertEqual(res.status_code, 202, res.content)
        self.assertEqual((res.data['status'], res.data['total_rows'], res.data['file_available']),
                         ('pending', 3, False))
        self.assertEqual(self.download(res.data['id']).status_code, 409)
        self.assertTrue(target_exports.run_job(res.data['id']))
        status = self.api().get(f'/api/energy/targets/exports/{res.data["id"]}/').data
        self.assertEqual((status['status'], status['progress'], status['rows_written'], status['file_available']),
                         ('done', 100, 3, True))
        got = self.download(res.data['id'])
        self.assertEqual(got.status_code, 200)
        self.assertEqual(got['Cache-Control'], 'no-store')
        ws = openpyxl.load_workbook(io.BytesIO(b''.join(got.streaming_content)), read_only=True).worksheets[0]
        rows = [list(r) for r in ws.iter_rows(values_only=True)]
        self.assertEqual(rows[0][:2], ['شماره اشتراک', 'نام'])
        self.assertEqual(rows[1][:2], ['keyno', 'name'])
        self.assertEqual([r[0] for r in rows[2:]], ['5100000001', '5100000002', '5100000005'])
        self.assertEqual(rows[2][3], 'تحت پوشش')
        log = AuditLog.objects.get(module='energy', details__event='TARGET_EXPORT')
        self.assertEqual((log.action, log.details['count'], log.details['filters']),
                         ('EXPORT', 3, {'registration': 'covered', 'search': True}))
        self.assertTrue(AuditLog.objects.filter(module='energy', details__event='TARGET_EXPORT_DOWNLOAD').exists())
        # فایل بیرون از MEDIA_ROOT است و نیمه‌کاره‌ای نمانده
        self.assertEqual([p.name for p in Path(self.tmp).rglob('*') if p.is_file()],
                         [Path(TargetExportJob.objects.get().file_path).name])

    def test_export_rules(self):
        self.assertEqual(self.start_export(contract='x').status_code, 400)
        first = self.start_export()
        self.assertEqual(first.status_code, 202)
        again = self.start_export()
        self.assertEqual((again.status_code, again.data['code']), (409, 'EXPORT_IN_PROGRESS'))
        # خروجی هر کاربر فقط برای خودش است، حتی در همان شرکت
        other = self.user('admin_a2', self.a, 'energy_admin')
        self.assertEqual(self.api(other).get(f'/api/energy/targets/exports/{first.data["id"]}/').status_code, 404)
        self.assertEqual(self.download(first.data['id'], other).status_code, 404)
        self.assertEqual(self.api(other).get('/api/energy/targets/exports/').data, [])
        self.assertEqual(self.api(self.admin_b, self.b).get(
            f'/api/energy/targets/exports/{first.data["id"]}/').status_code, 404)

    def test_scheduler_fails_dead_jobs_and_removes_old_files(self):
        res = self.start_export()
        job_id = res.data['id']
        target_exports.run_job(job_id)
        job = TargetExportJob.objects.get(pk=job_id)
        path = target_exports.file_of(job)
        self.assertTrue(path.is_file())
        stuck = self.start_export(user=self.admin_a)        # کار قبلی تمام شده، پس این یکی پذیرفته می‌شود
        self.assertEqual(stuck.status_code, 202)
        now = timezone.now()
        # هنوز تازه: نه مرده است و نه فایلش پاک می‌شود
        self.assertEqual(target_exports.scheduler_step(now, now.date()), 0)
        later = now + timedelta(hours=25)
        self.assertEqual(target_exports.scheduler_step(later, later.date()), 2)
        self.assertFalse(path.exists())
        job.refresh_from_db()
        self.assertIsNotNone(job.file_removed_at)
        self.assertFalse(self.api().get(f'/api/energy/targets/exports/{job_id}/').data['file_available'])
        self.assertEqual(self.download(job_id).status_code, 410)
        self.assertEqual(TargetExportJob.objects.get(pk=stuck.data['id']).status, 'failed')
        # ردیف کارها می‌ماند؛ فقط فایل رونوشت پاک شد
        self.assertEqual(TargetExportJob.objects.count(), 2)

    def test_superseded_run_writes_nothing(self):
        res = self.start_export()
        job_id = res.data['id']
        TargetExportJob.objects.filter(pk=job_id).update(status='failed')   # زمان‌بند آن را مرده دانسته
        self.assertFalse(target_exports.run_job(job_id))
        self.assertEqual([p for p in Path(self.tmp).rglob('*') if p.is_file()], [])

    # ---------------------------------------------------------------- جدایی و مجوز

    def test_companies_are_isolated(self):
        client_b = self.api(self.admin_b, self.b)
        self.assertEqual([r['keyno'] for r in client_b.get('/api/energy/targets/').data['results']],
                         ['5100000001'])
        # شماره‌ی ۱ در ب ثبت تأییدشده ندارد (ثبت تأییدشده‌ی ب برای ۶ است و ثبت ۱ در الف به ب نمی‌رسد)
        self.assertEqual(client_b.get('/api/energy/targets/').data['results'][0]['registration'], 'none')
        self.assertEqual(client_b.get(f'/api/energy/targets/{self.t[1].pk}/').status_code, 404)
        coverage_b = client_b.get('/api/energy/targets/coverage/').data
        self.assertEqual((coverage_b['total']['covered'], coverage_b['registered_outside']), (0, 1))
        self.assertEqual(self.api(self.admin_b, self.a).get('/api/energy/targets/').status_code, 403)

    def test_permissions(self):
        outsider = CustomUser.objects.create_user(username='outsider', password='x')
        for url in ('/api/energy/targets/', '/api/energy/targets/coverage/', '/api/energy/targets/options/',
                    f'/api/energy/targets/{self.t[1].pk}/', '/api/energy/targets/exports/'):
            self.assertEqual(self.api(outsider).get(url).status_code, 403, url)
        self.assertEqual(self.api(self.member_a).get('/api/energy/targets/').status_code, 200)
        # خروجی فقط برای مدیر انرژی
        self.assertEqual(self.start_export(user=self.member_a).status_code, 403)
        self.assertEqual(self.api(self.member_a).get('/api/energy/targets/exports/').status_code, 403)

    # ---------------------------------------------------------------- یافته‌های بازبین‌ها

    def test_bad_filter_values_are_400_not_500(self):
        for params in ({'region': '²'}, {'usage': '١٢'}, {'region': '1' * 10}):
            self.assertEqual(self.api().get('/api/energy/targets/', params).status_code, 400, params)
        for body in ({'contract': ['a']}, {'area': {'x': 1}}, {'registration': True}):
            self.assertEqual(self.start_export(**body).status_code, 400, body)
        self.assertEqual(self.start_export(region=501).status_code, 202)
        for until in ('9999-12-31', '0001-01-01', 'x'):
            self.assertEqual(self.api().get('/api/energy/targets/coverage/', {'until': until}).status_code, 400)

    def test_concurrent_second_export_is_refused_by_constraint(self):
        self.assertEqual(self.start_export().status_code, 202)
        with mock.patch('energy.target_exports.TargetExportJob.objects.filter') as filt:
            filt.return_value.exists.return_value = False
            with self.assertRaises(target_exports.ExportInProgress):
                target_exports.create_job(self.a, self.admin_a, {})
        self.assertEqual(TargetExportJob.objects.count(), 1)

    def test_export_dir_must_not_overlap_import_dir(self):
        with override_settings(ENERGY_IMPORT_DIR=str(Path(self.tmp, 'exports', 'x'))):
            with self.assertRaises(ImproperlyConfigured):
                target_exports.export_root()
