"""
آزمون‌های ورود فهرست مشترکین هدف (مرحله‌ی د۲) فقط با داده‌ی ساختگی همین آزمون: سرستون با نام، قاعده‌ی ماه‌ها،
ردیف خطادار، ورود دوباره بدون تکرار، جدایی شرکت‌ها، مجوز، حصار مدیر کل، بازیابی پس از خاموشی و دستور مدیریتی.
"""
import io
import shutil
import tempfile
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path

import openpyxl
from unittest import mock

from django.core.exceptions import ImproperlyConfigured
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import AuditLog, CustomUser
from accounts.superuser_fence import is_fenced_write
from companies.models import Company, Project, ProjectSection, SectionAssignment
from energy import targets
from energy.models import MonthlyConsumption, TargetImportBatch, TargetSubscriber

HEADER = ['اشتراک', 'نام', 'موبايل', 'روستا', 'فرکانس', 'آدرس', 'نوع مصرف', 'کد نوع مصرف', 'تعداد واحد',
          'ظرفيت', 'حداکثر مصرف ساعتي', 'نوع فعاليت', 'زيربنا', 'شهري/روستايي', 'سازمان حمايتي', 'وضعيت',
          'شناسه قبض', 'کد ناحيه', 'ناحيه', 'حوزه', 'تاريخ شروع مصرف', 'تاريخ آخرين قرائت']
MONTHS = ['فروردین 1405', 'اردیبهشت 1405', 'خرداد 1405', 'تیر 1405']


def subscriber_row(keyno, volumes, last_reading=14050228, mobile=9171234567, name='مجتمع مسکوني نمونه '):
    return [keyno, name, mobile, None, 'C', 'شيراز  خيابان  يك', 'خانگي', 40, 2, 10, 4.5, 'خانگي', 200,
            'شهري', None, 1, '1000%s' % str(keyno)[-3:], 501, 'شيراز ', 1, 13940715, last_reading] + list(volumes)


def workbook_bytes(rows, header=None):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(header or HEADER + MONTHS)
    for row in rows:
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


class _MediaMixin:
    def setUp(self):
        super().setUp()
        self.tmp = tempfile.mkdtemp(prefix='energy_import_')
        self.media = str(Path(self.tmp, 'media'))
        self.imports = str(Path(self.tmp, 'private'))
        override = override_settings(MEDIA_ROOT=self.media, ENERGY_IMPORT_DIR=self.imports)
        override.enable()
        self.addCleanup(override.disable)
        self.addCleanup(shutil.rmtree, self.tmp, True)


class ParseTests(TestCase):
    def test_header_by_name_with_arabic_letters_and_unknown_columns(self):
        mapping = targets.parse_header(['ستون اضافه', 'اشتراك', 'موبايل', '1403 اسفند', 'فروردين‌1404', None])
        self.assertEqual(mapping['columns'], {1: 'keyno', 2: 'mobile'})
        self.assertEqual(mapping['months'], {3: (1403, 12), 4: (1404, 1)})
        self.assertEqual(mapping['unknown'], ['ستون اضافه'])

    def test_duplicate_column_is_file_error(self):
        with self.assertRaises(targets.ImportFileError):
            targets.parse_header(['اشتراک', 'فروردین 1402', 'فروردین ۱۴۰۲'])

    def test_month_rule_and_value_normalisation(self):
        mapping = targets.parse_header(HEADER + MONTHS)
        # آخرین قرائت اردیبهشت ۱۴۰۵: صفر فروردین (پیش از آن) می‌ماند، صفر خرداد نه، عدد غیرصفر تیر می‌ماند
        keyno, fields, volumes, warnings = targets.parse_row(
            subscriber_row(5100000001, [0, 120.12345, 0, 7]), mapping)
        self.assertEqual(keyno, '5100000001')
        self.assertEqual(volumes, [(1405, 1, Decimal('0.000')), (1405, 2, Decimal('120.123')),
                                   (1405, 4, Decimal('7.000'))])
        self.assertEqual(fields['mobile'], '09171234567')
        self.assertEqual(fields['name'], 'مجتمع مسکونی نمونه')
        self.assertEqual(fields['address'], 'شیراز خیابان یک')
        self.assertEqual(fields['area_kind'], 'urban')
        self.assertEqual(fields['region_name'], 'شیراز')
        self.assertEqual(fields['consumption_start'], date(2015, 10, 7))
        self.assertEqual(fields['last_reading'], date(2026, 5, 18))
        self.assertEqual(fields['max_hourly'], Decimal('4.500'))
        self.assertEqual(warnings, [])

    def test_empty_cells_and_no_last_reading(self):
        mapping = targets.parse_header(HEADER + MONTHS)
        _k, fields, volumes, _w = targets.parse_row(subscriber_row(5100000002, [None, 0, '', 5], last_reading=0),
                                                    mapping)
        self.assertIsNone(fields['last_reading'])
        self.assertEqual(volumes, [(1405, 4, Decimal('5.000'))])

    def test_bad_mobile_or_date_is_warning_not_error(self):
        mapping = targets.parse_header(HEADER + MONTHS)
        row = subscriber_row(5100000003, [1, 2, 3, 4], mobile=0)
        _k, fields, _v, warnings = targets.parse_row(row, mapping)
        self.assertEqual(fields['mobile'], '')
        self.assertEqual(warnings, [])
        row = subscriber_row(5100000003, [1, 2, 3, 4], mobile=12345)
        row[20] = 13941399
        _k, fields, _v, warnings = targets.parse_row(row, mapping)
        self.assertEqual(fields['mobile'], '')
        self.assertIsNone(fields['consumption_start'])
        self.assertEqual(len(warnings), 2)

    def test_row_errors(self):
        mapping = targets.parse_header(HEADER + MONTHS)
        for row in (subscriber_row('51x', [1, 2, 3, 4]), subscriber_row(5100000004, [1, -2, 3, 4]),
                    subscriber_row(5100000004, [1, 'abc', 3, 4]), subscriber_row(None, [1, 2, 3, 4])):
            with self.assertRaises(targets.ImportRowError):
                targets.parse_row(row, mapping)


