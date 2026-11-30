"""
بایگانی، گام ه (طرح Documents/Company_Archive/plan.md): یادآوری سررسید مدارک در زمان‌بند
(مرحله‌های ۳۰ روز، ۷ روز و منقضی، بی تکرار، گیرندهٔ محرمانه، صفر شدن با تغییر تاریخ) و ساخت آفلاین با
فایل بارگذاری موقت (`file_upload_id`).
"""
import hashlib
import shutil
import tempfile
import uuid
from datetime import date, timedelta
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from attachments.models import StagedUpload
from archive.expiry import NOTIFICATION_TYPE, send_expiry_notices, target_stage
from archive.models import CompanyDocument
from companies.models import Company, SectionAssignment, UserCompanyAccess

User = get_user_model()
DOCS = '/api/archive/documents/'
UPLOADS = '/api/uploads/'
PDF = b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<<\n/Type /Catalog\n>>\nendobj\ntrailer\n<<\n/Root 1 0 R\n>>\n%%EOF'
TODAY = date(2026, 11, 30)


def _file(name='doc.pdf'):
    return SimpleUploadedFile(name, b'%PDF-1.4 test', content_type='application/pdf')


class _Base(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._tmp_media = tempfile.mkdtemp()
        cls._media_override = override_settings(MEDIA_ROOT=cls._tmp_media)
        cls._media_override.enable()

    @classmethod
    def tearDownClass(cls):
        try:
            cls._media_override.disable()
        finally:
            shutil.rmtree(cls._tmp_media, ignore_errors=True)
        super().tearDownClass()

    def setUp(self):
        self.co = Company.objects.create(code='EXA', name='شرکت انقضا', national_id='14001112223', is_active=True)
        self.writer = User.objects.create_user(username='exp_writer', password='Password123!')
        self.reader = User.objects.create_user(username='exp_reader', password='Password123!')
        self.conf = User.objects.create_user(username='exp_conf', password='Password123!')
        self.inactive = User.objects.create_user(username='exp_off', password='Password123!', is_active=False)
        self.root = User.objects.create_superuser(username='exp_root', password='Password123!')
        UserCompanyAccess.objects.create(user=self.writer, company=self.co, is_default=True,
                                         section_levels={'docs_archive': 'write'})
        UserCompanyAccess.objects.create(user=self.reader, company=self.co, is_default=True,
                                         section_levels={'docs_archive': 'read'})
        UserCompanyAccess.objects.create(user=self.conf, company=self.co, is_default=True,
                                         section_levels={'docs_archive': 'write', 'docs_confidential': 'write'})
        UserCompanyAccess.objects.create(user=self.inactive, company=self.co, is_default=True,
                                         section_levels={'docs_archive': 'write'})

    def _doc(self, days, **kw):
        defaults = {'company': self.co, 'document_type': 'other', 'title': 'پروانه', 'file': _file(),
                    'expiry_date': TODAY + timedelta(days=days)}
        defaults.update(kw)
        return CompanyDocument.objects.create(**defaults)


@mock.patch('notifications.services.notify_users')
class ArchiveExpiryNoticeTests(_Base):
    def _run(self, notify, today=TODAY):
        notify.reset_mock()
        count = send_expiry_notices(today)
        return count, [c.kwargs | {'user_ids': c.args[0]} for c in notify.call_args_list]

    def test_target_stage_bounds(self, _notify):
        self.assertEqual(target_stage(TODAY + timedelta(days=31), TODAY), 0)
        self.assertEqual(target_stage(TODAY + timedelta(days=30), TODAY), 1)
        self.assertEqual(target_stage(TODAY + timedelta(days=8), TODAY), 1)
        self.assertEqual(target_stage(TODAY + timedelta(days=7), TODAY), 2)
        self.assertEqual(target_stage(TODAY, TODAY), 2)
        self.assertEqual(target_stage(TODAY - timedelta(days=1), TODAY), 3)

    def test_stages_one_two_three_each_sent_once(self, notify):
        doc = self._doc(30)
        far = self._doc(31)
        count, calls = self._run(notify)
        self.assertEqual(count, 1)
        self.assertEqual(len(calls), 1)
        call = calls[0]
        self.assertEqual(call['user_ids'], sorted([self.writer.id, self.conf.id]))
        self.assertEqual(call['notification_type'], NOTIFICATION_TYPE)
        self.assertEqual(call['target_model'], 'CompanyDocument')
        self.assertEqual(call['target_id'], doc.id)
        self.assertEqual(call['url'], f'/app/archive/{doc.id}')
        self.assertEqual(call['company_id'], self.co.id)
        self.assertEqual(call['title'], 'سررسید مدرک نزدیک است')
        self.assertIn('پروانه', call['message'])
        self.assertIn('۳۰ روز مانده', call['message'])
        doc.refresh_from_db()
        far.refresh_from_db()
        self.assertEqual((doc.expiry_notice_stage, far.expiry_notice_stage), (1, 0))
        far.delete()

        # دور بعد همان روز: تکرار نمی‌شود
        self.assertEqual(self._run(notify)[0], 0)
        notify.assert_not_called()

        # ۷ روز مانده: مرحلهٔ ۲
        count, calls = self._run(notify, TODAY + timedelta(days=23))
        self.assertEqual(count, 1)
        doc.refresh_from_db()
        self.assertEqual(doc.expiry_notice_stage, 2)
        self.assertIn('۷ روز مانده', calls[0]['message'])

        # پس از انقضا: مرحلهٔ ۳ با عنوان «منقضی شد»، و پس از آن هیچ
        count, calls = self._run(notify, TODAY + timedelta(days=32))
        self.assertEqual(count, 1)
        self.assertEqual(calls[0]['title'], 'مدرک منقضی شد')
        self.assertIn('۲ روز گذشته', calls[0]['message'])
        doc.refresh_from_db()
        self.assertEqual(doc.expiry_notice_stage, 3)
        self.assertEqual(self._run(notify, TODAY + timedelta(days=40))[0], 0)

    def test_intermediate_stages_are_skipped(self, notify):
        doc = self._doc(-3)
        count, calls = self._run(notify)
        self.assertEqual(count, 1)
        self.assertEqual(calls[0]['title'], 'مدرک منقضی شد')
        doc.refresh_from_db()
        self.assertEqual(doc.expiry_notice_stage, 3)

    def test_confidential_goes_only_to_confidential_writers(self, notify):
        self._doc(5, is_confidential=True)
        _count, calls = self._run(notify)
        self.assertEqual(calls[0]['user_ids'], [self.conf.id])

    def test_deleted_superseded_and_undated_are_skipped(self, notify):
        from django.utils import timezone
        deleted = self._doc(5)
        deleted.deleted_at = timezone.now()
        deleted.save(update_fields=['deleted_at'])
        self._doc(5, is_superseded=True)
        self._doc(0, expiry_date=None)
        self.assertEqual(self._run(notify)[0], 0)
        notify.assert_not_called()

    def test_no_recipients_still_advances_stage(self, notify):
        UserCompanyAccess.objects.filter(company=self.co).delete()
        doc = self._doc(5)
        self.assertEqual(self._run(notify)[0], 1)
        notify.assert_not_called()
        doc.refresh_from_db()
        self.assertEqual(doc.expiry_notice_stage, 2)

    def test_changing_expiry_date_resets_stage(self, notify):
        doc = self._doc(5)
        self._run(notify)
        doc.refresh_from_db()
        self.assertEqual(doc.expiry_notice_stage, 2)
        api = APIClient()
        api.force_authenticate(self.writer)
        same = api.patch(f'{DOCS}{doc.id}/', {'title': 'پروانهٔ تازه'}, format='json')
        self.assertEqual(same.status_code, 200, same.content)
        doc.refresh_from_db()
        self.assertEqual(doc.expiry_notice_stage, 2)
        res = api.patch(f'{DOCS}{doc.id}/', {'expiry_date': '1406/06/01'}, format='json')
        self.assertEqual(res.status_code, 200, res.content)
        doc.refresh_from_db()
        self.assertEqual(doc.expiry_notice_stage, 0)


class ArchiveLinkOnlyUserTests(_Base):
    """کاربر با سطح بایگانی بی عضویت شرکت (حالت محدود استودیو) با سرآیند شرکت ۴۰۳ ضدجعل نمی‌گیرد."""

    def test_link_only_reader_lists_with_company_header(self):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f'Bearer {AccessToken.for_user(self.reader)}',
                        HTTP_X_COMPANY_ID=str(self.co.id))
        self.assertFalse(SectionAssignment.objects.filter(user=self.reader).exists())
        res = api.get('/api/archive/documents/', {'company_id': self.co.id})
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(api.get('/api/archive/documents/projects/', {'company_id': self.co.id}).status_code, 200)
        outsider = User.objects.create_user(username='exp_outsider', password='Password123!')
        api.credentials(HTTP_AUTHORIZATION=f'Bearer {AccessToken.for_user(outsider)}',
                        HTTP_X_COMPANY_ID=str(self.co.id))
        self.assertEqual(api.get('/api/archive/documents/', {'company_id': self.co.id}).status_code, 403)


