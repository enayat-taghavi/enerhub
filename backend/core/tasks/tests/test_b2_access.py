"""
تست دسترسی به کارها، حوزهٔ مخاطبان و فهرست دریافت‌کنندگان مجاز (بخش ۴.۴ طرح کارها).
"""
from django.contrib.auth import get_user_model
from django.test import TestCase

from communications.contact_scope import OUT_OF_SCOPE_MESSAGE, scope_member_ids
from communications.models import ChatCompanyPolicy, ChatUserPolicy
from companies.models import Company, Project, ProjectSection, SectionAssignment, UserCompanyAccess
from tasks.access import (
    INVALID_TARGETS_MESSAGE,
    SUPERUSER_TARGET_MESSAGE,
    TARGET_NOT_ALLOWED_MESSAGE,
    assignable_users,
    check_assignees,
    tasks_allowed,
)
from tasks.errors import TaskError
from tasks.models import TaskUserPolicy

User = get_user_model()


class TaskAccessAndScopeTests(TestCase):
    def setUp(self):
        super().setUp()
        self._seq = 0
        self.co = Company.objects.create(code='TB2-A', name='شرکت اول', is_active=True)
        self.co_other = Company.objects.create(code='TB2-B', name='شرکت دوم', is_active=True)
        self.p1 = Project.objects.create(company=self.co, code='P1', name='پروژه ۱')
        self.p2 = Project.objects.create(company=self.co, code='P2', name='پروژه ۲')
        self.s1 = ProjectSection.objects.create(project=self.p1, code='S1', name='بخش ۱')
        self.s2 = ProjectSection.objects.create(project=self.p1, code='S2', name='بخش ۲')
        self.s3 = ProjectSection.objects.create(project=self.p2, code='S3', name='بخش ۳')

        self.su = User.objects.create_superuser(username='tb2_su', email='su@test.com', password='x')
        self.creator = self._make_user('tb2_creator', first_name='رضا', last_name='کریمی')
        self.same_sec = self._make_user('tb2_same_sec', first_name='سارا', last_name='احمدی')
        self.same_proj = self._make_user('tb2_same_proj', first_name='مهدی', last_name='نوری')
        self.other_proj = self._make_user('tb2_other_proj', first_name='امیر', last_name='موسوی')
        self.co_linked = self._make_user('tb2_linked', first_name='الهام', last_name='زارع')
        self.outsider = self._make_user('tb2_outsider', first_name='حسین', last_name='فرهادی')

        SectionAssignment.objects.create(user=self.creator, section=self.s1, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.same_sec, section=self.s1, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.same_proj, section=self.s2, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.other_proj, section=self.s3, role='employee', is_active=True)
        UserCompanyAccess.objects.create(user=self.co_linked, company=self.co)
        SectionAssignment.objects.create(
            user=self.outsider,
            company=self.co_other,
            role='employee',
            is_active=True,
        )

    def _make_user(self, username, **extra):
        extra.setdefault('is_active', True)
        return User.objects.create_user(username=username, password='x', **extra)

    def test_scope_member_ids_section(self):
        ChatCompanyPolicy.objects.update_or_create(company=self.co, defaults={'contact_scope': 'section'})
        ids = scope_member_ids(self.creator, self.co.pk)
        self.assertEqual(ids, {self.creator.pk, self.same_sec.pk})

    def test_scope_member_ids_project(self):
        ChatCompanyPolicy.objects.update_or_create(company=self.co, defaults={'contact_scope': 'project'})
        ids = scope_member_ids(self.creator, self.co.pk)
        self.assertEqual(ids, {self.creator.pk, self.same_sec.pk, self.same_proj.pk})

    def test_scope_member_ids_company_and_all(self):
        ChatCompanyPolicy.objects.update_or_create(company=self.co, defaults={'contact_scope': 'company'})
        expected = {
            self.creator.pk,
            self.same_sec.pk,
            self.same_proj.pk,
            self.other_proj.pk,
            self.co_linked.pk,
        }
        self.assertEqual(scope_member_ids(self.creator, self.co.pk), expected)

        ChatCompanyPolicy.objects.update_or_create(company=self.co, defaults={'contact_scope': 'section'})
        ChatUserPolicy.objects.update_or_create(user=self.creator, defaults={'chat_allowed': True, 'contact_scope': 'all'})
        self.assertEqual(scope_member_ids(self.creator, self.co.pk), expected)

    def test_scope_member_ids_keeps_chat_blocked_member(self):
        ChatCompanyPolicy.objects.update_or_create(company=self.co, defaults={'contact_scope': 'company'})
        ChatUserPolicy.objects.update_or_create(user=self.other_proj, defaults={'chat_allowed': False})
        ids = scope_member_ids(self.creator, self.co.pk)
        self.assertIn(self.other_proj.pk, ids)

    def test_scope_member_ids_ignores_inactive_user_and_inactive_company(self):
        ChatCompanyPolicy.objects.update_or_create(company=self.co, defaults={'contact_scope': 'company'})
        inactive = self._make_user('tb2_inactive', is_active=False)
        SectionAssignment.objects.create(user=inactive, section=self.s1, role='employee', is_active=True)
        self.assertNotIn(inactive.pk, scope_member_ids(self.creator, self.co.pk))

        self.co.is_active = False
        self.co.save(update_fields=['is_active'])
        self.assertEqual(scope_member_ids(self.creator, self.co.pk), set())

    def test_check_assignees_invalid_targets(self):
        bad_inputs = [
            [],
            None,
            '1',
            [True],
            ['5'],
            [0],
            [-3],
            [999999999],
            list(range(1, 22)),
        ]
        for payload in bad_inputs:
            with self.subTest(payload=payload):
                with self.assertRaises(TaskError) as ctx:
                    check_assignees(self.creator, self.co.pk, payload)
                self.assertEqual(ctx.exception.status, 400)
                self.assertEqual(ctx.exception.code, 'invalid_targets')
                self.assertEqual(str(ctx.exception), INVALID_TARGETS_MESSAGE)

    def test_check_assignees_superuser_and_not_allowed_and_out_of_scope(self):
        ChatCompanyPolicy.objects.update_or_create(company=self.co, defaults={'contact_scope': 'section'})
        SectionAssignment.objects.create(user=self.su, section=self.s1, role='employee', is_active=True)

        with self.assertRaises(TaskError) as ctx_su:
            check_assignees(self.creator, self.co.pk, [self.su.pk])
        self.assertEqual(ctx_su.exception.status, 400)
        self.assertEqual(ctx_su.exception.code, 'superuser_target')
        self.assertEqual(str(ctx_su.exception), SUPERUSER_TARGET_MESSAGE)

        TaskUserPolicy.objects.create(user=self.same_sec, tasks_allowed=False)
        with self.assertRaises(TaskError) as ctx_denied:
            check_assignees(self.creator, self.co.pk, [self.same_sec.pk])
        self.assertEqual(ctx_denied.exception.status, 400)
        self.assertEqual(ctx_denied.exception.code, 'target_not_allowed')
        self.assertEqual(str(ctx_denied.exception), TARGET_NOT_ALLOWED_MESSAGE)

        for out_user in (self.same_proj, self.outsider):
            with self.assertRaises(TaskError) as ctx_scope:
                check_assignees(self.creator, self.co.pk, [out_user.pk])
            self.assertEqual(ctx_scope.exception.status, 400)
            self.assertEqual(ctx_scope.exception.code, 'out_of_scope')
            self.assertEqual(str(ctx_scope.exception), OUT_OF_SCOPE_MESSAGE)

    def test_check_assignees_creator_always_allowed(self):
        ChatCompanyPolicy.objects.update_or_create(company=self.co, defaults={'contact_scope': 'section'})
        # حتی کاربری که فقط UserCompanyAccess دارد و پوشش بخش ندارد می‌تواند به خودش کار بسپارد
        result = check_assignees(self.co_linked, self.co.pk, [self.co_linked.pk])
        self.assertEqual(result, [self.co_linked.pk])
        self.assertEqual(
            check_assignees(self.creator, self.co.pk, [self.creator.pk, self.same_sec.pk, self.same_sec.pk]),
            [self.creator.pk, self.same_sec.pk],
        )

    def test_assignable_users_filters_q_and_excludes_superuser_and_blocked(self):
        ChatCompanyPolicy.objects.update_or_create(company=self.co, defaults={'contact_scope': 'company'})
        SectionAssignment.objects.create(user=self.su, section=self.s1, role='employee', is_active=True)
        TaskUserPolicy.objects.create(user=self.other_proj, tasks_allowed=False)
        ChatUserPolicy.objects.update_or_create(user=self.same_proj, defaults={'chat_allowed': False})

        all_rows = assignable_users(self.creator, self.co.pk, '')
        all_ids = {r['id'] for r in all_rows}
        self.assertEqual(all_ids, {self.creator.pk, self.same_sec.pk, self.same_proj.pk, self.co_linked.pk})
        self.assertNotIn(self.su.pk, all_ids)
        self.assertNotIn(self.other_proj.pk, all_ids)
        self.assertNotIn(self.outsider.pk, all_ids)

        # q تک‌نویسه‌ای فیلتر نمی‌کند
        self.assertEqual({r['id'] for r in assignable_users(self.creator, self.co.pk, 'س')}, all_ids)

        # فیلتر با نام یا نام کاربری
        by_name = assignable_users(self.creator, self.co.pk, 'سارا')
        self.assertEqual(by_name, [{'id': self.same_sec.pk, 'name': 'سارا احمدی'}])
        by_user = assignable_users(self.creator, self.co.pk, 'tb2_same_proj')
        self.assertEqual(by_user, [{'id': self.same_proj.pk, 'name': 'مهدی نوری'}])
        self.assertTrue(tasks_allowed(self.creator))
