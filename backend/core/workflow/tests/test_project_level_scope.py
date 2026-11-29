"""
تست‌های گردش کار سه‌سطحی (سطح پروژه بدون بخش): دریافت‌کنندگان، رتبهٔ ثبت‌کننده، بازمحاسبه،
خبر به بالاتر، role_covers، سریالایزر کارت/سابقه و رویداد.
"""
from decimal import Decimal

from rest_framework.test import APIClient

from companies.models import Project
from workflow import engine, events
from workflow.models import WorkflowTaskRecipient
from workflow.recompute import recompute_open_tasks
from workflow.registry import reset_workflow_cache, validate_specs
from workflow.scheduler import escalation_targets
from workflow.serializers import history_instance, task_card
from workflow.tests.base import KIND, STEPS, WorkflowTestBase, make_spec
from workflow.views import visible_instances


class ProjectLevelScopeTests(WorkflowTestBase):
    def setUp(self):
        super().setUp()
        self.specs.append(
            make_spec(key='zz_pr', steps=STEPS, section_field='section', project_field='project',
                      company_field='company', view_permission='zz_wf_approve')
        )
        reset_workflow_cache()
        self.pr_other = Project.objects.create(company=self.co, code='WP_OTHER', name='پروژه دیگر')

    def prdoc(self, amount=Decimal('100'), project=None, **extra):
        d = self.doc(amount)
        d.section_id = None
        d.project_id = (project or self.pr).pk
        d.company_id = None
        for k, v in extra.items():
            setattr(d, k, v)
        return d

    def test_project_and_company_assignments_are_recipients_not_section_only(self):
        pr_lead = self.user('pr_lead', 'wf_lead', project=self.pr)
        co_lead = self.user('co_lead', 'wf_lead', company=self.co)
        other_pr_lead = self.user('other_pr_lead', 'wf_lead', project=self.pr_other)
        x_lead = self.user('x_lead', 'wf_lead', company=self.co2)
        # self.lead فقط در self.sec انتساب دارد و نباید کار سطح پروژه بگیرد
        doc = self.prdoc()
        inst = engine.submit('zz_pr', doc, self.member)
        task = engine.open_task('zz_pr', doc.pk)

        self.assertIsNone(inst.section_id)
        self.assertEqual(inst.project_id, self.pr.pk)
        self.assertEqual(inst.company_id, self.co.pk)
        self.assertEqual(self.recipients(task), {pr_lead.pk, co_lead.pk})
        self.assertNotIn(self.lead.pk, self.recipients(task))
        self.assertNotIn(other_pr_lead.pk, self.recipients(task))
        self.assertNotIn(x_lead.pk, self.recipients(task))

        card = task_card(task)
        self.assertEqual(card['project'], {'id': self.pr.pk, 'name': self.pr.name})
        self.assertIsNone(card['section'])
        hist = history_instance(inst, self.member)
        self.assertEqual(hist['project'], {'id': self.pr.pk, 'name': self.pr.name})
        payload = events.build_payload(events.RECEIVED, inst, task, [pr_lead.pk])
        self.assertEqual(payload['project_id'], self.pr.pk)
        self.assertIsNone(payload['section_id'])

    def test_creator_rank_project_level(self):
        pr_boss = self.user('pr_boss', 'wf_boss', project=self.pr)
        self.user('pr_lead', 'wf_lead', project=self.pr)
        self.user('pr_rev', 'wf_reviewer', project=self.pr)
        doc = self.prdoc()
        inst = engine.submit('zz_pr', doc, pr_boss)
        self.assertEqual(inst.creator_rank, 40)
        self.assertEqual(inst.skip_plan.get('lead_ok'), 'creator_level')

        # کاربر دارای نقش رئیس در یک بخش دیگر پروژه نباید در سطح پروژه رتبهٔ بخش بگیرد
        sec_boss = self.user('sec_boss', 'wf_boss', section=self.sec)
        doc2 = self.prdoc()
        inst2 = engine.submit('zz_pr', doc2, sec_boss)
        self.assertEqual(inst2.creator_rank, 0)
        self.assertNotIn('lead_ok', inst2.skip_plan)

    def test_recompute_and_escalation_and_role_covers_project_level(self):
        pr_lead = self.user('pr_lead', 'wf_lead', project=self.pr)
        pr_boss = self.user('pr_boss', 'wf_boss', project=self.pr)
        # self.boss فقط انتساب بخش دارد؛ نباید در خبر به بالاتر سند سطح پروژه بیاید
        doc = self.prdoc()
        engine.submit('zz_pr', doc, self.member)
        task = engine.open_task('zz_pr', doc.pk)
        self.assertEqual(self.recipients(task), {pr_lead.pk})

        targets = escalation_targets([task])
        self.assertEqual(targets[task.pk], {pr_boss.pk})

        pr_lead2 = self.user('pr_lead2', 'wf_lead', project=self.pr)
        recompute_open_tasks(company_ids=[self.co.pk])
        self.assertEqual(self.recipients(task), {pr_lead.pk, pr_lead2.pk})

        self.assertTrue(engine.role_covers(pr_lead, ('wf_lead',), project=self.pr))
        self.assertFalse(engine.role_covers(self.lead, ('wf_lead',), project=self.pr))
        self.assertFalse(WorkflowTaskRecipient.objects.filter(task=task, user=self.lead).exists())

    def test_visible_instances_and_history_api_project_level(self):
        pr_boss = self.user('pr_boss', 'wf_boss', project=self.pr)
        co_boss = self.user('co_boss', 'wf_boss', company=self.co)
        sec_boss = self.user('sec_boss', 'wf_boss', section=self.sec)
        other_pr_boss = self.user('other_pr_boss', 'wf_boss', project=self.pr_other)
        doc = self.prdoc()
        inst = engine.submit('zz_pr', doc, self.member)

        self.assertEqual(visible_instances(pr_boss, [inst], KIND, doc.pk), [inst])
        self.assertEqual(visible_instances(co_boss, [inst], KIND, doc.pk), [inst])
        self.assertEqual(visible_instances(sec_boss, [inst], KIND, doc.pk), [])
        self.assertEqual(visible_instances(other_pr_boss, [inst], KIND, doc.pk), [])

        api_pr = APIClient()
        api_pr.force_authenticate(pr_boss)
        res_ok = api_pr.get(f'/api/workflow/history/?kind={KIND}&id={doc.pk}')
        self.assertEqual(res_ok.status_code, 200)
        self.assertEqual(len(res_ok.json()['instances']), 1)
        self.assertEqual(res_ok.json()['instances'][0]['project']['id'], self.pr.pk)

        api_sec = APIClient()
        api_sec.force_authenticate(sec_boss)
        res_sec = api_sec.get(f'/api/workflow/history/?kind={KIND}&id={doc.pk}')
        self.assertEqual(res_sec.status_code, 404)

    def test_validate_specs_accepts_project_field_only(self):
        res = validate_specs([make_spec(key='zz_proj_only', section_field=None, project_field='project', company_field=None)])
        self.assertIn('zz_proj_only', res)