class ArchiveStagedCreateTests(_Base):
    def _api(self, user):
        # سرآیند شرکت فعال عضویت می‌خواهد (انتساب فعال)؛ ردیف تنهای UserCompanyAccess عضویت نیست
        SectionAssignment.objects.get_or_create(user=user, company=self.co, defaults={'role': 'employee'})
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f'Bearer {AccessToken.for_user(user)}', HTTP_X_COMPANY_ID=str(self.co.id))
        return api

    def _stage(self, api, content=PDF):
        upload_id = str(uuid.uuid4())
        res = api.post(UPLOADS, {'upload_id': upload_id, 'name': 'license.pdf', 'size': len(content),
                                 'sha256': hashlib.sha256(content).hexdigest()}, format='json')
        self.assertIn(res.status_code, (200, 201), res.content)
        res = api.generic('PATCH', f'{UPLOADS}{upload_id}/', content, content_type='application/octet-stream',
                          HTTP_CONTENT_RANGE=f'bytes 0-{len(content) - 1}/{len(content)}')
        self.assertEqual(res.status_code, 200, res.content)
        return upload_id

    def test_create_with_staged_file_sets_size_and_uploader(self):
        api = self._api(self.writer)
        upload_id = self._stage(api)
        res = api.post(DOCS, {'company': self.co.id, 'document_type': 'other', 'title': 'آفلاین',
                              'file_upload_id': upload_id})
        self.assertEqual(res.status_code, 201, res.content)
        doc = CompanyDocument.objects.get(pk=res.json()['id'])
        self.assertEqual(doc.file_size, len(PDF))
        self.assertEqual(doc.uploaded_by_id, self.writer.id)
        self.assertTrue(doc.file.name)
        self.assertEqual(StagedUpload.objects.get(upload_id=upload_id).status, StagedUpload.STATUS_TAKEN)

    def test_failed_create_keeps_staged_file_free(self):
        api = self._api(self.writer)
        upload_id = self._stage(api)
        res = api.post(DOCS, {'company': self.co.id, 'document_type': 'progress_statement', 'title': 'بد',
                              'file_upload_id': upload_id})
        self.assertEqual(res.status_code, 400, res.content)
        self.assertNotEqual(StagedUpload.objects.get(upload_id=upload_id).status, StagedUpload.STATUS_TAKEN)

    def test_reader_cannot_take_staged_file(self):
        api = self._api(self.reader)
        upload_id = self._stage(api)
        res = api.post(DOCS, {'company': self.co.id, 'document_type': 'other', 'title': 'خواننده',
                              'file_upload_id': upload_id})
        self.assertEqual(res.status_code, 403, res.content)
        self.assertNotEqual(StagedUpload.objects.get(upload_id=upload_id).status, StagedUpload.STATUS_TAKEN)
