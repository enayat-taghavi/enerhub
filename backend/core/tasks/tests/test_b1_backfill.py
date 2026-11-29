from datetime import timedelta
from importlib import import_module

from django.apps import apps
from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from communications.models import Conversation, ConversationType, Message
from companies.models import Company, SectionAssignment
from tasks.models import (
    Task,
    TaskAssignment,
    TaskAssignmentState,
    TaskEvent,
    TaskEventKind,
    TaskSource,
)
from tasks.services import act, create_task
from workflow.models import WorkflowInstance, WorkflowPolicy, WorkflowThreshold

User = get_user_model()
backfill = import_module('tasks.migrations.0003_legacy_backfill')


class B1LegacyBackfillTests(TestCase):
    def setUp(self):
        super().setUp()
        self.client = APIClient()
        self.company = Company.objects.create(code='TASK-BF-1', name='شرکت آزمایشی بازگشت')
        self.creator = User.objects.create_user(username='bf_creator', password='Password123!')
        self.assignee1 = User.objects.create_user(username='bf_assignee1', password='Password123!')
        self.assignee2 = User.objects.create_user(username='bf_assignee2', password='Password123!')
        for u in (self.creator, self.assignee1, self.assignee2):
            SectionAssignment.objects.create(user=u, company=self.company, role='employee', is_active=True)
        self.conv = Conversation.objects.create(
            title='گفتگوی کار چت',
            conv_type=ConversationType.DIRECT,
            created_by=self.creator,
        )
        self.conv.participants.set([self.creator, self.assignee1])
        self.msg = Message.objects.create(conversation=self.conv, sender=self.creator, text='پیام مبنای کار')

    def _auth(self, user):
        self.client.force_authenticate(user=user)

    def _create_via_old_endpoint(self, targets, title='کار آزمایشی', description='توضیح کار'):
        with self.captureOnCommitCallbacks(execute=True):
            task = create_task(
                self.creator,
                company_id=self.company.id,
                message_id=self.msg.id,
                assignee_ids=[u.pk for u in targets],
                title=title,
                description=description,
                due_at=timezone.now() + timedelta(days=2),
                needs_approval=False,
            )
        return {'id': task.pk}

    def _act_via_old_endpoint(self, user, chat_task_id, action, **extra):
        branch_id = extra.pop('task_id')
        asg = TaskAssignment.objects.get(task_id=chat_task_id, root_wf_task_id=branch_id)
        mapped_action = 'submit' if action == 'done' else action
        with self.captureOnCommitCallbacks(execute=True):
            act(
                user,
                chat_task_id,
                asg.pk,
                mapped_action,
                text=extra.get('reason', ''),
                revision=asg.revision,
            )
        return {'id': chat_task_id}

    @staticmethod
    def _branch_id(data, user):
        return TaskAssignment.objects.get(task_id=data['id'], assignee=user).root_wf_task_id

    @staticmethod
    def _to_legacy_shape(task_id):
        inst = WorkflowInstance.objects.get(workflow_key='tasks.task', entity_kind='tasks_task', entity_id=task_id)
        summary = dict(inst.summary or {})
        summary.pop('task_id', None)
        inst.workflow_key = 'communications.chat_task'
        inst.entity_kind = 'communications_chat_task'
        inst.summary = summary
        inst.save(update_fields=['workflow_key', 'entity_kind', 'summary'])
        TaskAssignment.objects.filter(task_id=task_id).delete()
        TaskEvent.objects.filter(task_id=task_id).delete()
        Task.objects.filter(pk=task_id).update(
            needs_approval=False,
            source=TaskSource.CHAT,
            is_closed=False,
            closed_at=None,
        )
        return Task.objects.get(pk=task_id)

    def test_forward_two_recipients_one_done(self):
        data = self._create_via_old_endpoint([self.assignee1, self.assignee2], description='توضیح دوگیرنده')
        branch1 = self._branch_id(data, self.assignee1)
        branch2 = self._branch_id(data, self.assignee2)
        self._act_via_old_endpoint(self.assignee1, data['id'], 'done', task_id=branch1, reason='گزارش تحویل')
        task = self._to_legacy_shape(data['id'])

        backfill.forward(apps, None)

        inst = WorkflowInstance.objects.get(entity_id=task.pk, entity_kind='tasks_task')
        self.assertEqual(inst.workflow_key, 'tasks.task')
        self.assertEqual(inst.summary.get('task_id'), task.pk)
        self.assertEqual(inst.summary.get('title'), task.title)

        a1 = TaskAssignment.objects.get(task=task, assignee=self.assignee1)
        a2 = TaskAssignment.objects.get(task=task, assignee=self.assignee2)
        self.assertEqual(a1.state, TaskAssignmentState.DONE)
        self.assertEqual(a1.holder, '')
        self.assertIsNone(a1.current_wf_task_id)
        self.assertEqual(a1.root_wf_task_id, branch1)
        self.assertIsNotNone(a1.closed_at)

        self.assertEqual(a2.state, TaskAssignmentState.OPEN)
        self.assertEqual(a2.holder, 'assignee')
        self.assertEqual(a2.current_wf_task_id, branch2)
        self.assertEqual(a2.root_wf_task_id, branch2)
        self.assertIsNone(a2.closed_at)

        created_ev = TaskEvent.objects.get(task=task, kind=TaskEventKind.CREATED)
        self.assertIsNone(created_ev.assignment)
        self.assertEqual(created_ev.actor, self.creator)
        self.assertEqual(created_ev.text, 'توضیح دوگیرنده')

        submitted_ev = TaskEvent.objects.get(task=task, assignment=a1, kind=TaskEventKind.SUBMITTED)
        self.assertEqual(submitted_ev.actor, self.assignee1)
        self.assertEqual(submitted_ev.text, 'گزارش تحویل')

    def test_forward_is_idempotent(self):
        data = self._create_via_old_endpoint([self.assignee1, self.assignee2])
        branch1 = self._branch_id(data, self.assignee1)
        self._act_via_old_endpoint(self.assignee1, data['id'], 'start', task_id=branch1)
        self._act_via_old_endpoint(self.assignee1, data['id'], 'done', task_id=branch1, reason='تمام')
        self._to_legacy_shape(data['id'])

        backfill.forward(apps, None)
        assignment_count = TaskAssignment.objects.count()
        event_count = TaskEvent.objects.count()

        backfill.forward(apps, None)
        self.assertEqual(TaskAssignment.objects.count(), assignment_count)
        self.assertEqual(TaskEvent.objects.count(), event_count)

    def test_forward_declined_branch(self):
        data = self._create_via_old_endpoint([self.assignee1])
        branch1 = self._branch_id(data, self.assignee1)
        self._act_via_old_endpoint(self.assignee1, data['id'], 'decline', task_id=branch1, reason='وقت ندارم')
        task = self._to_legacy_shape(data['id'])

        backfill.forward(apps, None)

        a1 = TaskAssignment.objects.get(task=task, assignee=self.assignee1)
        self.assertEqual(a1.state, TaskAssignmentState.DECLINED)
        self.assertEqual(a1.holder, '')
        self.assertIsNone(a1.current_wf_task_id)
        ev = TaskEvent.objects.get(task=task, assignment=a1, kind=TaskEventKind.DECLINED)
        self.assertEqual(ev.actor, self.assignee1)
        self.assertEqual(ev.text, 'وقت ندارم')

    def test_forward_cancelled_branch(self):
        data = self._create_via_old_endpoint([self.assignee1])
        branch1 = self._branch_id(data, self.assignee1)
        self._act_via_old_endpoint(self.creator, data['id'], 'cancel', task_id=branch1, reason='لغو شد')
        task = self._to_legacy_shape(data['id'])

        backfill.forward(apps, None)

        a1 = TaskAssignment.objects.get(task=task, assignee=self.assignee1)
        self.assertEqual(a1.state, TaskAssignmentState.CANCELLED)
        self.assertEqual(a1.holder, '')
        ev = TaskEvent.objects.get(task=task, assignment=a1, kind=TaskEventKind.CANCELLED)
        self.assertEqual(ev.actor, self.creator)

    def test_forward_prefers_open_root_referral_of_the_same_assignee(self):
        from workflow.models import WorkflowTask
        data = self._create_via_old_endpoint([self.assignee1])
        branch1 = self._branch_id(data, self.assignee1)
        self._act_via_old_endpoint(self.assignee1, data['id'], 'decline', task_id=branch1, reason='بعدا')
        reopened = WorkflowTask.objects.get(pk=branch1)
        reopened.pk = None
        reopened.is_open = True
        reopened.closed_at = None
        reopened.closed_by = None
        reopened.outcome = ''
        reopened.reply = ''
        reopened.opened_at = (reopened.opened_at or timezone.now()) + timedelta(minutes=5)
        reopened.save()
        task = self._to_legacy_shape(data['id'])

        backfill.forward(apps, None)

        a1 = TaskAssignment.objects.get(task=task, assignee=self.assignee1)
        self.assertEqual(a1.root_wf_task_id, reopened.pk)
        self.assertEqual(a1.current_wf_task_id, reopened.pk)
        self.assertEqual(a1.state, TaskAssignmentState.OPEN)
        task.refresh_from_db()
        self.assertFalse(task.is_closed)

    def test_forward_started_open_branch(self):
        data = self._create_via_old_endpoint([self.assignee1])
        branch1 = self._branch_id(data, self.assignee1)
        self._act_via_old_endpoint(self.assignee1, data['id'], 'start', task_id=branch1)
        task = self._to_legacy_shape(data['id'])

        backfill.forward(apps, None)

        a1 = TaskAssignment.objects.get(task=task, assignee=self.assignee1)
        self.assertEqual(a1.state, TaskAssignmentState.IN_PROGRESS)
        self.assertEqual(a1.holder, 'assignee')
        self.assertEqual(a1.current_wf_task_id, branch1)
        self.assertIsNotNone(a1.started_at)
        ev = TaskEvent.objects.get(task=task, assignment=a1, kind=TaskEventKind.STARTED)
        self.assertEqual(ev.created_at, a1.started_at)

    def test_forward_task_closed_and_open_flags(self):
        closed_data = self._create_via_old_endpoint([self.assignee1, self.assignee2], title='کار بسته')
        self._act_via_old_endpoint(
            self.assignee1, closed_data['id'], 'done', task_id=self._branch_id(closed_data, self.assignee1)
        )
        self._act_via_old_endpoint(
            self.assignee2, closed_data['id'], 'decline',
            task_id=self._branch_id(closed_data, self.assignee2), reason='رد'
        )
        closed_task = self._to_legacy_shape(closed_data['id'])

        open_data = self._create_via_old_endpoint([self.assignee1, self.assignee2], title='کار باز')
        self._act_via_old_endpoint(
            self.assignee1, open_data['id'], 'done', task_id=self._branch_id(open_data, self.assignee1)
        )
        open_task = self._to_legacy_shape(open_data['id'])

        backfill.forward(apps, None)

        closed_task.refresh_from_db()
        open_task.refresh_from_db()
        self.assertTrue(closed_task.is_closed)
        self.assertIsNotNone(closed_task.closed_at)
        self.assertFalse(open_task.is_closed)
        self.assertIsNone(open_task.closed_at)

    def test_forward_renames_workflow_policy_and_threshold(self):
        policy = WorkflowPolicy.objects.create(
            company=self.company,
            workflow_key='communications.chat_task',
            role_actions={},
        )
        threshold = WorkflowThreshold.objects.create(
            workflow_key='communications.chat_task',
            step_key='approve',
            company=self.company,
            amount=5000,
        )

        backfill.forward(apps, None)

        policy.refresh_from_db()
        threshold.refresh_from_db()
        self.assertEqual(policy.workflow_key, 'tasks.task')
        self.assertEqual(threshold.workflow_key, 'tasks.task')

    def test_backward_restores_keys_and_removes_task_id_from_summary(self):
        data = self._create_via_old_endpoint([self.assignee1])
        task = self._to_legacy_shape(data['id'])
        policy = WorkflowPolicy.objects.create(
            company=self.company,
            workflow_key='communications.chat_task',
            role_actions={},
        )

        backfill.forward(apps, None)
        inst = WorkflowInstance.objects.get(entity_id=task.pk, entity_kind='tasks_task')
        self.assertEqual(inst.summary.get('task_id'), task.pk)

        backfill.backward(apps, None)

        inst.refresh_from_db()
        policy.refresh_from_db()
        self.assertEqual(inst.workflow_key, 'communications.chat_task')
        self.assertEqual(inst.entity_kind, 'communications_chat_task')
        self.assertNotIn('task_id', inst.summary)
        self.assertEqual(inst.summary.get('title'), task.title)
        self.assertEqual(policy.workflow_key, 'communications.chat_task')