class ImportApiTests(_MediaMixin, TestCase):
    def setUp(self):
        super().setUp()
        self.a = Company.objects.create(code='EN-A', name='کارور الف')
        self.b = Company.objects.create(code='EN-B', name='کارور ب')
        for company, code in ((self.a, 'A'), (self.b, 'B')):
            project = Project.objects.create(company=company, code=f'P{code}', name=f'پروژه {code}')
            ProjectSection.objects.create(project=project, code=f'S{code}', name=f'بخش {code}')
        self.admin_a = CustomUser.objects.create_user(username='admin_a', password='x')
        SectionAssignment.objects.create(user=self.admin_a, company=self.a, role='energy_admin')
        self.admin_b = CustomUser.objects.create_user(username='admin_b', password='x')
        SectionAssignment.objects.create(user=self.admin_b, company=self.b, role='energy_admin')
        self.member_a = CustomUser.objects.create_user(username='member_a', password='x')
        SectionAssignment.objects.create(user=self.member_a, company=self.a, role='energy_member')
        self.rows = [subscriber_row(5100000000 + i, [10 + i, 20, 0, 0]) for i in range(1, 6)]

    def api(self, user, company):
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_COMPANY_ID=str(company.pk))
        return client

    def upload(self, content, user=None, company=None, contract='residential', name='list.xlsx'):
        with self.captureOnCommitCallbacks(execute=False):
            return self.api(user or self.admin_a, company or self.a).post(
                '/api/energy/targets/imports/',
                {'contract': contract, 'file': SimpleUploadedFile(name, content)}, format='multipart')

    def import_now(self, content, **kwargs):
        res = self.upload(content, **kwargs)
        self.assertEqual(res.status_code, 202, res.content)
        self.assertTrue(targets.run_batch(res.data['id']))
        return res, TargetImportBatch.objects.get(pk=res.data['id'])

    def test_full_import_counts_and_audit(self):
        res, batch = self.import_now(workbook_bytes(self.rows))
        self.assertEqual(batch.status, 'done')
        self.assertEqual((batch.rows_total, batch.rows_ok, batch.rows_error), (5, 5, 0))
        self.assertEqual(batch.targets_created, 5)
        # هر مشترک: فروردین و اردیبهشت (تا آخرین قرائت)؛ صفرهای خرداد و تیر ذخیره نمی‌شود
        self.assertEqual(batch.consumption_created, 10)
        self.assertEqual(MonthlyConsumption.objects.filter(target__company=self.a).count(), 10)
        target = TargetSubscriber.objects.get(company=self.a, keyno='5100000001')
        self.assertEqual((target.contract, target.first_batch_id, target.last_batch_id),
                         ('residential', batch.pk, batch.pk))
        # فایل بیرون از MEDIA_ROOT است و از مسیر /media/ دیده نمی‌شود
        self.assertTrue(Path(self.imports, batch.file_path).is_file())
        self.assertEqual(list(Path(self.tmp).rglob('*.xlsx')), [Path(self.imports, batch.file_path)])
        self.assertTrue(AuditLog.objects.filter(module='energy', details__event='TARGET_IMPORT_UPLOAD').exists())
        self.assertTrue(AuditLog.objects.filter(module='energy', details__event='TARGET_IMPORT_DONE').exists())

    def test_reimport_same_file_creates_nothing(self):
        content = workbook_bytes(self.rows)
        _res, first = self.import_now(content)
        res, second = self.import_now(content)
        self.assertEqual(res.data['same_file_batch'], first.pk)
        self.assertEqual((second.targets_created, second.targets_updated, second.targets_unchanged), (0, 0, 5))
        self.assertEqual((second.consumption_created, second.consumption_updated, second.consumption_unchanged),
                         (0, 0, 10))
        self.assertEqual(TargetSubscriber.objects.filter(company=self.a).count(), 5)
        self.assertEqual(MonthlyConsumption.objects.filter(target__company=self.a).count(), 10)
        target = TargetSubscriber.objects.get(company=self.a, keyno='5100000001')
        self.assertEqual((target.first_batch_id, target.last_batch_id), (first.pk, second.pk))

    def test_newer_file_replaces_values_but_empty_cells_erase_nothing(self):
        self.import_now(workbook_bytes(self.rows))
        rows = [list(r) for r in self.rows]
        rows[0][22] = 999          # فروردین عوض شد
        rows[0][23] = None         # اردیبهشت خالی: مقدار قبلی می‌ماند
        rows[0][1] = None          # نام خالی: نام قبلی می‌ماند
        rows[1][5] = 'نشانی تازه'   # نشانی عوض شد
        _res, batch = self.import_now(workbook_bytes(rows))
        self.assertEqual((batch.targets_updated, batch.targets_unchanged), (1, 4))
        self.assertEqual((batch.consumption_updated, batch.consumption_unchanged), (1, 8))
        target = TargetSubscriber.objects.get(company=self.a, keyno='5100000001')
        self.assertEqual(target.name, 'مجتمع مسکونی نمونه')
        volumes = dict(((c.year, c.month), c.volume_m3) for c in target.consumptions.all())
        self.assertEqual(volumes, {(1405, 1): Decimal('999.000'), (1405, 2): Decimal('20.000')})

    def test_row_errors_are_reported_and_rest_imported(self):
        rows = self.rows + [subscriber_row(5100000001, [1, 2, 3, 4]), subscriber_row(5100000009, [1, -1, 0, 0]),
                            [None] * 26]
        _res, batch = self.import_now(workbook_bytes(rows))
        self.assertEqual((batch.rows_total, batch.rows_ok, batch.rows_error), (7, 5, 2))
        detail = self.api(self.admin_a, self.a).get(f'/api/energy/targets/imports/{batch.pk}/').data
        self.assertEqual([e['row'] for e in detail['errors']], [7, 8])
        self.assertIn('تکراری', detail['errors'][0]['message'])
        self.assertTrue(AuditLog.objects.filter(module='energy', details__event='TARGET_IMPORT_VIEW').exists())

    def test_keyno_in_other_contract_is_row_error(self):
        self.import_now(workbook_bytes(self.rows[:2]))
        _res, batch = self.import_now(workbook_bytes(self.rows), contract='greenhouse')
        self.assertEqual((batch.rows_ok, batch.rows_error, batch.targets_created), (3, 2, 3))
        self.assertEqual(TargetSubscriber.objects.get(company=self.a, keyno='5100000001').contract, 'residential')

    def test_companies_are_isolated(self):
        _res, batch = self.import_now(workbook_bytes(self.rows))
        _res, batch_b = self.import_now(workbook_bytes(self.rows), user=self.admin_b, company=self.b)
        self.assertEqual(batch_b.targets_created, 5)
        self.assertEqual(TargetSubscriber.objects.count(), 10)
        client_b = self.api(self.admin_b, self.b)
        self.assertEqual(client_b.get(f'/api/energy/targets/imports/{batch.pk}/').status_code, 404)
        listing_b = client_b.get('/api/energy/targets/imports/').data
        self.assertEqual([b['id'] for b in listing_b['results']], [batch_b.pk])
        self.assertIsNone(listing_b['active'])
        # مدیر شرکت ب با سرستون شرکت الف هم چیزی نمی‌بیند (مجوز در همان شرکت لازم است)
        self.assertEqual(self.api(self.admin_b, self.a).get('/api/energy/targets/imports/').status_code, 403)

    def test_permission_and_fence(self):
        self.assertEqual(self.upload(workbook_bytes(self.rows), user=self.member_a).status_code, 403)
        self.assertEqual(self.api(self.member_a, self.a).get('/api/energy/targets/imports/').status_code, 403)
        self.assertTrue(is_fenced_write('POST', '/api/energy/targets/imports/'))

    def test_one_active_import_per_company(self):
        first = self.upload(workbook_bytes(self.rows))
        self.assertEqual(first.status_code, 202)
        # دسته‌ی در جریان جدا از صفحه‌بندی در فهرست می‌آید (صفحه‌ی ۲ هم آن را دارد)
        listing = self.api(self.admin_a, self.a).get('/api/energy/targets/imports/', {'page_size': 1, 'page': 1})
        self.assertEqual(listing.data['active']['id'], first.data['id'])
        res = self.upload(workbook_bytes(self.rows))
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.data['code'], 'IMPORT_IN_PROGRESS')
        self.assertEqual(self.upload(workbook_bytes(self.rows), user=self.admin_b, company=self.b).status_code, 202)

    def test_bad_files_rejected_and_not_stored(self):
        self.assertEqual(self.upload(b'not an excel file').status_code, 400)
        self.assertEqual(self.upload(workbook_bytes(self.rows), name='list.csv').status_code, 400)
        res = self.upload(workbook_bytes(self.rows, header=['نام', 'موبایل']))
        self.assertEqual(res.status_code, 400)
        self.assertIn('اشتراک', str(res.data['file']))
        self.assertEqual(self.upload(workbook_bytes(self.rows), contract='other').status_code, 400)
        self.assertEqual(TargetImportBatch.objects.count(), 0)
        self.assertEqual(list(Path(self.tmp).rglob('*.xlsx')), [])

    def test_stale_batch_is_rerun_by_scheduler_and_old_run_stops(self):
        res = self.upload(workbook_bytes(self.rows))
        batch_id = res.data['id']
        # رشته‌ی اول دسته را برداشت و مرد (نبض کهنه)
        attempt = targets._claim(batch_id, timezone.now())
        TargetImportBatch.objects.filter(pk=batch_id).update(heartbeat_at=timezone.now() - timedelta(minutes=10))
        self.assertEqual(targets.scheduler_step(timezone.now(), None), 1)
        batch = TargetImportBatch.objects.get(pk=batch_id)
        self.assertEqual((batch.status, batch.attempts, batch.targets_created), ('done', 2, 5))
        # اجرای قدیمی دیگر نه نبض می‌نویسد و نه داده
        with self.assertRaises(targets._Superseded):
            targets._heartbeat(batch_id, attempt, 50, {}, [])
        stale = TargetImportBatch.objects.select_related('company').get(pk=batch_id)
        mapping = targets.parse_header(HEADER + MONTHS)
        keyno, fields, volumes, _w = targets.parse_row(subscriber_row(5100000099, [1, 2, 0, 0]), mapping)
        with self.assertRaises(targets._Superseded):
            targets._write_chunk(stale, attempt, [(2, keyno, fields, volumes)], {}, lambda *a: None)
        self.assertFalse(TargetSubscriber.objects.filter(keyno='5100000099').exists())
        self.assertEqual(targets.scheduler_step(timezone.now(), None), 0)

    def test_import_dir_inside_media_is_refused(self):
        with override_settings(ENERGY_IMPORT_DIR=str(Path(self.media, 'energy_imports'))):
            with self.assertRaises(ImproperlyConfigured):
                targets.import_root()

    def test_failure_keeps_partial_counters(self):
        res = self.upload(workbook_bytes(self.rows + [subscriber_row(5100000001, [1, 2, 3, 4])]))
        with mock.patch.object(targets, '_upsert_consumption', side_effect=RuntimeError('boom')):
            self.assertTrue(targets.run_batch(res.data['id']))
        batch = TargetImportBatch.objects.get(pk=res.data['id'])
        self.assertEqual((batch.status, batch.rows_total, batch.rows_error), ('failed', 6, 1))
        self.assertEqual(len(batch.errors), 1)

    def test_gives_up_after_max_attempts(self):
        res = self.upload(workbook_bytes(self.rows))
        TargetImportBatch.objects.filter(pk=res.data['id']).update(status='running', attempts=targets.MAX_ATTEMPTS,
                                                                    heartbeat_at=timezone.now() - timedelta(hours=1))
        self.assertFalse(targets.run_batch(res.data['id']))
        self.assertEqual(TargetImportBatch.objects.get(pk=res.data['id']).status, 'failed')

    def test_management_command(self):
        path = Path(self.tmp, 'source.xlsx')
        path.write_bytes(workbook_bytes(self.rows))
        out = io.StringIO()
        call_command('energy_import_targets', str(path), company='EN-A', contract='residential', user='admin_a',
                     stdout=out)
        self.assertIn('done', out.getvalue())
        self.assertEqual(TargetSubscriber.objects.filter(company=self.a).count(), 5)
