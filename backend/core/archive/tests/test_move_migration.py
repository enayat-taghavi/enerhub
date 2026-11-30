from django.apps import apps
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import SimpleTestCase
from django.utils import timezone


class ArchiveMoveMigrationTests(SimpleTestCase):
    databases = {'default'}
    """
    آزمون مهاجرت دادهٔ بایگانی از اپ ماژولی به هسته (`0037_move_archive_to_core`):
    مهاجرت تا پیش از انتقال، ساخت دادهٔ نمونه (نوع، مدرک حذف‌شده، نسخهٔ تازه)، اجرای مهاجرت انتقال،
    راستی‌آزمایی برابر بودن شناسه‌ها و مقدارها و حذف جدول‌های قدیمی.
    """

    def test_move_archive_preserves_ids_and_fields_and_drops_old_tables(self):
        if not apps.is_installed('personnel'):
            self.skipTest('accounting module is not installed')

        schema = 'test_archive_move_mig'
        with connection.cursor() as cursor:
            cursor.execute('SHOW search_path')
            orig_search_path = cursor.fetchone()[0]
            cursor.execute(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE')
            cursor.execute(f'CREATE SCHEMA "{schema}"')
            cursor.execute(f'SET search_path TO "{schema}"')

        try:
            executor = MigrationExecutor(connection)
            pre_targets = [
                ('personnel', '0036_company_archive_levels_types_soft_delete'),
            ]
            executor.migrate(pre_targets)

            with connection.cursor() as cursor:
                tables_before = set(connection.introspection.table_names(cursor))
            self.assertIn('personnel_companydocument', tables_before)
            self.assertIn('personnel_companydocumenttype', tables_before)
            self.assertNotIn('archive_companydocument', tables_before)
            self.assertNotIn('archive_companydocumenttype', tables_before)

            old_apps = executor.loader.project_state(pre_targets).apps
            UserModel = old_apps.get_model('accounts', 'CustomUser')
            Company = old_apps.get_model('companies', 'Company')
            OldType = old_apps.get_model('personnel', 'CompanyDocumentType')
            OldDoc = old_apps.get_model('personnel', 'CompanyDocument')

            user = UserModel._base_manager.create(username='mig_user', password='x')
            company = Company._base_manager.create(code='MIG-01', name='شرکت مهاجرت')
            doc_type = OldType._base_manager.create(
                company=company,
                title='گواهی آزمایشی',
                title_key='گواهیآزمایشی',
                level_scope='all',
                has_expiry=True,
                is_active=True,
                created_by=user,
            )
            deleted_ts = timezone.now()
            doc_deleted = OldDoc._base_manager.create(
                company=company,
                document_type='custom',
                custom_type=doc_type,
                doc_number='101',
                title='نسخهٔ اول حذف‌شده',
                file='company_documents/v1.pdf',
                file_size=123,
                version=1,
                is_superseded=True,
                uploaded_by=user,
                deleted_at=deleted_ts,
                deleted_by=user,
                expiry_notice_stage=2,
            )
            doc_v2 = OldDoc._base_manager.create(
                company=company,
                document_type='custom',
                custom_type=doc_type,
                doc_number='101',
                title='نسخهٔ دوم',
                file='company_documents/v2.pdf',
                file_size=456,
                version=2,
                is_superseded=False,
                previous_version=doc_deleted,
                uploaded_by=user,
                expiry_notice_stage=1,
            )

            post_targets = [
                ('personnel', '0037_move_archive_to_core'),
                ('archive', '0001_initial'),
            ]
            executor = MigrationExecutor(connection)
            executor.migrate(post_targets)

            with connection.cursor() as cursor:
                tables_after = set(connection.introspection.table_names(cursor))
            self.assertIn('archive_companydocument', tables_after)
            self.assertIn('archive_companydocumenttype', tables_after)
            self.assertNotIn('personnel_companydocument', tables_after)
            self.assertNotIn('personnel_companydocumenttype', tables_after)

            new_apps = executor.loader.project_state(post_targets).apps
            NewType = new_apps.get_model('archive', 'CompanyDocumentType')
            NewDoc = new_apps.get_model('archive', 'CompanyDocument')

            copied_type = NewType._base_manager.get(pk=doc_type.pk)
            self.assertEqual(copied_type.company_id, company.pk)
            self.assertEqual(copied_type.title, 'گواهی آزمایشی')
            self.assertEqual(copied_type.title_key, 'گواهیآزمایشی')
            self.assertEqual(copied_type.has_expiry, True)
            self.assertEqual(copied_type.created_by_id, user.pk)

            copied_d1 = NewDoc._base_manager.get(pk=doc_deleted.pk)
            self.assertEqual(copied_d1.company_id, company.pk)
            self.assertEqual(copied_d1.custom_type_id, doc_type.pk)
            self.assertEqual(copied_d1.file.name, 'company_documents/v1.pdf')
            self.assertEqual(copied_d1.deleted_at, deleted_ts)
            self.assertEqual(copied_d1.deleted_by_id, user.pk)
            self.assertEqual(copied_d1.expiry_notice_stage, 2)
            self.assertEqual(copied_d1.created_at, doc_deleted.created_at)

            copied_d2 = NewDoc._base_manager.get(pk=doc_v2.pk)
            self.assertEqual(copied_d2.previous_version_id, doc_deleted.pk)
            self.assertEqual(copied_d2.custom_type_id, doc_type.pk)
            self.assertEqual(copied_d2.file.name, 'company_documents/v2.pdf')
            self.assertIsNone(copied_d2.deleted_at)
            self.assertEqual(copied_d2.expiry_notice_stage, 1)

            # توالی id باید ریست شده باشد تا ساخت ردیف تازه برخورد نکند
            fresh_type = NewType._base_manager.create(
                company_id=company.pk,
                title='نوع تازه پس از مهاجرت',
                title_key='نوعتازهپسازمهاجرت',
            )
            self.assertGreater(fresh_type.pk, doc_type.pk)
            fresh_doc = NewDoc._base_manager.create(
                company_id=company.pk,
                title='مدرک تازه پس از مهاجرت',
                file='company_documents/fresh.pdf',
            )
            self.assertGreater(fresh_doc.pk, doc_v2.pk)
        finally:
            with connection.cursor() as cursor:
                cursor.execute(f'SET search_path TO {orig_search_path}')
                cursor.execute(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE')
