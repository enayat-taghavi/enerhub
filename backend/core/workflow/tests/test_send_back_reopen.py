"""
تست‌های هستهٔ گردش کار برای برگشت (send_back)، باز کردن دوباره (reopen)،
کنار گذاشتن (discard) و مراحل پس از پرداخت (after_payment) — ر۱ طرح عودت و برگشت مبلغ.
"""
import dataclasses
import json

from django.core.exceptions import ImproperlyConfigured

from companies.models import SectionAssignment
from workflow import engine
from workflow.errors import (
    ReasonRequired,
    TaskAlreadyDone,
    WorkflowPermissionDenied,
    WorkflowStateError,
)
from workflow.models import (
    WorkflowInstance,
    WorkflowPolicy,
    WorkflowStep,
    WorkflowTask,
)
from workflow.registry import reset_workflow_cache, validate_specs

from .base import STEPS, WF, WorkflowTestBase, make_spec

PAY_BACK = dataclasses.replace(
    STEPS[3],
    payment=True,
    actions=('act', 'return', 'send_back'),
    back_to='boss_ok',
)
FINAL = dataclasses.replace(
    STEPS[1],
    key='final',
    title_fa='تایید نهایی',
    after_payment=True,
)
BACK_STEPS = STEPS[:3] + (PAY_BACK, FINAL)


