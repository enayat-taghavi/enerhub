"""
بایگانی مدارک شرکت، پروژه و بخش (طرح Documents/Company_Archive/plan.md، گام الف):
سطح و نوع مدرک، دامنهٔ شرکت، حذف نرم و برگرداندن، نسخهٔ تازه، نوع‌های تعریف‌شدهٔ شرکت.
"""
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import AuditLog
from archive.models import CompanyDocument, CompanyDocumentType
from companies.models import Company, Project, ProjectSection, UserCompanyAccess

User = get_user_model()
DOCS = '/api/archive/documents/'
TYPES = '/api/archive/document-types/'


def _file(name='doc.pdf'):
    return SimpleUploadedFile(name, b'%PDF-1.4 test', content_type='application/pdf')


class CompanyArchiveTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.co_a = Company.objects.create(code='ARA', name='شرکت الف', national_id='14001234567', is_active=True)
        self.co_b = Company.objects.create(code='ARB', name='شرکت ب', national_id='14009876543', is_active=True)
        self.proj_a = Project.objects.create(company=self.co_a, code='P1', name='پروژه یک')
        self.sec_a = ProjectSection.objects.create(project=self.proj_a, code='S1', name='کارگاه یک')
        self.proj_a2 = Project.objects.create(company=self.co_a, code='P2', name='پروژه دو')
        self.proj_b = Project.objects.create(company=self.co_b, code='PB', name='پروژه ب')
        self.writer = User.objects.create_user(username='arch_writer', password='Password123!')
        self.reader = User.objects.create_user(username='arch_reader', password='Password123!')
        self.writer_b = User.objects.create_user(username='arch_writer_b', password='Password123!')
        UserCompanyAccess.objects.create(user=self.writer, company=self.co_a, is_default=True,
                                         section_levels={'docs_archive': 'write'})
        UserCompanyAccess.objects.create(user=self.reader, company=self.co_a, is_default=True,
                                         section_levels={'docs_archive': 'read'})
        UserCompanyAccess.objects.create(user=self.writer_b, company=self.co_b, is_default=True,
                                         section_levels={'docs_archive': 'write'})

    def _create(self, user=None, **data):
        self.client.force_authenticate(user or self.writer)
        payload = {'company': self.co_a.id, 'document_type': 'other', 'title': 'مدرک', 'file': _file()}
        payload.update({k: v for k, v in data.items() if v is not None})
        return self.client.post(DOCS, payload, format='multipart')

    def _doc(self, **kw):
        defaults = {'company': self.co_a, 'document_type': 'other', 'title': 'مدرک', 'file': _file()}
        defaults.update(kw)
        return CompanyDocument.objects.create(**defaults)

    def _list_ids(self, user, **params):
        self.client.force_authenticate(user)
        resp = self.client.get(DOCS, {'company_id': self.co_a.id, **params})
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        data = resp.json()
        rows = data['results'] if isinstance(data, dict) else data
        return {r['id'] for r in rows}

    # ─── سطح و نوع ───
    def test_section_doc_fills_project_and_reports_level(self):
        resp = self._create(document_type='progress_statement', section=self.sec_a.id, doc_number='۳')
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content)
        body = resp.json()
        self.assertEqual(body['project'], self.proj_a.id)
        self.assertEqual(body['level'], 'section')
        self.assertEqual(body['doc_number'], '3')
        self.assertEqual(body['document_type_display'], 'صورت وضعیت')

    def test_type_not_allowed_at_level_is_rejected(self):
        self.assertEqual(self._create(document_type='statute', project=self.proj_a.id).status_code,
                         status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self._create(document_type='progress_statement').status_code,
                         status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self._create(document_type='master_agreement', project=self.proj_a.id).status_code,
                         status.HTTP_201_CREATED)

    def test_project_and_section_must_match_company(self):
        cross = self._create(project=self.proj_b.id)
        missing = self._create(project=999999)
        self.assertEqual(cross.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(cross.json()['project'], missing.json()['project'])
        self.assertEqual(self._create(project=self.proj_a2.id, section=self.sec_a.id).status_code,
                         status.HTTP_400_BAD_REQUEST)

    def test_reader_cannot_create_and_other_company_is_forbidden(self):
        self.assertEqual(self._create(user=self.reader).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self._create(user=self.writer_b).status_code, status.HTTP_403_FORBIDDEN)
        self.client.force_authenticate(self.reader)
        self.assertEqual(self.client.get(DOCS, {'company_id': self.co_b.id}).status_code, status.HTTP_403_FORBIDDEN)

    def test_level_filters(self):
        d_co = self._doc()
        d_pr = self._doc(project=self.proj_a, document_type='permit')
        d_se = self._doc(project=self.proj_a, section=self.sec_a, document_type='drawing')
        self._doc(company=self.co_b)
        self.assertEqual(self._list_ids(self.reader), {d_co.id, d_pr.id, d_se.id})
        self.assertEqual(self._list_ids(self.reader, level='company'), {d_co.id})
        self.assertEqual(self._list_ids(self.reader, level='project', project_id=self.proj_a.id), {d_pr.id})
        self.assertEqual(self._list_ids(self.reader, level='all', project_id=self.proj_a.id), {d_pr.id, d_se.id})
        self.assertEqual(self._list_ids(self.reader, level='section'), {d_se.id})

    # ─── حذف نرم ───
    def test_delete_is_soft_and_restorable(self):
        doc = self._doc()
        self.client.force_authenticate(self.writer)
        self.assertEqual(self.client.delete(f'{DOCS}{doc.id}/').status_code, status.HTTP_204_NO_CONTENT)
        kept = CompanyDocument.all_objects.get(pk=doc.id)
        self.assertIsNotNone(kept.deleted_at)
        self.assertEqual(kept.deleted_by, self.writer)
        self.assertTrue(kept.file.name)
        self.assertNotIn(doc.id, self._list_ids(self.writer))
        self.assertEqual(self._list_ids(self.writer, deleted='1'), {doc.id})
        self.assertTrue(AuditLog.objects.filter(module='archive', action='document_deleted',
                                                target_object_id=str(doc.id)).exists())
        self.client.force_authenticate(self.writer)
        resp = self.client.post(f'{DOCS}{doc.id}/restore/')
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self.assertIn(doc.id, self._list_ids(self.writer))

    def test_reader_cannot_see_deleted_or_delete(self):
        doc = self._doc()
        self.client.force_authenticate(self.reader)
        self.assertEqual(self.client.delete(f'{DOCS}{doc.id}/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.client.get(DOCS, {'company_id': self.co_a.id, 'deleted': '1'}).status_code,
                         status.HTTP_403_FORBIDDEN)
        self.assertTrue(CompanyDocument.objects.filter(pk=doc.id).exists())

    def test_deleted_confidential_hidden_without_confidential_permission(self):
        doc = self._doc(is_confidential=True)
        CompanyDocument.all_objects.filter(pk=doc.id).update(deleted_at='2026-11-01T00:00:00Z')
        self.assertNotIn(doc.id, self._list_ids(self.writer, deleted='1'))

    def test_project_with_deleted_document_is_only_deactivated(self):
        doc = self._doc(project=self.proj_a2, document_type='permit')
        CompanyDocument.all_objects.filter(pk=doc.id).update(deleted_at='2026-11-01T00:00:00Z')
        admin = User.objects.create_superuser(username='arch_admin', password='Password123!', email='a@x.ir')
        self.client.force_authenticate(admin)
        self.client.delete(f'/api/org/projects/{self.proj_a2.id}/')
        self.assertTrue(Project.objects.filter(pk=self.proj_a2.id).exists())
        self.assertTrue(CompanyDocument.all_objects.filter(pk=doc.id).exists())

    # ─── نسخهٔ تازه ───
    def test_new_version_supersedes_and_lists_chain(self):
        old = self._doc(document_type='permit', project=self.proj_a, doc_number='12')
        self.client.force_authenticate(self.writer)
        resp = self.client.post(f'{DOCS}{old.id}/new-version/', {'file': _file('v2.pdf'), 'expiry_date': '1406/01/01'},
                                format='multipart')
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content)
        new = resp.json()
        self.assertEqual(new['version'], 2)
        self.assertEqual(new['previous_version'], old.id)
        self.assertEqual(new['project'], self.proj_a.id)
        self.assertEqual(new['doc_number'], '12')
        old.refresh_from_db()
        self.assertTrue(old.is_superseded)
        self.assertEqual(self._list_ids(self.writer), {new['id']})
        self.assertEqual(self._list_ids(self.writer, include_superseded='1'), {old.id, new['id']})
        self.assertEqual(self._list_ids(self.writer, include_superseded='only'), {old.id})
        self.client.force_authenticate(self.reader)
        chain = self.client.get(f'{DOCS}{new["id"]}/versions/').json()
        self.assertEqual([c['id'] for c in chain], [new['id'], old.id])
        self.client.force_authenticate(self.writer)
        again = self.client.post(f'{DOCS}{old.id}/new-version/', {'file': _file('v3.pdf')}, format='multipart')
        self.assertEqual(again.status_code, status.HTTP_400_BAD_REQUEST)

    # ─── نوع‌های تعریف‌شده ───
    def test_types_list_create_and_duplicates(self):
        self.client.force_authenticate(self.writer)
        resp = self.client.post(TYPES, {'company': self.co_a.id, 'title': 'گزارش  روزانه', 'level_scope': 'project',
                                        'has_expiry': False}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content)
        self.assertEqual(resp.json()['levels'], ['project', 'section'])
        dup = self.client.post(TYPES, {'company': self.co_a.id, 'title': 'گزارش‌روزانه', 'level_scope': 'all',
                                       'has_expiry': False}, format='json')
        self.assertEqual(dup.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(dup.json()['existing']['id'], resp.json()['id'])
        builtin = self.client.post(TYPES, {'company': self.co_a.id, 'title': 'صورت‌وضعیت', 'level_scope': 'all',
                                           'has_expiry': False}, format='json')
        self.assertEqual(builtin.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(builtin.json()['existing']['code'], 'progress_statement')
        rows = self.client.get(TYPES, {'company_id': self.co_a.id}).json()
        self.assertTrue(any(r['code'] == 'statute' and r['is_builtin'] for r in rows))
        self.assertTrue(any(r['id'] == resp.json()['id'] for r in rows))
        self.client.force_authenticate(self.reader)
        self.assertEqual(self.client.post(TYPES, {'company': self.co_a.id, 'title': 'نوع دیگر',
                                                  'level_scope': 'all', 'has_expiry': False},
                                          format='json').status_code, status.HTTP_403_FORBIDDEN)

    def test_custom_type_rules_on_documents(self):
        t_proj = CompanyDocumentType.objects.create(company=self.co_a, title='گزارش روزانه', level_scope='project')
        t_b = CompanyDocumentType.objects.create(company=self.co_b, title='نوع ب', level_scope='all')
        ok = self._create(document_type='custom', custom_type=t_proj.id, section=self.sec_a.id)
        self.assertEqual(ok.status_code, status.HTTP_201_CREATED, ok.content)
        self.assertEqual(ok.json()['document_type_display'], 'گزارش روزانه')
        self.assertEqual(self._create(document_type='custom', custom_type=t_proj.id).status_code,
                         status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self._create(document_type='custom', custom_type=t_b.id).status_code,
                         status.HTTP_400_BAD_REQUEST)
        t_proj.is_active = False
        t_proj.save()
        self.assertEqual(self._create(document_type='custom', custom_type=t_proj.id,
                                      project=self.proj_a.id).status_code, status.HTTP_400_BAD_REQUEST)
        self.client.force_authenticate(self.writer)
        resp = self.client.patch(f'{TYPES}{t_proj.id}/', {'is_active': True}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self.client.force_authenticate(self.writer_b)
        self.assertEqual(self.client.patch(f'{TYPES}{t_proj.id}/', {'title': 'x'}, format='json').status_code,
                         status.HTTP_404_NOT_FOUND)
        self.client.force_authenticate(self.reader)
        self.assertEqual(self.client.patch(f'{TYPES}{t_proj.id}/', {'title': 'x'}, format='json').status_code,
                         status.HTTP_403_FORBIDDEN)

    # ─── گزینه‌های پروژه و بخش برای خوانندهٔ بی عضویت ───
    def test_reader_gets_project_and_section_options_of_own_company_only(self):
        ProjectSection.objects.create(project=self.proj_a2, code='S9', name='بخش غیرفعال', is_active=False)
        self.client.force_authenticate(self.reader)
        # خواننده عضو نیست و بخش «پروژه‌ها» ندارد: /api/org/ به او چیزی نمی‌دهد
        self.assertEqual(self.client.get('/api/org/projects/', {'company_id': self.co_a.id}).status_code,
                         status.HTTP_403_FORBIDDEN)
        resp = self.client.get(f'{DOCS}projects/', {'company_id': self.co_a.id, 'is_active': '1'})
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        self.assertEqual({r['id'] for r in resp.json()}, {self.proj_a.id, self.proj_a2.id})
        self.assertEqual(set(resp.json()[0]), {'id', 'company', 'company_id', 'code', 'name', 'is_active'})
        sections = self.client.get(f'{DOCS}sections/', {'company_id': self.co_a.id, 'project_id': self.proj_a.id})
        self.assertEqual([r['id'] for r in sections.json()], [self.sec_a.id])
        self.assertEqual(sections.json()[0]['project'], self.proj_a.id)
        active = self.client.get(f'{DOCS}sections/', {'company_id': self.co_a.id, 'is_active': '1'})
        self.assertEqual([r['id'] for r in active.json()], [self.sec_a.id])
        # شرکت دیگر و نبود شرکت
        self.assertEqual(self.client.get(f'{DOCS}projects/', {'company_id': self.co_b.id}).status_code,
                         status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.client.get(f'{DOCS}sections/', {'company_id': self.co_b.id,
                                                             'project_id': self.proj_b.id}).status_code,
                         status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.client.get(f'{DOCS}projects/').status_code, status.HTTP_400_BAD_REQUEST)
        # پروژهٔ شرکت دیگر با شرکت خودی: خالی
        cross = self.client.get(f'{DOCS}sections/', {'company_id': self.co_a.id, 'project_id': self.proj_b.id})
        self.assertEqual(cross.json(), [])
        outsider = User.objects.create_user(username='arch_outsider', password='Password123!')
        self.client.force_authenticate(outsider)
        self.assertEqual(self.client.get(f'{DOCS}projects/', {'company_id': self.co_a.id}).status_code,
                         status.HTTP_403_FORBIDDEN)
