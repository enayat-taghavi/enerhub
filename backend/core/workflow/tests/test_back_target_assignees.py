"""
تست‌های موتور گردش کار برای مقصد برگشت بودن مرحلهٔ با گیرندهٔ انتخابی (back_target_ok)،
پرچم اقدام درون‌سندی (act_in_document) و رفتار کارت کارهای من.
"""
import dataclasses

from django.core.exceptions import ImproperlyConfigured

from workflow import engine
from workflow.errors import WorkflowStateError
from workflow.models import WorkflowInstance, WorkflowStep, WorkflowTask
from workflow.registry import (
    APPROVE,
    EXECUTE,
    REVIEW,
    StepSpec,
    reset_workflow_cache,
    validate_specs,
)
from workflow.serializers import task_card

from .base import STEPS, WF, WorkflowTestBase, make_spec
from .test_send_back_reopen import BACK_STEPS, FINAL, PAY_BACK


class BackTargetAssigneesTests(WorkflowTestBase):
    def set_spec(self, spec):
        self.specs[:] = [spec]
        reset_workflow_cache()

    def test_assignee_step_without_flag_is_never_back_target(self):
        """مرحلهٔ assignees بدون پرچم هرگز مقصد برگشت نمی‌شود (رفتار پیشین حفظ می‌شود)."""
        sign_step = StepSpec(
            'sign', 'امضا', 'wf_boss', 'zz_wf_approve', APPROVE,
            assignees=lambda o: [self.boss.pk], back_target_ok=False,
        )
        review_step = StepSpec(
            'review', 'بررسی', 'wf_reviewer', 'zz_wf_review', REVIEW,
            actions=('act', 'send_back'), back_to='lead_ok',
        )
        self.set_spec(make_spec(steps=(STEPS[0], sign_step, review_step)))

        d = self.doc()
        inst = engine.submit(WF, d, self.member)
        engine.act(self.lead, engine.open_task(WF, d.pk), obj=d)
        engine.act(self.boss, engine.open_task(WF, d.pk), obj=d)

        task = engine.open_task(WF, d.pk)
        self.assertEqual(task.step_key, 'review')

        # برگشت از review مرحلهٔ sign را جا می‌اندازد و مستقیماً به lead_ok برمی‌گردد
        engine.send_back(self.reviewer, task, 'back to lead', obj=d)
        new_task = engine.open_task(WF, d.pk)
        self.assertEqual(new_task.step_key, 'lead_ok')
        self.assertIn(self.lead.pk, self.recipients(new_task))

    def test_assignee_step_with_flag_reopens_for_assignee_user(self):
        """با داشتن پرچم، send_back مرحلهٔ انتخابی را دوباره باز می‌کند و کار به همان امضاکننده می‌رسد."""
        sign_step = StepSpec(
            'sign', 'امضا', 'wf_boss', 'zz_wf_approve', APPROVE,
            assignees=lambda o: [self.boss.pk], back_target_ok=True,
        )
        review_step = StepSpec(
            'review', 'بررسی', 'wf_reviewer', 'zz_wf_review', REVIEW,
            actions=('act', 'send_back'), back_to='sign',
        )
        self.set_spec(make_spec(steps=(STEPS[0], sign_step, review_step)))

        d = self.doc()
        inst = engine.submit(WF, d, self.member)
        engine.act(self.lead, engine.open_task(WF, d.pk), obj=d)
        engine.act(self.boss, engine.open_task(WF, d.pk), obj=d)

        task = engine.open_task(WF, d.pk)
        self.assertEqual(task.step_key, 'review')

        engine.send_back(self.reviewer, task, 'needs revision', obj=d)

        inst.refresh_from_db()
        self.assertEqual(inst.status, WorkflowInstance.IN_PROGRESS)
        self.assertEqual(inst.current_step, 'sign')

        new_task = engine.open_task(WF, d.pk)
        self.assertIsNotNone(new_task)
        self.assertEqual(new_task.step_key, 'sign')
        self.assertEqual(new_task.target_user_id, self.boss.pk)
        self.assertTrue(new_task.forced)
        self.assertIn(self.boss.pk, self.recipients(new_task))
        self.assertTrue(engine.can_act(self.boss, new_task))

        # کاربر منتسب می‌تواند روی کار بازشده اقدام کند و گردش به مرحلهٔ بعد برود
        engine.act(self.boss, new_task, obj=d)
        inst.refresh_from_db()
        self.assertEqual(inst.current_step, 'review')
        next_task = engine.open_task(WF, d.pk)
        self.assertEqual(next_task.step_key, 'review')

    def test_assignee_empty_falls_back_to_earlier_acted_or_raises_409(self):
        """با پرچم ولی assignees(obj) خالی، به مرحلهٔ قبلی عقب‌گرد می‌کند یا در صورت نبود، 409 می‌دهد."""
        sign_step = StepSpec(
            'sign', 'امضا', 'wf_boss', 'zz_wf_approve', APPROVE,
            assignees=lambda o: getattr(o, 'signers', []), back_target_ok=True,
        )
        review_step = StepSpec(
            'review', 'بررسی', 'wf_reviewer', 'zz_wf_review', REVIEW,
            actions=('act', 'send_back'), back_to='sign',
        )
        # حالت اول: مرحلهٔ قبلی اقدام‌شده (lead_ok) وجود دارد
        self.set_spec(make_spec(steps=(STEPS[0], sign_step, review_step)))
        d = self.doc()
        d.signers = [self.boss.pk]
        inst = engine.submit(WF, d, self.member)
        engine.act(self.lead, engine.open_task(WF, d.pk), obj=d)
        engine.act(self.boss, engine.open_task(WF, d.pk), obj=d)

        task = engine.open_task(WF, d.pk)
        self.assertEqual(task.step_key, 'review')

        # اکنون امضاکنندگان سند را خالی می‌کنیم
        d.signers = []
        engine.send_back(self.reviewer, task, 'fallback to lead', obj=d)
        new_task = engine.open_task(WF, d.pk)
        self.assertEqual(new_task.step_key, 'lead_ok')
        self.assertIn(self.lead.pk, self.recipients(new_task))

        # حالت دوم: مرحلهٔ قبل‌تری وجود ندارد و 409 می‌دهد
        self.set_spec(make_spec(key='zz_wf_no_earlier', steps=(sign_step, review_step)))
        d2 = self.doc()
        d2.signers = [self.boss.pk]
        inst2 = engine.submit('zz_wf_no_earlier', d2, self.member)
        engine.act(self.boss, engine.open_task('zz_wf_no_earlier', d2.pk), obj=d2)

        task2 = engine.open_task('zz_wf_no_earlier', d2.pk)
        self.assertEqual(task2.step_key, 'review')

        d2.signers = []
        with self.assertRaises(WorkflowStateError) as cm:
            engine.send_back(self.reviewer, task2, 'no target', obj=d2)
        self.assertEqual(cm.exception.code, 'no_back_target')
        self.assertEqual(cm.exception.status, 409)

    def test_task_card_send_back_visibility_and_title(self):
        """کارت: دکمهٔ send_back هنگام نبود مقصد حذف می‌شود؛ در صورت وجود، send_back_to_fa نام مقصد است."""
        sign_step = StepSpec(
            'sign', 'امضای سرپرست', 'wf_boss', 'zz_wf_approve', APPROVE,
            assignees=lambda o: getattr(o, 'signers', []), back_target_ok=True,
        )
        review_step = StepSpec(
            'review', 'بررسی', 'wf_reviewer', 'zz_wf_review', REVIEW,
            actions=('act', 'send_back'), back_to='sign',
        )
        self.set_spec(make_spec(steps=(sign_step, review_step)))

        d = self.doc()
        d.signers = [self.boss.pk]
        inst = engine.submit(WF, d, self.member)
        engine.act(self.boss, engine.open_task(WF, d.pk), obj=d)

        task = engine.open_task(WF, d.pk)
        card = task_card(task)
        self.assertIn('send_back', card['actions'])
        self.assertEqual(card['send_back_to_fa'], 'امضای سرپرست')

        # اگر مقصد به دلیل خالی بودن assignees از بین برود:
        d.signers = []
        card_no_target = task_card(task)
        self.assertNotIn('send_back', card_no_target['actions'])
        self.assertEqual(card_no_target['send_back_to_fa'], '')

        # برای کار مرحله‌ای که اصلاً send_back ندارد:
        inst3 = engine.submit(WF, self.doc(), self.member)
        first_task = engine.open_task(WF, inst3.entity_id)
        card_first = task_card(first_task)
        self.assertNotIn('send_back', card_first['actions'])
        self.assertEqual(card_first['send_back_to_fa'], '')

    def test_act_in_document_card_and_registry_validation(self):
        """کارت: act_in_document=True اقدام act را حذف و پرچم را ست می‌کند؛ رجیستری بدون payment=True رد می‌کند."""
        # رد شدن رجیستری: act_in_document=True بدون payment=True
        with self.assertRaises(ImproperlyConfigured):
            validate_specs([
                make_spec(
                    key='zz_bad_act_doc',
                    steps=(
                        StepSpec('s1', 'تأیید', 'wf_lead', 'zz_wf_approve', APPROVE, act_in_document=True),
                    ),
                )
            ])

        # مجاز در رجیستری: act_in_document=True همراه با payment=True
        pay_doc_step = dataclasses.replace(
            STEPS[3],
            payment=True,
            act_in_document=True,
            route='/custom-pay/{id}',
            actions=('act', 'return'),
        )
        spec = make_spec(key='zz_ok_pay_doc', steps=(STEPS[0], STEPS[1], STEPS[2], pay_doc_step))
        self.set_spec(spec)
        self.assertIn('zz_ok_pay_doc', validate_specs([spec]))

        d = self.doc()
        inst = engine.submit('zz_ok_pay_doc', d, self.member)
        engine.act(self.lead, engine.open_task('zz_ok_pay_doc', d.pk), obj=d)
        engine.act(self.reviewer, engine.open_task('zz_ok_pay_doc', d.pk), obj=d)
        engine.act(self.boss, engine.open_task('zz_ok_pay_doc', d.pk), obj=d)

        pay_task = engine.open_task('zz_ok_pay_doc', d.pk)
        self.assertEqual(pay_task.step_key, 'pay')
        card = task_card(pay_task)

        # پرچم act_in_document باید True باشد و 'act' از actions حذف شده باشد
        self.assertTrue(card['act_in_document'])
        self.assertNotIn('act', card['actions'])
        self.assertIn('return', card['actions'])
        self.assertEqual(card['route'], f'/custom-pay/{d.pk}')

        # برای سایر کارت‌ها پرچم act_in_document باید False باشد
        d_lead = self.doc()
        engine.submit('zz_ok_pay_doc', d_lead, self.member)
        lead_task = engine.open_task('zz_ok_pay_doc', d_lead.pk)
        lead_card = task_card(lead_task)
        self.assertFalse(lead_card['act_in_document'])
        self.assertIn('act', lead_card['actions'])
        self.assertEqual(lead_card['route'], f'/app/zz/{d_lead.pk}')

    def test_registry_validation_back_to_assignee_step(self):
        """رجیستری back_to به مرحلهٔ انتخابی را فقط با back_target_ok=True می‌پذیرد."""
        assignee_no_flag = StepSpec(
            'sign', 'امضا', 'wf_boss', 'zz_wf_approve', APPROVE,
            assignees=lambda o: [self.boss.pk], back_target_ok=False,
        )
        assignee_with_flag = StepSpec(
            'sign', 'امضا', 'wf_boss', 'zz_wf_approve', APPROVE,
            assignees=lambda o: [self.boss.pk], back_target_ok=True,
        )
        review_step = StepSpec(
            'review', 'بررسی', 'wf_reviewer', 'zz_wf_review', REVIEW,
            actions=('act', 'send_back'), back_to='sign',
        )
        # رد شدن بدون پرچم
        with self.assertRaises(ImproperlyConfigured):
            validate_specs([make_spec(key='zz_bad_back', steps=(assignee_no_flag, review_step))])

        # پذیرش با داشتن پرچم
        ok_specs = validate_specs([make_spec(key='zz_good_back', steps=(assignee_with_flag, review_step))])
        self.assertIn('zz_good_back', ok_specs)