class SendBackReopenTests(WorkflowTestBase):
    def set_spec(self, spec):
        self.specs[:] = [spec]
        reset_workflow_cache()

    def setUp(self):
        super().setUp()
        self.set_spec(make_spec(steps=BACK_STEPS))

    def to_pay(self):
        d = self.doc()
        inst = engine.submit(WF, d, self.member)
        engine.act(self.lead, engine.open_task(WF, d.pk))
        engine.act(self.reviewer, engine.open_task(WF, d.pk))
        engine.act(self.boss, engine.open_task(WF, d.pk))
        return d, inst

    def test_send_back_to_declared_step(self):
        d, inst = self.to_pay()
        task = engine.open_task(WF, d.pk)
        self.assertEqual(task.step_key, 'pay')
        rev_before = inst.revision
        engine.send_back(self.payer, task, 'wrong account')

        inst.refresh_from_db()
        self.assertEqual(inst.status, WorkflowInstance.IN_PROGRESS)
        self.assertEqual(inst.current_step, 'boss_ok')

        task.refresh_from_db()
        self.assertFalse(task.is_open)
        self.assertEqual(task.outcome, WorkflowTask.SENT_BACK)

        new_task = engine.open_task(WF, d.pk)
        self.assertEqual(new_task.step_key, 'boss_ok')
        self.assertTrue(new_task.forced)
        self.assertIn(self.boss.pk, self.recipients(new_task))

        self.assertTrue(
            WorkflowStep.objects.filter(
                instance=inst,
                action=WorkflowStep.SEND_BACK,
                from_step='pay',
                to_step='boss_ok',
                reason='wrong account',
            ).exists()
        )
        self.assertGreater(inst.revision, rev_before)
        self.assertEqual(d.states[-1], 'boss_ok')

    def test_skipped_target_falls_back_to_last_acted(self):
        SectionAssignment.objects.filter(user=self.boss).update(is_active=False)
        d = self.doc()
        inst = engine.submit(WF, d, self.member)
        engine.act(self.lead, engine.open_task(WF, d.pk))
        engine.act(self.reviewer, engine.open_task(WF, d.pk))

        task = engine.open_task(WF, d.pk)
        self.assertEqual(task.step_key, 'pay')

        engine.send_back(self.payer, task, 'back')
        new_task = engine.open_task(WF, d.pk)
        self.assertEqual(new_task.step_key, 'review')

    def test_no_back_target_409(self):
        self.set_spec(
            make_spec(
                steps=(
                    STEPS[0],
                    dataclasses.replace(STEPS[1], actions=('act', 'send_back'), back_to='lead_ok'),
                )
            )
        )
        SectionAssignment.objects.filter(user=self.lead).update(is_active=False)
        d = self.doc()
        inst = engine.submit(WF, d, self.member)
        task = engine.open_task(WF, d.pk)
        self.assertEqual(task.step_key, 'review')

        with self.assertRaises(WorkflowStateError) as cm:
            engine.send_back(self.reviewer, task, 'x')
        self.assertEqual(cm.exception.code, 'no_back_target')
        self.assertEqual(cm.exception.status, 409)

        task.refresh_from_db()
        self.assertTrue(task.is_open)

    def test_reason_required(self):
        d, inst = self.to_pay()
        task = engine.open_task(WF, d.pk)
        with self.assertRaises(ReasonRequired):
            engine.send_back(self.payer, task, '   ')
        task.refresh_from_db()
        self.assertTrue(task.is_open)

    def test_stale_revision_409(self):
        d, inst = self.to_pay()
        task = engine.open_task(WF, d.pk)
        with self.assertRaises(TaskAlreadyDone) as cm:
            engine.send_back(self.payer, task, 'x', revision=task.revision + 5)
        self.assertEqual(cm.exception.status, 409)

    def test_closed_task_409(self):
        d, inst = self.to_pay()
        task = engine.open_task(WF, d.pk)
        engine.send_back(self.payer, task, 'first')
        with self.assertRaises(TaskAlreadyDone) as cm:
            engine.send_back(self.payer, task, 'again')
        self.assertEqual(cm.exception.status, 409)

    def test_internal_without_action_and_permission(self):
        self.set_spec(
            make_spec(
                steps=BACK_STEPS[:3] + (dataclasses.replace(STEPS[3], payment=True), FINAL)
            )
        )
        d, inst = self.to_pay()
        task = engine.open_task(WF, d.pk)

        with self.assertRaises(WorkflowPermissionDenied):
            engine.send_back(self.payer, task, 'x')

        with self.assertRaises(WorkflowPermissionDenied):
            engine.send_back(self.lead, task, 'x', internal=True)

        engine.send_back(self.payer, task, 'x', internal=True)
        new_task = engine.open_task(WF, d.pk)
        self.assertIsNotNone(new_task)
        self.assertEqual(new_task.step_key, 'boss_ok')

    def test_after_payment_step_runs_after_pay(self):
        d, inst = self.to_pay()
        task = engine.open_task(WF, d.pk)
        engine.act(self.payer, task)

        task_final = engine.open_task(WF, d.pk)
        self.assertIsNotNone(task_final)
        self.assertEqual(task_final.step_key, 'final')
        self.assertIn(self.reviewer.pk, self.recipients(task_final))

        engine.act(self.reviewer, task_final)
        inst.refresh_from_db()
        self.assertEqual(inst.status, WorkflowInstance.COMPLETED)
        self.assertFalse(inst.settled_outside)

    def test_payment_outside_skips_after_payment(self):
        WorkflowPolicy.objects.create(
            company=self.co,
            workflow_key=WF,
            role_actions={'wf_payer': 'skip'},
        )
        SectionAssignment.objects.filter(user=self.payer).update(is_active=False)

        d = self.doc()
        inst = engine.submit(WF, d, self.member)
        engine.act(self.lead, engine.open_task(WF, d.pk))
        engine.act(self.reviewer, engine.open_task(WF, d.pk))
        engine.act(self.boss, engine.open_task(WF, d.pk))

        inst.refresh_from_db()
        self.assertEqual(inst.status, WorkflowInstance.COMPLETED)
        self.assertTrue(inst.settled_outside)
        self.assertIsNone(engine.open_task(WF, d.pk))
        self.assertEqual(d.states[-1], 'settled_outside')
        last_step = inst.steps.order_by('-id').first()
        self.assertIn({'step': 'pay', 'reason': 'payment_outside'}, last_step.skipped)
        self.assertIn({'step': 'final', 'reason': 'payment_outside'}, last_step.skipped)

    def test_reopen_only_completed(self):
        d, inst = self.to_pay()
        with self.assertRaises(WorkflowStateError) as cm:
            engine.reopen(self.boss, WF, d, 'final', 'refund')
        self.assertEqual(cm.exception.code, 'invalid_state')

        engine.act(self.payer, engine.open_task(WF, d.pk))
        engine.act(self.reviewer, engine.open_task(WF, d.pk))
        inst.refresh_from_db()
        self.assertEqual(inst.status, WorkflowInstance.COMPLETED)

        with self.assertRaises(ReasonRequired):
            engine.reopen(self.boss, WF, d, 'final', '')

        engine.reopen(self.boss, WF, d, 'final', 'refund')
        inst.refresh_from_db()
        self.assertEqual(inst.status, WorkflowInstance.IN_PROGRESS)
        self.assertIsNone(inst.closed_at)
        new_task = engine.open_task(WF, d.pk)
        self.assertIsNotNone(new_task)
        self.assertEqual(new_task.step_key, 'final')
        self.assertTrue(new_task.forced)
        self.assertTrue(
            WorkflowStep.objects.filter(
                instance=inst,
                action=WorkflowStep.REOPEN,
                to_step='final',
                reason='refund',
            ).exists()
        )

        WorkflowPolicy.objects.get_or_create(
            company=self.co,
            workflow_key=WF,
            defaults={'role_actions': {'wf_payer': 'skip'}},
        )
        SectionAssignment.objects.filter(user=self.payer).update(is_active=False)
        d2 = self.doc()
        inst2 = engine.submit(WF, d2, self.member)
        engine.act(self.lead, engine.open_task(WF, d2.pk))
        engine.act(self.reviewer, engine.open_task(WF, d2.pk))
        engine.act(self.boss, engine.open_task(WF, d2.pk))
        inst2.refresh_from_db()
        self.assertTrue(inst2.settled_outside)

        with self.assertRaises(WorkflowStateError) as cm2:
            engine.reopen(self.boss, WF, d2, 'final', 'refund')
        self.assertEqual(cm2.exception.code, 'invalid_state')

    def test_discard_closes_tasks_and_snapshots(self):
        d, inst = self.to_pay()
        task = engine.open_task(WF, d.pk)
        holders = self.recipients(task)
        self.events.clear()

        with self.captureOnCommitCallbacks(execute=True):
            snap = engine.discard(WF, d.pk, self.boss, 'delete')

        self.assertFalse(WorkflowInstance.objects.filter(pk=inst.pk).exists())
        self.assertFalse(WorkflowTask.objects.filter(instance_id=inst.pk).exists())
        self.assertEqual(snap['instance']['id'], inst.pk)
        self.assertGreaterEqual(len(snap['steps']), 4)
        self.assertTrue(all(not t['is_open'] for t in snap['tasks']))
        self.assertEqual(snap['reason'], 'delete')
        json.dumps(snap)

        matching_events = [
            e
            for e in self.events
            if e.get('kind') == 'removed'
            and e.get('task_id') == task.pk
            and set(e.get('user_ids', [])) == holders
        ]
        self.assertTrue(len(matching_events) >= 1)

        self.assertEqual(engine.discard(WF, d.pk, self.boss), {})

    def test_validate_specs_rejects_bad_specs(self):
        with self.assertRaises(ImproperlyConfigured):
            validate_specs([
                make_spec(
                    key='zz_b1',
                    steps=(dataclasses.replace(STEPS[0], back_to='review'), STEPS[1]),
                )
            ])

        with self.assertRaises(ImproperlyConfigured):
            validate_specs([
                make_spec(
                    key='zz_b2',
                    steps=(STEPS[0], dataclasses.replace(STEPS[1], actions=('act', 'send_back'))),
                )
            ])

        with self.assertRaises(ImproperlyConfigured):
            validate_specs([
                make_spec(
                    key='zz_b3',
                    steps=(
                        dataclasses.replace(STEPS[1], after_payment=True),
                        dataclasses.replace(STEPS[3], payment=True),
                    ),
                )
            ])

        with self.assertRaises(ImproperlyConfigured):
            validate_specs([
                make_spec(
                    key='zz_b4',
                    steps=(dataclasses.replace(STEPS[3], payment=True), STEPS[1]),
                )
            ])

        res = validate_specs([make_spec(key='zz_ok', steps=BACK_STEPS)])
        self.assertIn('zz_ok', res)
