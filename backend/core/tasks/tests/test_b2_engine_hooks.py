"""
تست قلاب‌ها و تغییرات کوچک موتور گردش کار برای کارهای مالکیت‌دار ماژول (بخش ۴.۳، E1 تا E4).
"""
import datetime
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from companies.models import Company, SectionAssignment
from platform_core import registry as preg
from tasks.engine_bridge import TASK_ENTITY, TASK_WORKFLOW, _module_referral, owns_referral_task
from tasks.models import Task, TaskAssignment
from workflow import engine, events
from workflow import serializers as wf_ser
from workflow.errors import WorkflowPermissionDenied
from workflow.models import WorkflowInstance, WorkflowStep, WorkflowSubstitute, WorkflowTask
from workflow.registry import INFORM, REFER
from workflow.views import MSG_USE_MODULE_PAGE

User = get_user_model()


class EngineHooksTests(TestCase):
    def setUp(self):
        super().setUp()
        self.co = Company.objects.create(code='TH-A', name='شرکت کارها', is_active=True)
        self.co2 = Company.objects.create(code='TH-B', name='شرکت بیرونی', is_active=True)
        self.creator = User.objects.create_user(username='th_creator', password='x', is_active=True)
        self.assignee = User.objects.create_user(username='th_assignee', password='x', is_active=True)
        self.sub_user = User.objects.create_user(username='th_sub', password='x', is_active=True)
        self.other = User.objects.create_user(username='th_other', password='x', is_active=True)
        self.outsider = User.objects.create_user(username='th_outsider', password='x', is_active=True)
        self.su = User.objects.create_user(username='th_su', password='x', is_superuser=True, is_staff=True)
        for u in (self.creator, self.assignee, self.sub_user, self.other):
            SectionAssignment.objects.create(user=u, company=self.co, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.outsider, company=self.co2, role='employee', is_active=True)

        self.events = []
        self._recv = lambda sender, event, **kw: self.events.append(event)  # noqa: E731
        events.task_event.connect(self._recv, weak=False, dispatch_uid='th_b2_engine_hooks')
        self.addCleanup(events.task_event.disconnect, dispatch_uid='th_b2_engine_hooks')

    def _fresh(self, user):
        return User.objects.get(pk=user.pk)

    def _client(self, user):
        c = APIClient()
        c.force_authenticate(user=self._fresh(user))
        return c

    def _make_task_with_referral(self, *, target=None, kind=REFER, owned=True, title='کار آزمایشی'):
        target = target or self.assignee
        task = Task.objects.create(company=self.co, created_by=self.creator, title=title)
        inst = engine.open_for_referral(TASK_WORKFLOW, task, self.creator)
        with _module_referral():
            wf_task = engine.refer(self._fresh(self.creator), inst, [target.pk], kind=kind, instruction='تست')[0]
        assignment = None
        if owned:
            assignment = TaskAssignment.objects.create(
                task=task,
                assignee=target,
                current_wf_task_id=wf_task.pk,
                root_wf_task_id=wf_task.pk,
            )
        return task, inst, wf_task, assignment

    def _sub(self, principal, substitute, offset_start=0, offset_end=5):
        today = timezone.localdate()
        return WorkflowSubstitute.objects.create(
            principal=principal,
            substitute=substitute,
            company=self.co,
            start_date=today + datetime.timedelta(days=offset_start),
            end_date=today + datetime.timedelta(days=offset_end),
        )

    # ── E1: complete_referral notify_done ──

    def test_e1_complete_referral_default_emits_done_and_removed(self):
        self._sub(self.assignee, self.sub_user)
        _task, _inst, wf_task, _asg = self._make_task_with_referral()
        self.events.clear()
        with self.captureOnCommitCallbacks(execute=True):
            engine.complete_referral(self._fresh(self.assignee), wf_task, action=WorkflowStep.DONE, reply='انجام شد')
        kinds = [e['kind'] for e in self.events]
        self.assertIn(events.DONE, kinds)
        self.assertIn(events.REMOVED, kinds)
        self.assertTrue(WorkflowStep.objects.filter(task=wf_task, action=WorkflowStep.DONE).exists())

    def test_e1_complete_referral_notify_done_false_skips_done_only(self):
        self._sub(self.assignee, self.sub_user)
        _task, _inst, wf_task, _asg = self._make_task_with_referral()
        self.events.clear()
        with self.captureOnCommitCallbacks(execute=True):
            engine.complete_referral(
                self._fresh(self.assignee), wf_task, action=WorkflowStep.DONE, reply='تحویل', notify_done=False
            )
        kinds = [e['kind'] for e in self.events]
        self.assertNotIn(events.DONE, kinds)
        self.assertIn(events.REMOVED, kinds)
        removed_evt = next(e for e in self.events if e['kind'] == events.REMOVED)
        self.assertEqual(set(removed_evt['user_ids']), {self.sub_user.pk})
        self.assertTrue(WorkflowStep.objects.filter(task=wf_task, action=WorkflowStep.DONE).exists())

    # ── E2: can_act_referral ──

    def test_e2_can_act_referral_principal_and_valid_substitute(self):
        self._sub(self.assignee, self.sub_user)
        _task, inst, wf_task, _asg = self._make_task_with_referral()
        self.assertTrue(engine.can_act_referral(self._fresh(self.assignee), wf_task))
        self.assertTrue(engine.can_act_referral(self._fresh(self.sub_user), wf_task.pk))
        engine.set_allow_substitute(inst, False)
        wf_task = WorkflowTask.objects.select_related('instance').get(pk=wf_task.pk)
        self.assertFalse(engine.can_act_referral(self._fresh(self.sub_user), wf_task))
        self.assertTrue(engine.can_act_referral(self._fresh(self.assignee), wf_task))

    def test_e2_can_act_referral_other_user_superuser_and_closed_task(self):
        _task, _inst, wf_task, _asg = self._make_task_with_referral()
        self.assertFalse(engine.can_act_referral(self._fresh(self.other), wf_task))
        self.assertFalse(engine.can_act_referral(self._fresh(self.creator), wf_task))
        self.assertFalse(engine.can_act_referral(self._fresh(self.su), wf_task))
        inactive = User.objects.create_user(username='th_inactive', password='x', is_active=False)
        self.assertFalse(engine.can_act_referral(inactive, wf_task))
        self.assertFalse(engine.can_act_referral(self._fresh(self.assignee), None))
        self.assertFalse(engine.can_act_referral(self._fresh(self.assignee), 'bad-id'))

        engine.complete_referral(self._fresh(self.assignee), wf_task, action=WorkflowStep.DONE)
        wf_task.refresh_from_db()
        self.assertFalse(engine.can_act_referral(self._fresh(self.assignee), wf_task))

    def test_e2_can_act_referral_rejects_expired_substitute_and_step_task(self):
        self._sub(self.assignee, self.sub_user, offset_start=-5, offset_end=-1)
        _task, inst, wf_task, _asg = self._make_task_with_referral()
        self.assertFalse(engine.can_act_referral(self._fresh(self.sub_user), wf_task))
        step_task = WorkflowTask.objects.create(
            instance=inst,
            step_key='s1',
            step_kind='approve',
            role='employee',
            permission='x',
            track=WorkflowTask.TRACK_STEP,
            target_user=self.assignee,
            is_open=True,
        )
        self.assertFalse(engine.can_act_referral(self._fresh(self.assignee), step_task))

    # ── E3: owns_referral_task hook, helpers, views, serializer ──

    def test_e3_owns_referral_task_hook_and_helpers(self):
        self.assertTrue(engine.kind_has_module_owner(TASK_ENTITY))
        self.assertFalse(engine.kind_has_module_owner('unknown_kind'))
        task, inst, wf_task, asg = self._make_task_with_referral(owned=True)
        self.assertTrue(owns_referral_task(wf_task.pk))
        self.assertTrue(engine.referral_owned_by_module(wf_task))
        self.assertTrue(engine.referral_owned_by_module(wf_task.pk))

        # فقط root_wf_task_id هم مالکیت می‌دهد
        other_wf = engine.refer(self._fresh(self.assignee), inst, [self.other.pk], kind=REFER, parent_task=wf_task.pk)[0]
        asg.current_wf_task_id = other_wf.pk
        asg.save(update_fields=['current_wf_task_id'])
        self.assertTrue(engine.referral_owned_by_module(wf_task))
        self.assertTrue(engine.referral_owned_by_module(other_wf))

        # کار ارجاع بی‌ردیف تخصیص مالکیت ندارد
        unowned_wf = engine.refer(self._fresh(self.assignee), inst, [self.creator.pk], kind=REFER, parent_task=wf_task.pk)[0]
        self.assertFalse(owns_referral_task(unowned_wf.pk))
        self.assertFalse(engine.referral_owned_by_module(unowned_wf))

        # خطای قلاب یعنی False
        def broken(_tid):
            raise RuntimeError('boom')

        with mock.patch.dict(preg._CONTRIBUTIONS, {f'owns_referral_task:{TASK_ENTITY}': [broken]}):
            self.assertFalse(engine.referral_owned_by_module(wf_task))

    def test_e3_task_action_view_owned_gives_403_and_unowned_gives_200(self):
        _task, inst, owned_wf, _asg = self._make_task_with_referral(owned=True)
        unowned_wf = engine.refer(
            self._fresh(self.assignee), inst, [self.other.pk], kind=REFER, parent_task=owned_wf.pk
        )[0]
        r_owned = self._client(self.assignee).post(
            f'/api/workflow/tasks/{owned_wf.pk}/action/',
            {'action': 'done', 'revision': owned_wf.revision},
            format='json',
        )
        self.assertEqual(r_owned.status_code, 403)
        self.assertEqual(r_owned.data, {'error': MSG_USE_MODULE_PAGE, 'code': 'use_module_page'})

        # inform هم همین 403 را می‌گیرد
        _t2, _i2, owned_inf, _a2 = self._make_task_with_referral(kind=INFORM, owned=True)
        r_inf = self._client(self.assignee).post(
            f'/api/workflow/tasks/{owned_inf.pk}/action/',
            {'action': 'seen', 'revision': owned_inf.revision},
            format='json',
        )
        self.assertEqual(r_inf.status_code, 403)
        self.assertEqual(r_inf.data['code'], 'use_module_page')

        # کار ارجاع بی‌مالکیت همچنان با اقدام عمومی 200 می‌شود
        r_unowned = self._client(self.other).post(
            f'/api/workflow/tasks/{unowned_wf.pk}/action/',
            {'action': 'done', 'revision': unowned_wf.revision},
            format='json',
        )
        self.assertEqual(r_unowned.status_code, 200, r_unowned.data)

    def test_e3_instance_refer_view_on_tasks_task_returns_403(self):
        _task, inst, owned_wf, _asg = self._make_task_with_referral(owned=True)
        # سازنده بی‌کارِ باز اجازهٔ ارجاع ندارد (۴۰۴ بی‌لو دادن سند؛ حفظ آزمون C6)
        r_creator = self._client(self.creator).post(
            f'/api/workflow/instances/{inst.pk}/refer/',
            {'targets': [self.other.pk], 'kind': REFER},
            format='json',
        )
        self.assertEqual(r_creator.status_code, 404)

        # گیرندهٔ کار باز (که در غیر این صورت ارجاع فرعی می‌ساخت) ۴۰۳ use_module_page می‌گیرد
        r_assignee = self._client(self.assignee).post(
            f'/api/workflow/instances/{inst.pk}/refer/',
            {'targets': [self.other.pk], 'kind': REFER, 'parent_task': owned_wf.pk},
            format='json',
        )
        self.assertEqual(r_assignee.status_code, 403)
        self.assertEqual(r_assignee.data, {'error': MSG_USE_MODULE_PAGE, 'code': 'use_module_page'})

        # کاربر بیرونی همچنان 404 می‌گیرد (وجود سند لو نمی‌رود)
        r_outsider = self._client(self.outsider).post(
            f'/api/workflow/instances/{inst.pk}/refer/',
            {'targets': [self.other.pk], 'kind': REFER},
            format='json',
        )
        self.assertEqual(r_outsider.status_code, 404)

    def test_e3_task_card_returns_empty_actions_for_owned_task(self):
        _task, inst, owned_wf, _asg = self._make_task_with_referral(owned=True)
        unowned_wf = engine.refer(
            self._fresh(self.assignee), inst, [self.other.pk], kind=REFER, parent_task=owned_wf.pk
        )[0]
        owned_loaded = WorkflowTask.objects.select_related(
            'instance', 'instance__company', 'instance__section', 'referred_by'
        ).get(pk=owned_wf.pk)
        unowned_loaded = WorkflowTask.objects.select_related(
            'instance', 'instance__company', 'instance__section', 'referred_by'
        ).get(pk=unowned_wf.pk)
        self.assertEqual(wf_ser.task_card(owned_loaded)['actions'], [])
        self.assertEqual(wf_ser.task_card(unowned_loaded)['actions'], [WorkflowStep.DONE])

        r_list = self._client(self.assignee).get('/api/workflow/tasks/')
        self.assertEqual(r_list.status_code, 200)
        by_id = {c['task_id']: c for c in r_list.data['results']}
        self.assertEqual(by_id[owned_wf.pk]['actions'], [])

    # ── E4: cancel_referral and set_referral_due with by_module ──

    def _make_task_referred_by_substitute(self):
        # جانشین سازنده (در نقش بررسی‌کنندهٔ قبلیِ کار) ارجاع را باز می‌کند؛ پس referred_by جانشین است نه سازنده
        self._sub(self.creator, self.sub_user)
        task = Task.objects.create(company=self.co, created_by=self.creator, title='کار با جانشین')
        inst = engine.open_for_referral(TASK_WORKFLOW, task, self.creator)
        with _module_referral():
            root_wf = engine.refer(self._fresh(self.creator), inst, [self.creator.pk], kind=REFER)[0]
        sub_wf = engine.refer(
            self._fresh(self.sub_user), inst, [self.assignee.pk], kind=REFER, parent_task=root_wf.pk
        )[0]
        self.assertEqual(sub_wf.referred_by_id, self.sub_user.pk)
        return sub_wf

    def test_e4_cancel_referral_default_refuses_and_by_module_allows_creator(self):
        sub_wf = self._make_task_referred_by_substitute()
        with self.assertRaises(WorkflowPermissionDenied) as cm:
            engine.cancel_referral(self._fresh(self.creator), sub_wf, reason='لغو')
        self.assertEqual(cm.exception.code, 'not_referrer')

        closed = engine.cancel_referral(self._fresh(self.creator), sub_wf, reason='لغو ماژولی', by_module=True)
        closed.refresh_from_db()
        self.assertFalse(closed.is_open)
        self.assertEqual(closed.outcome, WorkflowTask.CANCELLED)

    def test_e4_set_referral_due_default_refuses_and_by_module_allows_creator(self):
        sub_wf = self._make_task_referred_by_substitute()
        new_due = timezone.now() + datetime.timedelta(days=3)
        with self.assertRaises(WorkflowPermissionDenied) as cm:
            engine.set_referral_due(self._fresh(self.creator), sub_wf, new_due)
        self.assertEqual(cm.exception.code, 'not_referrer')

        updated = engine.set_referral_due(self._fresh(self.creator), sub_wf, new_due, by_module=True)
        updated.refresh_from_db()
        self.assertEqual(updated.due_at, new_due)

    def test_e4_by_module_still_enforces_active_and_superuser(self):
        sub_wf = self._make_task_referred_by_substitute()
        new_due = timezone.now() + datetime.timedelta(days=4)
        inactive = User.objects.create_user(username='th_inact_e4', password='x', is_active=False)

        with self.assertRaises(WorkflowPermissionDenied) as cm_su:
            engine.cancel_referral(self._fresh(self.su), sub_wf, by_module=True)
        self.assertEqual(cm_su.exception.code, 'superuser_view_only')

        with self.assertRaises(WorkflowPermissionDenied):
            engine.cancel_referral(inactive, sub_wf, by_module=True)

        with self.assertRaises(WorkflowPermissionDenied) as cm_su2:
            engine.set_referral_due(self._fresh(self.su), sub_wf, new_due, by_module=True)
        self.assertEqual(cm_su2.exception.code, 'superuser_view_only')

        with self.assertRaises(WorkflowPermissionDenied):
            engine.set_referral_due(inactive, sub_wf, new_due, by_module=True)
