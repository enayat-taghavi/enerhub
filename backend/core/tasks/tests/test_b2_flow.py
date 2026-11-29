"""
تست‌های ماشین وضعیت، اقدام‌های سطح کار، اعلان‌ها، فهرست‌ها و شمارش‌های سیستم کارها (بخش ۴.۳ و ۴.۶).
"""
import datetime
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIRequestFactory
from rest_framework.views import APIView

from communications.models import Conversation, ConversationType, Message
from companies.models import Company, SectionAssignment
from notifications.models import Notification
from tasks.errors import TaskError
from tasks.files import collect_files
from tasks.models import (
    TaskAssignment,
    TaskAssignmentState,
    TaskEvent,
    TaskEventFile,
    TaskEventKind,
)
from tasks.services import (
    OPEN_STATES,
    TASK_CHANGED_MESSAGE,
    act,
    available_actions,
    counts,
    create_task,
    task_act,
    tasks_for,
)
from workflow import events
from workflow.models import WorkflowInstance, WorkflowSubstitute, WorkflowTask

User = get_user_model()


class TaskFlowServiceTests(TestCase):
    def setUp(self):
        super().setUp()
        self.factory = APIRequestFactory()
        self.co = Company.objects.create(code='TF-1', name='شرکت جریان', is_active=True)
        self.co2 = Company.objects.create(code='TF-2', name='شرکت دوم', is_active=True)

        self.creator = User.objects.create_user(username='tf_creator', first_name='علی', last_name='رضایی', password='x')
        self.assignee = User.objects.create_user(username='tf_assignee', first_name='مریم', last_name='کاظمی', password='x')
        self.assignee2 = User.objects.create_user(username='tf_assignee2', first_name='سعید', last_name='تهرانی', password='x')
        self.sub_user = User.objects.create_user(username='tf_sub', first_name='نازنین', last_name='شریفی', password='x')
        self.other = User.objects.create_user(username='tf_other', first_name='پویا', last_name='اکبری', password='x')

        for u in (self.creator, self.assignee, self.assignee2, self.sub_user, self.other):
            SectionAssignment.objects.create(user=u, company=self.co, role='employee', is_active=True)

        self.wf_events = []
        self._recv = lambda sender, event, **kw: self.wf_events.append(event)  # noqa: E731
        events.task_event.connect(self._recv, weak=False, dispatch_uid='tf_b2_flow')
        self.addCleanup(events.task_event.disconnect, dispatch_uid='tf_b2_flow')

    def _fresh(self, user):
        return User.objects.get(pk=user.pk)

    def _make_task(self, *, assignees=None, needs_approval=True, due_at=None, title='کار آزمایشی', message_id=None):
        assignees = assignees or [self.assignee]
        with self.captureOnCommitCallbacks(execute=True):
            task = create_task(
                self._fresh(self.creator),
                company_id=self.co.pk,
                title=title,
                description='شرح اولیه',
                due_at=due_at,
                assignee_ids=[u.pk for u in assignees],
                needs_approval=needs_approval,
                message_id=message_id,
            )
        self._assert_engine_invariants(task)
        return task

    def _assignment(self, task, user=None):
        user = user or self.assignee
        return TaskAssignment.objects.get(task=task, assignee=user)

    def _act(self, user, task, asg, action, **kwargs):
        with self.captureOnCommitCallbacks(execute=True):
            updated = act(self._fresh(user), task.pk, asg.pk, action, **kwargs)
        self._assert_engine_invariants(updated)
        return updated

    def _task_act(self, user, task, action, **kwargs):
        with self.captureOnCommitCallbacks(execute=True):
            updated = task_act(self._fresh(user), task.pk, action, **kwargs)
        self._assert_engine_invariants(updated)
        return updated

    def _assert_engine_invariants(self, task):
        """
        نگهبان هر اقدام: هر تخصیص باز دقیقاً یک کار باز در موتور دارد و هدفش همان دارنده است؛
        تخصیص بسته هیچ کار باز ندارد.
        """
        task.refresh_from_db()
        inst = WorkflowInstance.objects.get(workflow_key='tasks.task', entity_kind='tasks_task', entity_id=task.pk)
        asgs = list(TaskAssignment.objects.filter(task=task).order_by('id'))
        open_asgs = [a for a in asgs if a.state in OPEN_STATES]
        closed_asgs = [a for a in asgs if a.state not in OPEN_STATES]

        open_wf_tasks = list(WorkflowTask.objects.filter(instance=inst, is_open=True))
        self.assertEqual(len(open_wf_tasks), len(open_asgs))
        wf_by_id = {w.pk: w for w in open_wf_tasks}
        self.assertEqual(set(wf_by_id.keys()), {a.current_wf_task_id for a in open_asgs})

        for a in open_asgs:
            self.assertIn(a.holder, ('assignee', 'creator'))
            self.assertIsNotNone(a.current_wf_task_id)
            wf = wf_by_id[a.current_wf_task_id]
            expected_target = a.assignee_id if a.holder == 'assignee' else task.created_by_id
            self.assertEqual(wf.target_user_id, expected_target)

        for a in closed_asgs:
            self.assertEqual(a.holder, '')
            self.assertIsNone(a.current_wf_task_id)
            self.assertIsNotNone(a.closed_at)

        self.assertEqual(task.is_closed, len(open_asgs) == 0)

    def _files_from(self, data):
        wsgi_req = self.factory.post('/api/tasks/', data, format='multipart')
        wsgi_req.user = self.creator
        req = APIView().initialize_request(wsgi_req)
        req.user = self.creator
        return collect_files(req)

    def _add_sub(self, principal, substitute, offset_start=0, offset_end=5):
        today = timezone.localdate()
        return WorkflowSubstitute.objects.create(
            principal=principal,
            substitute=substitute,
            company=self.co,
            start_date=today + timedelta(days=offset_start),
            end_date=today + timedelta(days=offset_end),
        )

    def test_submit_return_start_submit_approve_full_cycle(self):
        task = self._make_task()
        asg = self._assignment(task)

        self._act(self.assignee, task, asg, 'submit', text='تحویل اول', revision=asg.revision)
        asg.refresh_from_db()
        self.assertEqual((asg.state, asg.holder, asg.round, asg.revision), ('submitted', 'creator', 1, 1))
        self.assertIsNotNone(asg.submitted_at)

        self._act(self.creator, task, asg, 'return', text='بند دوم اصلاح شود', revision=asg.revision)
        asg.refresh_from_db()
        self.assertEqual((asg.state, asg.holder, asg.round, asg.revision), ('returned', 'assignee', 2, 2))

        self._act(self.assignee, task, asg, 'start', revision=asg.revision)
        asg.refresh_from_db()
        self.assertEqual((asg.state, asg.holder, asg.round, asg.revision), ('in_progress', 'assignee', 2, 3))
        self.assertIsNotNone(asg.started_at)

        self._act(self.assignee, task, asg, 'submit', text='تحویل نهایی', revision=asg.revision)
        asg.refresh_from_db()
        self.assertEqual((asg.state, asg.holder, asg.round, asg.revision), ('submitted', 'creator', 2, 4))

        self._act(self.creator, task, asg, 'approve', text='عالی بود', revision=asg.revision)
        asg.refresh_from_db()
        task.refresh_from_db()
        self.assertEqual((asg.state, asg.holder, asg.round, asg.revision), ('approved', '', 2, 5))
        self.assertTrue(task.is_closed)
        self.assertIsNotNone(task.closed_at)

        kinds = list(TaskEvent.objects.filter(assignment=asg).order_by('created_at', 'pk').values_list('kind', flat=True))
        self.assertEqual(kinds, ['submitted', 'returned', 'started', 'submitted', 'approved'])

    def test_ask_and_answer_preserves_round_and_restores_started_state(self):
        task = self._make_task()
        asg = self._assignment(task)

        # پیش از start: ask و answer به open برمی‌گرداند
        self._act(self.assignee, task, asg, 'ask', text='سؤال اول', revision=asg.revision)
        asg.refresh_from_db()
        self.assertEqual((asg.state, asg.holder, asg.round), ('info_requested', 'creator', 1))

        self._act(self.creator, task, asg, 'answer', text='پاسخ اول', revision=asg.revision)
        asg.refresh_from_db()
        self.assertEqual((asg.state, asg.holder, asg.round), ('open', 'assignee', 1))

        # پس از start: ask و answer به in_progress برمی‌گرداند
        self._act(self.assignee, task, asg, 'start', revision=asg.revision)
        asg.refresh_from_db()
        self._act(self.assignee, task, asg, 'ask', text='سؤال دوم', revision=asg.revision)
        asg.refresh_from_db()
        self.assertEqual(asg.state, 'info_requested')

        self._act(self.creator, task, asg, 'answer', text='پاسخ دوم', revision=asg.revision)
        asg.refresh_from_db()
        self.assertEqual((asg.state, asg.holder, asg.round), ('in_progress', 'assignee', 1))

    def test_decline_requires_reason_and_closes_assignment(self):
        task = self._make_task()
        asg = self._assignment(task)

        with self.assertRaises(TaskError) as ctx:
            self._act(self.assignee, task, asg, 'decline', text='   ', revision=asg.revision)
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(str(ctx.exception), 'دلیل را بنویسید')

        self._act(self.assignee, task, asg, 'decline', text='در مأموریت هستم', revision=asg.revision)
        asg.refresh_from_db()
        task.refresh_from_db()
        self.assertEqual(asg.state, TaskAssignmentState.DECLINED)
        self.assertTrue(task.is_closed)

    def test_cancel_when_holder_is_assignee_notifies_assignee(self):
        task = self._make_task(title='کار لغوشدنی ۱')
        asg = self._assignment(task)
        Notification.objects.all().delete()

        self._act(self.creator, task, asg, 'cancel', text='نیاز برطرف شد', revision=asg.revision)
        asg.refresh_from_db()
        task.refresh_from_db()
        self.assertEqual(asg.state, TaskAssignmentState.CANCELLED)
        self.assertTrue(task.is_closed)

        n = Notification.objects.get(recipient=self.assignee, notification_type='task_cancelled')
        self.assertEqual(n.title, 'کار لغو شد')
        self.assertEqual(n.url, f'/app/tasks/{task.pk}/thread/{asg.pk}')

    def test_cancel_when_holder_is_creator_closes_and_notifies_assignee(self):
        task = self._make_task(title='کار لغوشدنی ۲')
        asg = self._assignment(task)
        self._act(self.assignee, task, asg, 'submit', text='تحویل', revision=asg.revision)
        asg.refresh_from_db()
        self.assertEqual(asg.holder, 'creator')
        Notification.objects.all().delete()

        self._act(self.creator, task, asg, 'cancel', text='لغو پس از تحویل', revision=asg.revision)
        asg.refresh_from_db()
        task.refresh_from_db()
        self.assertEqual(asg.state, TaskAssignmentState.CANCELLED)
        self.assertTrue(task.is_closed)
        self.assertTrue(
            Notification.objects.filter(recipient=self.assignee, notification_type='task_cancelled').exists()
        )

    def test_task_level_cancel_closes_all_open_assignments_and_keeps_closed_ones(self):
        task = self._make_task(assignees=[self.assignee, self.assignee2])
        a1 = self._assignment(task, self.assignee)
        a2 = self._assignment(task, self.assignee2)

        # یکی را پیش‌تر تأیید می‌کنیم تا بسته باشد
        self._act(self.assignee, task, a1, 'submit', text='انجام شد', revision=a1.revision)
        a1.refresh_from_db()
        self._act(self.creator, task, a1, 'approve', revision=a1.revision)
        a1.refresh_from_db()

        # دومی در حالت برگشت‌خورده یا تحویل است
        self._act(self.assignee2, task, a2, 'start', revision=a2.revision)
        a2.refresh_from_db()

        self._task_act(self.creator, task, 'cancel', text='لغو کلی')
        a1.refresh_from_db()
        a2.refresh_from_db()
        task.refresh_from_db()
        self.assertEqual(a1.state, TaskAssignmentState.APPROVED)
        self.assertEqual(a2.state, TaskAssignmentState.CANCELLED)
        self.assertTrue(task.is_closed)

    def test_set_due_for_both_holders_and_task_level_set_due(self):
        due1 = timezone.now() + timedelta(days=2)
        due2 = timezone.now() + timedelta(days=5)
        due3 = timezone.now() + timedelta(days=7)
        task = self._make_task(assignees=[self.assignee, self.assignee2], due_at=due1)
        a1 = self._assignment(task, self.assignee)
        a2 = self._assignment(task, self.assignee2)

        # دارنده مسئول است
        self._act(self.creator, task, a1, 'set_due', due_at=due2, revision=a1.revision)
        a1.refresh_from_db()
        self.assertEqual(a1.due_at, due2)
        self.assertEqual(WorkflowTask.objects.get(pk=a1.current_wf_task_id).due_at, due2)

        # دارنده سازنده است
        self._act(self.assignee, task, a1, 'submit', text='ارسال', revision=a1.revision)
        a1.refresh_from_db()
        self._act(self.creator, task, a1, 'set_due', due_at=due3, revision=a1.revision)
        a1.refresh_from_db()
        self.assertEqual(a1.due_at, due3)

        # تغییر مهلت سطح کار برای هر دو تخصیص باز
        self._task_act(self.creator, task, 'set_due', due_at=due3)
        a1.refresh_from_db()
        a2.refresh_from_db()
        task.refresh_from_db()
        self.assertEqual(a1.due_at, due3)
        self.assertEqual(a2.due_at, due3)
        self.assertEqual(task.due_at, due3)
        self.assertEqual(
            TaskEvent.objects.filter(task=task, kind=TaskEventKind.DUE_CHANGED).count(),
            4,
        )

    def test_no_approval_submit_closes_as_done_and_emits_engine_done(self):
        task = self._make_task(needs_approval=False)
        asg = self._assignment(task)
        self.wf_events.clear()

        self._act(self.assignee, task, asg, 'submit', text='بدون نیاز به تأیید تمام شد', revision=asg.revision)
        asg.refresh_from_db()
        task.refresh_from_db()
        self.assertEqual(asg.state, TaskAssignmentState.DONE)
        self.assertTrue(task.is_closed)
        done_events = [e for e in self.wf_events if e['kind'] == events.DONE]
        self.assertEqual(len(done_events), 1)
        self.assertIn(self.creator.pk, done_events[0]['user_ids'])

    def test_self_task_disallows_ask_and_submit_closes_as_done(self):
        task = self._make_task(assignees=[self.creator], needs_approval=True)
        self.assertFalse(task.needs_approval)
        asg = self._assignment(task, self.creator)

        with self.assertRaises(TaskError) as ctx:
            self._act(self.creator, task, asg, 'ask', text='سؤال از خودم', revision=asg.revision)
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(ctx.exception.code, 'action_not_allowed')

        self._act(self.creator, task, asg, 'submit', text='انجام شد', revision=asg.revision)
        asg.refresh_from_db()
        task.refresh_from_db()
        self.assertEqual(asg.state, TaskAssignmentState.DONE)
        self.assertTrue(task.is_closed)

    def test_revision_conflict_and_wrong_state_return_409_task_changed(self):
        task = self._make_task()
        asg = self._assignment(task)

        # نسخه قدیمی
        self._act(self.assignee, task, asg, 'start', revision=asg.revision)
        with self.assertRaises(TaskError) as ctx_rev:
            self._act(self.assignee, task, asg, 'submit', text='تحویل', revision=0)
        self.assertEqual(ctx_rev.exception.status, 409)
        self.assertEqual(ctx_rev.exception.code, 'task_changed')
        self.assertEqual(str(ctx_rev.exception), TASK_CHANGED_MESSAGE)

        # اقدام نامجاز در وضعیت جاری با وجود revision درست
        asg.refresh_from_db()
        with self.assertRaises(TaskError) as ctx_state:
            self._act(self.creator, task, asg, 'approve', revision=asg.revision)
        self.assertEqual(ctx_state.exception.status, 409)
        self.assertEqual(ctx_state.exception.code, 'task_changed')

    def test_comment_both_sides_without_revision_and_notifies_other_side(self):
        task = self._make_task()
        asg = self._assignment(task)
        Notification.objects.all().delete()

        # سازنده در حالی که دارنده مسئول است یادداشت می‌گذارد (بی revision)
        self._act(self.creator, task, asg, 'comment', text='لطفاً پیگیری شود')
        asg.refresh_from_db()
        self.assertEqual((asg.state, asg.revision), ('open', 0))
        n1 = Notification.objects.get(recipient=self.assignee, notification_type='task_comment')
        self.assertEqual(n1.title, 'یادداشت تازه روی کار')
        self.assertEqual(n1.message, 'لطفاً پیگیری شود')

        # مسئول پس از تحویل (دارنده سازنده) با فایل پیوست یادداشت می‌گذارد
        self._act(self.assignee, task, asg, 'submit', text='تحویل', revision=asg.revision)
        asg.refresh_from_db()
        pdf = SimpleUploadedFile('note.pdf', b'%PDF-1.4\nnote', content_type='application/pdf')
        files = self._files_from({'file_0': pdf})
        Notification.objects.all().delete()

        self._act(self.assignee, task, asg, 'comment', text='', files=files)
        asg.refresh_from_db()
        self.assertEqual((asg.state, asg.revision), ('submitted', 1))
        self.assertTrue(
            Notification.objects.filter(recipient=self.creator, notification_type='task_comment').exists()
        )
        comment_ev = TaskEvent.objects.filter(assignment=asg, kind=TaskEventKind.COMMENT).last()
        self.assertEqual(TaskEventFile.objects.filter(event=comment_ev).count(), 1)

    def test_substitute_acts_for_assignee_and_creator_with_on_behalf_of(self):
        self._add_sub(self.assignee, self.sub_user)
        task = self._make_task()
        asg = self._assignment(task)

        # جانشین مسئول شروع و تحویل می‌دهد
        self._act(self.sub_user, task, asg, 'start', revision=asg.revision)
        asg.refresh_from_db()
        self._act(self.sub_user, task, asg, 'submit', text='تحویل جانشین', revision=asg.revision)
        asg.refresh_from_db()

        sub_events = list(TaskEvent.objects.filter(assignment=asg).order_by('pk'))
        self.assertEqual(sub_events[0].actor_id, self.sub_user.pk)
        self.assertEqual(sub_events[0].on_behalf_of_id, self.assignee.pk)
        self.assertEqual(sub_events[1].actor_id, self.sub_user.pk)
        self.assertEqual(sub_events[1].on_behalf_of_id, self.assignee.pk)

        # حالا جانشین سازنده (دیگر نه جانشین مسئول) می‌تواند تأیید کند، اما لغو/تغییر مهلت ندارد
        WorkflowSubstitute.objects.all().delete()
        self._add_sub(self.creator, self.sub_user)
        sub_actions = available_actions(self._fresh(self.sub_user), task, asg)
        self.assertEqual(sub_actions, ['approve', 'return', 'comment'])

        with self.assertRaises(TaskError) as ctx_cancel:
            self._act(self.sub_user, task, asg, 'cancel', revision=asg.revision)
        self.assertEqual(ctx_cancel.exception.status, 403)

        self._act(self.sub_user, task, asg, 'approve', text='تأیید جانشین سازنده', revision=asg.revision)
        approve_ev = TaskEvent.objects.get(assignment=asg, kind=TaskEventKind.APPROVED)
        self.assertEqual(approve_ev.actor_id, self.sub_user.pk)
        self.assertEqual(approve_ev.on_behalf_of_id, self.creator.pk)

    def test_approve_creates_module_notification_and_live_send_on_commit(self):
        task = self._make_task(title='کار تاییدی مهم')
        asg = self._assignment(task)
        self._act(self.assignee, task, asg, 'submit', revision=asg.revision)
        asg.refresh_from_db()
        Notification.objects.all().delete()

        with patch('tasks.notify.send_live_notifications') as mock_live:
            self._act(self.creator, task, asg, 'approve', revision=asg.revision)
            mock_live.assert_called_once()
            rows, ntype = mock_live.call_args[0]
            self.assertEqual(ntype, 'task_approved')
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0].title, 'کار شما تأیید شد')
            self.assertEqual(rows[0].message, 'کار تاییدی مهم')
            self.assertEqual(rows[0].url, f'/app/tasks/{task.pk}/thread/{asg.pk}')

    def test_submit_with_approval_emits_no_engine_done_notification(self):
        task = self._make_task()
        asg = self._assignment(task)
        self.wf_events.clear()
        Notification.objects.all().delete()

        self._act(self.assignee, task, asg, 'submit', text='ارسال برای بررسی', revision=asg.revision)
        kinds = [e['kind'] for e in self.wf_events]
        self.assertNotIn(events.DONE, kinds)
        self.assertIn(events.RECEIVED, kinds)
        received_ev = next(e for e in self.wf_events if e['kind'] == events.RECEIVED)
        self.assertEqual(received_ev['user_ids'], [self.creator.pk])
        # فقط یک اعلان «کار تازه» برای سازنده؛ نه «انجام شد»
        creator_notes = list(Notification.objects.filter(recipient=self.creator))
        self.assertEqual(len(creator_notes), 1)
        self.assertNotIn('انجام شد', creator_notes[0].title)

    def test_return_ask_answer_accept_voice_and_reject_empty_or_pdf_only(self):
        task = self._make_task()
        asg = self._assignment(task)

        pdf = SimpleUploadedFile('doc.pdf', b'%PDF-1.4\nx', content_type='application/pdf')
        pdf_only = self._files_from({'file_0': pdf})

        # ask با متن خالی یا فقط pdf رد می‌شود
        for bad_files in ((), pdf_only):
            with self.assertRaises(TaskError) as ctx:
                self._act(self.assignee, task, asg, 'ask', text='', files=bad_files, revision=asg.revision)
            self.assertEqual(ctx.exception.status, 400)
            self.assertEqual(str(ctx.exception), 'متن یا صدا را وارد کنید')

        # ask با صدا پذیرفته می‌شود
        voice = SimpleUploadedFile('voice_1_7s.webm', b'webm-ask', content_type='audio/webm')
        self._act(self.assignee, task, asg, 'ask', text='', files=self._files_from({'voice': voice}), revision=asg.revision)
        asg.refresh_from_db()

        # answer با متن خالی رد و با صدا پذیرفته می‌شود
        with self.assertRaises(TaskError) as ctx_ans:
            self._act(self.creator, task, asg, 'answer', text='', revision=asg.revision)
        self.assertEqual(str(ctx_ans.exception), 'متن یا صدا را وارد کنید')

        voice2 = SimpleUploadedFile('voice_2_8s.webm', b'webm-ans', content_type='audio/webm')
        self._act(self.creator, task, asg, 'answer', text='', files=self._files_from({'voice': voice2}), revision=asg.revision)
        asg.refresh_from_db()

        # submit -> return با صدا
        self._act(self.assignee, task, asg, 'submit', revision=asg.revision)
        asg.refresh_from_db()
        with self.assertRaises(TaskError) as ctx_ret:
            self._act(self.creator, task, asg, 'return', text='', revision=asg.revision)
        self.assertEqual(str(ctx_ret.exception), 'متن یا صدا را وارد کنید')

        voice3 = SimpleUploadedFile('voice_3_5s.webm', b'webm-ret', content_type='audio/webm')
        self._act(self.creator, task, asg, 'return', text='', files=self._files_from({'voice': voice3}), revision=asg.revision)
        asg.refresh_from_db()
        self.assertEqual((asg.state, asg.round), ('returned', 2))

    def test_text_max_4000_enforced_across_actions(self):
        task = self._make_task()
        asg = self._assignment(task)
        too_long = 'الف' * 4001
        with self.assertRaises(TaskError) as ctx:
            self._act(self.creator, task, asg, 'comment', text=too_long)
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(str(ctx.exception), 'متن بیش از اندازه بلند است')

    def test_return_due_date_rule_keeps_future_and_drops_past(self):
        future_due = timezone.now() + timedelta(days=4)
        task = self._make_task(due_at=future_due)
        asg = self._assignment(task)

        self._act(self.assignee, task, asg, 'submit', revision=asg.revision)
        asg.refresh_from_db()
        self._act(self.creator, task, asg, 'return', text='اصلاح شود', revision=asg.revision)
        asg.refresh_from_db()
        wf_future = WorkflowTask.objects.get(pk=asg.current_wf_task_id)
        self.assertEqual(wf_future.due_at, future_due)

        # شبیه‌سازی مهلت گذشته روی تخصیص پیش از برگشت بعدی
        past_due = timezone.now() - timedelta(hours=2)
        TaskAssignment.objects.filter(pk=asg.pk).update(due_at=past_due)
        asg.refresh_from_db()
        self._act(self.assignee, task, asg, 'submit', revision=asg.revision)
        asg.refresh_from_db()
        self._act(self.creator, task, asg, 'return', text='اصلاح دوباره', revision=asg.revision)
        asg.refresh_from_db()
        wf_past = WorkflowTask.objects.get(pk=asg.current_wf_task_id)
        self.assertIsNone(wf_past.due_at)

    def test_available_actions_order_and_role_filtering(self):
        task = self._make_task()
        asg = self._assignment(task)
        self.assertEqual(
            available_actions(self._fresh(self.assignee), task, asg),
            ['start', 'submit', 'ask', 'comment', 'decline'],
        )
        self.assertEqual(
            available_actions(self._fresh(self.creator), task, asg),
            ['comment', 'cancel', 'set_due'],
        )
        self.assertEqual(available_actions(self._fresh(self.other), task, asg), [])

        self._act(self.assignee, task, asg, 'submit', revision=asg.revision)
        asg.refresh_from_db()
        self.assertEqual(
            available_actions(self._fresh(self.creator), task, asg),
            ['approve', 'return', 'comment', 'cancel', 'set_due'],
        )
        self.assertEqual(available_actions(self._fresh(self.assignee), task, asg), ['comment'])

        self._act(self.creator, task, asg, 'approve', revision=asg.revision)
        asg.refresh_from_db()
        self.assertEqual(available_actions(self._fresh(self.creator), task, asg), [])

    def test_multi_assignee_task_closes_only_when_last_assignment_closes(self):
        task = self._make_task(assignees=[self.assignee, self.assignee2])
        a1 = self._assignment(task, self.assignee)
        a2 = self._assignment(task, self.assignee2)

        self._act(self.assignee, task, a1, 'submit', revision=a1.revision)
        a1.refresh_from_db()
        self._act(self.creator, task, a1, 'approve', revision=a1.revision)
        task.refresh_from_db()
        self.assertFalse(task.is_closed)
        self.assertIsNone(task.closed_at)

        self._act(self.assignee2, task, a2, 'decline', text='امکان‌پذیر نیست', revision=a2.revision)
        task.refresh_from_db()
        self.assertTrue(task.is_closed)
        self.assertIsNotNone(task.closed_at)

    def test_lists_boxes_and_counts(self):
        self._add_sub(self.assignee, self.sub_user)
        t_open = self._make_task(title='کار منتظر مسئول')
        t_sub = self._make_task(title='کار منتظر تأیید')
        a_sub = self._assignment(t_sub)
        self._act(self.assignee, t_sub, a_sub, 'submit', revision=a_sub.revision)

        t_closed = self._make_task(title='کار تمام‌شده', needs_approval=False)
        a_closed = self._assignment(t_closed)
        self._act(self.assignee, t_closed, a_closed, 'submit', revision=a_closed.revision)

        # کارتابل مسئول: t_open منتظر اوست؛ کارهای باز سپرده‌شده به او t_open و t_sub
        w_assignee, w_cnt = tasks_for(self._fresh(self.assignee), 'waiting_me')
        self.assertEqual([t.pk for t in w_assignee], [t_open.pk])
        self.assertEqual(w_cnt, 1)

        # جانشین مسئول هم t_open را در waiting_me می‌بیند
        w_sub, _ = tasks_for(self._fresh(self.sub_user), 'waiting_me')
        self.assertEqual([t.pk for t in w_sub], [t_open.pk])

        # کارتابل سازنده: t_sub منتظر تأیید اوست؛ open_created هر دو باز است
        w_creator, _ = tasks_for(self._fresh(self.creator), 'waiting_me')
        self.assertEqual([t.pk for t in w_creator], [t_sub.pk])
        c_creator, _ = tasks_for(self._fresh(self.creator), 'created')
        self.assertEqual({t.pk for t in c_creator}, {t_open.pk, t_sub.pk})

        a_list, _ = tasks_for(self._fresh(self.assignee), 'assigned')
        self.assertEqual({t.pk for t in a_list}, {t_open.pk, t_sub.pk})

        closed_list, _ = tasks_for(self._fresh(self.assignee), 'closed')
        self.assertEqual([t.pk for t in closed_list], [t_closed.pk])

        all_list, all_cnt = tasks_for(self._fresh(self.assignee), 'all')
        self.assertEqual(all_cnt, 3)
        self.assertEqual({t.pk for t in all_list}, {t_open.pk, t_sub.pk, t_closed.pk})

        self.assertEqual(
            counts(self._fresh(self.assignee)),
            {'waiting_me': 1, 'open_created': 0, 'open_assigned': 2},
        )
        self.assertEqual(
            counts(self._fresh(self.creator)),
            {'waiting_me': 1, 'open_created': 2, 'open_assigned': 0},
        )

    def test_lists_search_q_conversation_id_pagination_and_left_company(self):
        conv = Conversation.objects.create(title='گروه', conv_type=ConversationType.GROUP, created_by=self.creator)
        conv.participants.add(self.creator, self.assignee)
        msg = Message.objects.create(conversation=conv, sender=self.creator, text='پیام گروهی')

        t1 = self._make_task(title='فاکتور آبان', message_id=msg.pk)
        t2 = self._make_task(title='گزارش مهر')
        t3 = self._make_task(title='فاکتور آذر')

        # جستجوی q با کمتر از ۲ نویسه فیلتر نمی‌کند
        all_rows, cnt_short = tasks_for(self._fresh(self.assignee), 'assigned', q='ف')
        self.assertEqual(cnt_short, 3)

        filtered, cnt_q = tasks_for(self._fresh(self.assignee), 'assigned', q='فاکتور')
        self.assertEqual(cnt_q, 2)
        self.assertEqual({t.pk for t in filtered}, {t1.pk, t3.pk})

        # conversation_id بدون صفحه‌بندی و بی‌توجه به box
        conv_rows, conv_cnt = tasks_for(self._fresh(self.assignee), 'closed', conversation_id=conv.pk)
        self.assertEqual(conv_cnt, 1)
        self.assertEqual([t.pk for t in conv_rows], [t1.pk])

        # صفحه‌بندی به ترتیب تازه‌ترین فعالیت
        page1, total = tasks_for(self._fresh(self.assignee), 'assigned', page=1, page_size=2)
        page2, _ = tasks_for(self._fresh(self.assignee), 'assigned', page=2, page_size=2)
        self.assertEqual(total, 3)
        self.assertEqual([t.pk for t in page1], [t3.pk, t2.pk])
        self.assertEqual([t.pk for t in page2], [t1.pk])

        # کاربر خارج‌شده از شرکت دیگر کارهایش را نمی‌بیند
        SectionAssignment.objects.filter(user=self.assignee, company=self.co).update(is_active=False)
        left_rows, left_cnt = tasks_for(self._fresh(self.assignee), 'all')
        self.assertEqual((left_rows, left_cnt), ([], 0))
        self.assertEqual(counts(self._fresh(self.assignee)), {'waiting_me': 0, 'open_created': 0, 'open_assigned': 0})

    def test_broadcast_document_changed_only_to_task_people_open_and_closed(self):
        from unittest.mock import AsyncMock, MagicMock

        def sent(layer):
            return [(c.args[0], c.args[1]) for c in layer.group_send.await_args_list
                    if c.args[1].get('type_str') == 'document_changed' and c.args[1].get('doc_type') == 'task']

        layer = MagicMock()
        layer.group_send = AsyncMock()
        with patch('channels.layers.get_channel_layer', return_value=layer):
            task = self._make_task()
            first = sent(layer)
            # only the creator and the assignee, never the company channel
            self.assertEqual({g for g, _ in first}, {f'user_{self.creator.pk}', f'user_{self.assignee.pk}'})
            for _, payload in first:
                self.assertEqual(payload['type_str'], 'document_changed')
                self.assertEqual((payload['doc_type'], payload['doc_id']), ('task', task.pk))
                self.assertEqual((payload['status'], payload['action']), ('open', 'created'))
                self.assertEqual(payload['company_id'], self.co.pk)

            asg = self._assignment(task)
            self._act(self.assignee, task, asg, 'submit', revision=asg.revision)
            asg.refresh_from_db()
            layer.group_send.reset_mock()
            self._act(self.creator, task, asg, 'approve', revision=asg.revision)
            last = sent(layer)
            self.assertEqual({g for g, _ in last}, {f'user_{self.creator.pk}', f'user_{self.assignee.pk}'})
            self.assertTrue(all(p['status'] == 'closed' for _, p in last))
