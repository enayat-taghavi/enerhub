"""
پوشش منتقل‌شده از آزمون‌های اندپوینت‌های پیشین یادآوری و کار چت (B4) به API و سرویس‌های جدید کارها.
"""
import shutil
import tempfile
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from communications.models import Conversation, ConversationType, Message, MessageAttachment
from companies.models import Company, SectionAssignment
from notifications.models import Notification
from tasks.engine_bridge import TASK_WORKFLOW
from tasks.models import Reminder, Task, TaskMessageFile
from tasks.reminders import reschedule_reminder, send_due_reminders
from workflow import engine
from workflow.errors import WorkflowError
from workflow.events import REMINDER, task_event
from workflow.models import WorkflowTask
from workflow.registry import REFER
from workflow.scheduler import run_tick, send_reminders

User = get_user_model()

TASKS_URL = '/api/tasks/'
REMINDERS_URL = '/api/tasks/reminders/'


class B4MovedReminderCoverageTests(TestCase):
    def setUp(self):
        super().setUp()
        self.co = Company.objects.create(code='B4R-1', name='شرکت یادآوری B4', is_active=True)
        self.co2 = Company.objects.create(code='B4R-2', name='شرکت بیرونی B4', is_active=True)

        self.creator = User.objects.create_user(
            username='b4r_creator', first_name='علی', last_name='رضایی', password='x', is_active=True
        )
        self.peer = User.objects.create_user(
            username='b4r_peer', first_name='سارا', last_name='محمدی', password='x', is_active=True
        )
        self.outsider = User.objects.create_user(
            username='b4r_outsider', first_name='حسین', last_name='اکبری', password='x', is_active=True
        )
        for u in (self.creator, self.peer):
            SectionAssignment.objects.create(user=u, company=self.co, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.outsider, company=self.co2, role='employee', is_active=True)

        self.conv = Conversation.objects.create(title='گفتگوی B4', conv_type=ConversationType.DIRECT, created_by=self.creator)
        self.conv.participants.set([self.creator, self.peer])
        self.msg = Message.objects.create(conversation=self.conv, sender=self.peer, text='متن پیام اصلی')

    def _client(self, user=None):
        client = APIClient()
        if user is not None:
            client.force_authenticate(user=user)
        return client

    def _tick(self, now):
        with self.captureOnCommitCallbacks(execute=True):
            return send_due_reminders(now)

    def test_message_reminder_create_list_with_note_and_deleted_message_keeps_snapshot(self):
        client = self._client(self.creator)
        msg_keep = Message.objects.create(conversation=self.conv, sender=self.peer, text='keep me')
        resp = client.post(
            REMINDERS_URL,
            {
                'message_id': msg_keep.pk,
                'remind_at': (timezone.now() + timedelta(minutes=10)).isoformat(),
                'note': '',
            },
            format='json',
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.data)
        rem_id = resp.data['id']

        listed = client.get(REMINDERS_URL)
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        self.assertEqual([r['id'] for r in listed.data], [rem_id])
        self.assertEqual(listed.data[0]['message_text'], 'keep me')
        self.assertEqual(listed.data[0]['conversation_id'], self.conv.pk)

        # کاربر بیرون از گفتگو یادآوری نمی‌سازد
        outsider_resp = self._client(self.outsider).post(
            REMINDERS_URL,
            {'message_id': msg_keep.pk, 'remind_at': (timezone.now() + timedelta(minutes=10)).isoformat()},
            format='json',
        )
        self.assertEqual(outsider_resp.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(Reminder.objects.count(), 1)

        # حذف پیام عکس متن را نگه می‌دارد و اعلان با همان متن می‌رود
        msg_keep.text = ''
        msg_keep.is_deleted = True
        msg_keep.save(update_fields=['text', 'is_deleted', 'updated_at'])

        self.assertEqual(self._tick(timezone.now() + timedelta(minutes=11)), 1)
        rem = Reminder.objects.get(pk=rem_id)
        self.assertEqual(rem.message_text, 'keep me')
        notif = Notification.objects.get(recipient=self.creator, notification_type='chat_reminder')
        self.assertIn('keep me', notif.message)

    def test_reminder_not_sent_early_and_run_tick_idempotent(self):
        client = self._client(self.creator)
        resp = client.post(
            REMINDERS_URL,
            {
                'message_id': self.msg.pk,
                'remind_at': (timezone.now() + timedelta(minutes=10)).isoformat(),
                'note': 'یادداشت',
            },
            format='json',
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED)
        rem_id = resp.data['id']

        later = timezone.now() + timedelta(minutes=11)
        self.assertEqual(self._tick(timezone.now()), 0)
        self.assertEqual(self._tick(later), 1)
        self.assertEqual(self._tick(later), 0)
        with self.captureOnCommitCallbacks(execute=True):
            stats = run_tick(later + timedelta(minutes=1), last_reconciled_at=later)
        self.assertEqual(stats['steps'].get('task_reminders'), 0)
        self.assertEqual(
            Notification.objects.filter(recipient=self.creator, notification_type='chat_reminder').count(),
            1,
        )
        self.assertIsNotNone(Reminder.objects.get(pk=rem_id).sent_at)

    def test_reschedule_reminder_service_reopens_sent_once_and_patch_open(self):
        client = self._client(self.creator)
        rem_id = client.post(
            REMINDERS_URL,
            {'message_id': self.msg.pk, 'remind_at': (timezone.now() + timedelta(minutes=10)).isoformat()},
            format='json',
        ).data['id']

        # تعویق یادآوری باز از راه API جدید
        patch_at = timezone.now() + timedelta(minutes=25)
        patched = client.patch(REMINDERS_URL + f'{rem_id}/', {'remind_at': patch_at.isoformat()}, format='json')
        self.assertEqual(patched.status_code, status.HTTP_200_OK, patched.data)
        self.assertEqual(self._tick(timezone.now() + timedelta(minutes=12)), 0)
        self.assertEqual(self._tick(patch_at + timedelta(minutes=1)), 1)

        # بازگشایی یادآوری ارسال‌شده از راه سرویس تعویق
        snooze_at = patch_at + timedelta(hours=1)
        reopened = reschedule_reminder(self.creator, rem_id, remind_at=snooze_at)
        self.assertIsNone(reopened.sent_at)
        self.assertEqual(self._tick(snooze_at - timedelta(minutes=1)), 0)
        self.assertEqual(self._tick(snooze_at + timedelta(minutes=1)), 1)
        self.assertEqual(self._tick(snooze_at + timedelta(minutes=2)), 0)
        self.assertEqual(
            Notification.objects.filter(recipient=self.creator, notification_type='chat_reminder').count(),
            2,
        )


class B4MovedTaskCoverageTests(TestCase):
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
        super().setUp()
        self.co = Company.objects.create(code='B4T-1', name='شرکت کار B4', is_active=True)
        self.co2 = Company.objects.create(code='B4T-2', name='شرکت دیگر B4', is_active=True)

        self.su = User.objects.create_superuser(username='b4t_su', email='su@b4t.test', password='x')
        self.creator = User.objects.create_user(
            username='b4t_creator', first_name='علی', last_name='رضایی', password='x', is_active=True
        )
        self.assignee = User.objects.create_user(
            username='b4t_assignee', first_name='مریم', last_name='کاظمی', password='x', is_active=True
        )
        self.colleague = User.objects.create_user(
            username='b4t_colleague', first_name='سعید', last_name='تهرانی', password='x', is_active=True
        )
        self.outsider = User.objects.create_user(
            username='b4t_outsider', first_name='حسین', last_name='اکبری', password='x', is_active=True
        )
        for u in (self.creator, self.assignee, self.colleague):
            SectionAssignment.objects.create(user=u, company=self.co, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.outsider, company=self.co2, role='employee', is_active=True)

        self.conv = Conversation.objects.create(title='گفتگوی کار B4', conv_type=ConversationType.DIRECT, created_by=self.creator)
        self.conv.participants.set([self.creator, self.assignee])
        self.msg = Message.objects.create(conversation=self.conv, sender=self.creator, text='پیام مبنای کار')

    def _client(self, user=None):
        client = APIClient()
        if user is not None:
            client.force_authenticate(user=user)
        return client

    def _create_task(self, user=None, *, assignee_ids=None, message_id=None, **extra):
        user = user or self.creator
        body = {
            'company_id': self.co.pk,
            'title': 'بررسی',
            'assignee_ids': assignee_ids or [self.assignee.pk],
            'due_at': (timezone.now() + timedelta(days=2)).isoformat(),
        }
        if message_id is not None:
            body['message_id'] = message_id
        body.update(extra)
        with self.captureOnCommitCallbacks(execute=True):
            return self._client(user).post(TASKS_URL, body, format='json')

    def _act_asg(self, user, task_id, asg_id, action, **extra):
        with self.captureOnCommitCallbacks(execute=True):
            return self._client(user).post(
                f'{TASKS_URL}{task_id}/assignments/{asg_id}/action/',
                {'action': action, **extra},
                format='json',
            )

    def test_create_from_message_for_other_and_self_and_access_guards(self):
        resp = self._create_task(
            self.creator,
            assignee_ids=[self.assignee.pk, self.creator.pk],
            message_id=self.msg.pk,
            priority='urgent',
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.data)
        data = resp.json()
        task = Task.objects.get(pk=data['id'])
        self.assertEqual(task.priority, 'urgent')
        self.assertEqual(task.conversation_id, self.conv.pk)
        self.assertEqual(len(data['assignments']), 2)
        self.assertFalse(data['is_closed'])

        mine = self._client(self.creator).get('/api/workflow/tasks/').json()
        items = mine.get('results', mine) if isinstance(mine, dict) else mine
        self.assertTrue(any(c['workflow_key'] == TASK_WORKFLOW and c['entity_id'] == task.pk for c in items))

        # گیرندهٔ بیرون از شرکت ← 400
        out_target = self._create_task(self.creator, assignee_ids=[self.outsider.pk], message_id=self.msg.pk)
        self.assertEqual(out_target.status_code, status.HTTP_400_BAD_REQUEST)

        # سازندهٔ بیرون از گفتگو ← 404
        out_creator = self._create_task(
            self.outsider,
            company_id=self.co2.pk,
            assignee_ids=[self.outsider.pk],
            message_id=self.msg.pk,
        )
        self.assertEqual(out_creator.status_code, status.HTTP_404_NOT_FOUND)

        # مدیر کل حتی با عضویت شرکت و گفتگو نمی‌تواند بسازد ← 403
        SectionAssignment.objects.create(user=self.su, company=self.co, role='employee', is_active=True)
        self.conv.participants.add(self.su)
        su_resp = self._create_task(self.su, assignee_ids=[self.assignee.pk], message_id=self.msg.pk)
        self.assertEqual(su_resp.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(Task.objects.count(), 1)

    def test_self_target_still_refused_for_other_workflows(self):
        with self.assertRaises(WorkflowError):
            engine._clean_targets(self.creator, [self.creator.pk])

    def test_decline_api_requires_reason_and_notifies_creator(self):
        data = self._create_task().json()
        task_id = data['id']
        asg = data['assignments'][0]

        bad = self._act_asg(self.assignee, task_id, asg['id'], 'decline', revision=asg['revision'], text='')
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)

        Notification.objects.all().delete()
        ok = self._act_asg(
            self.assignee, task_id, asg['id'], 'decline', revision=asg['revision'], text='وقت ندارم'
        )
        self.assertEqual(ok.status_code, status.HTTP_200_OK, ok.content)
        res = ok.json()
        self.assertTrue(res['is_closed'])
        self.assertEqual(res['assignments'][0]['state'], 'declined')
        self.assertTrue(
            Notification.objects.filter(recipient=self.creator, notification_type='workflow_task').exists()
        )

    def test_assignee_cannot_cancel_or_set_due_creator_can(self):
        data = self._create_task().json()
        task_id = data['id']
        asg = data['assignments'][0]
        new_due = (timezone.now() + timedelta(days=4)).isoformat()

        # مسئول نه در سطح کار و نه در سطح تخصیص نمی‌تواند لغو یا تغییر مهلت بدهد
        self.assertEqual(
            self._client(self.assignee).post(f'{TASKS_URL}{task_id}/action/', {'action': 'cancel'}, format='json').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self._client(self.assignee)
            .post(f'{TASKS_URL}{task_id}/action/', {'action': 'set_due', 'due_at': new_due}, format='json')
            .status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self._act_asg(self.assignee, task_id, asg['id'], 'cancel', revision=asg['revision']).status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self._act_asg(
                self.assignee, task_id, asg['id'], 'set_due', revision=asg['revision'], due_at=new_due
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # سازنده لغو می‌کند و هیچ کار باز موتور باقی نمی‌ماند
        with self.captureOnCommitCallbacks(execute=True):
            cancel_res = self._client(self.creator).post(
                f'{TASKS_URL}{task_id}/action/', {'action': 'cancel'}, format='json'
            )
        self.assertEqual(cancel_res.status_code, status.HTTP_200_OK, cancel_res.content)
        self.assertTrue(cancel_res.json()['is_closed'])
        self.assertEqual(cancel_res.json()['assignments'][0]['state'], 'cancelled')
        self.assertFalse(
            WorkflowTask.objects.filter(instance__workflow_key=TASK_WORKFLOW, instance__entity_id=task_id, is_open=True).exists()
        )

    def test_set_due_resets_workflow_reminder_and_rejects_past(self):
        data = self._create_task().json()
        task_id = data['id']
        asg = data['assignments'][0]
        wt = WorkflowTask.objects.get(instance__workflow_key=TASK_WORKFLOW, instance__entity_id=task_id, is_open=True)
        wt.reminder_sent_at = timezone.now()
        wt.save(update_fields=['reminder_sent_at'])

        past = (timezone.now() - timedelta(hours=1)).isoformat()
        self.assertEqual(
            self._act_asg(self.creator, task_id, asg['id'], 'set_due', revision=asg['revision'], due_at=past).status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            self._client(self.creator)
            .post(f'{TASKS_URL}{task_id}/action/', {'action': 'set_due', 'due_at': past}, format='json')
            .status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        new_due = timezone.now() + timedelta(days=5)
        resp = self._act_asg(
            self.creator, task_id, asg['id'], 'set_due', revision=asg['revision'], due_at=new_due.isoformat()
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        wt.refresh_from_db()
        self.assertIsNone(wt.reminder_sent_at)
        self.assertAlmostEqual(wt.due_at.timestamp(), new_due.timestamp(), delta=1)

    def test_workflow_due_reminder_emitted_before_due(self):
        data = self._create_task(due_at=(timezone.now() + timedelta(hours=3)).isoformat()).json()
        wt = WorkflowTask.objects.get(
            instance__workflow_key=TASK_WORKFLOW, instance__entity_id=data['id'], is_open=True
        )
        got = []

        def _listener(sender, event, **kwargs):
            got.append(event)

        task_event.connect(_listener)
        try:
            with self.captureOnCommitCallbacks(execute=True):
                send_reminders(timezone.now() + timedelta(hours=2, minutes=30), timezone.localdate())
        finally:
            task_event.disconnect(_listener)

        self.assertTrue(any(e['kind'] == REMINDER and e['task_id'] == wt.pk for e in got))

    def test_superuser_blind_on_workflow_history_referrals_and_read(self):
        data = self._create_task().json()
        task_id = data['id']
        wt = WorkflowTask.objects.get(
            instance__workflow_key=TASK_WORKFLOW, instance__entity_id=task_id, is_open=True
        )
        su_client = self._client(self.su)
        for kind in ('tasks_task', 'communications_chat_task'):
            hist = su_client.get('/api/workflow/history/', {'kind': kind, 'id': task_id})
            self.assertEqual(hist.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(
            su_client.get(f'/api/workflow/instances/{wt.instance_id}/referrals/').status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            su_client.post(f'/api/workflow/tasks/{wt.pk}/read/').status_code,
            status.HTTP_404_NOT_FOUND,
        )

    def test_creator_cancel_closes_assignment_even_with_sub_referral(self):
        data = self._create_task().json()
        task_id = data['id']
        wt = WorkflowTask.objects.get(
            instance__workflow_key=TASK_WORKFLOW, instance__entity_id=task_id, is_open=True
        )
        with self.captureOnCommitCallbacks(execute=True):
            engine.refer(self.assignee, wt.instance_id, [self.colleague.pk], kind=REFER, parent_task=wt.pk)
        with self.captureOnCommitCallbacks(execute=True):
            resp = self._client(self.creator).post(
                f'{TASKS_URL}{task_id}/action/', {'action': 'cancel'}, format='json'
            )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        wt.refresh_from_db()
        self.assertFalse(wt.is_open)

    def test_recipient_outside_conversation_does_not_see_the_message(self):
        # user decision 19 Nov 2026: the source message is only for the creator and conversation members
        data = self._create_task(assignee_ids=[self.colleague.pk], message_id=self.msg.pk).json()
        task_id = data['id']

        creator_detail = self._client(self.creator).get(f'{TASKS_URL}{task_id}/')
        self.assertEqual(creator_detail.status_code, status.HTTP_200_OK)
        self.assertTrue(creator_detail.json()['can_open_message'])

        colleague_detail = self._client(self.colleague).get(f'{TASKS_URL}{task_id}/')
        self.assertEqual(colleague_detail.status_code, status.HTTP_200_OK, colleague_detail.content)
        self.assertFalse(colleague_detail.json()['can_open_message'])
        self.assertEqual(colleague_detail.json()['message_text'], '')
        self.assertEqual(creator_detail.json()['message_text'], 'پیام مبنای کار')

    def test_message_delete_keeps_task_snapshot_and_downloadable_file(self):
        msg = Message.objects.create(conversation=self.conv, sender=self.creator, text='with file')
        name = default_storage.save('chat_attachments/test_b4/keep.pdf', ContentFile(b'%PDF-1.4 b4'))
        MessageAttachment.objects.create(
            message=msg, file=name, file_name='keep.pdf', file_size=11, content_type='application/pdf'
        )
        data = self._create_task(message_id=msg.pk).json()
        task_id = data['id']
        self.assertEqual(len(data['message_files']), 1)

        try:
            with self.captureOnCommitCallbacks(execute=True):
                del_resp = self._client(self.creator).delete(f'/api/communications/messages/{msg.id}/')
            self.assertIn(del_resp.status_code, (status.HTTP_200_OK, status.HTTP_204_NO_CONTENT), del_resp.content)
            self.assertFalse(MessageAttachment.all_objects.filter(message=msg).exists())
            self.assertTrue(default_storage.exists(name))
            self.assertTrue(TaskMessageFile.objects.filter(file=name).exists())

            detail = self._client(self.assignee).get(f'{TASKS_URL}{task_id}/')
            self.assertEqual(detail.status_code, status.HTTP_200_OK)
            self.assertEqual(detail.json()['message_text'], 'with file')

            dl_url = detail.json()['message_files'][0]['download_url']
            dl = self._client(self.assignee).get(dl_url)
            self.assertEqual(dl.status_code, status.HTTP_200_OK)
            self.assertEqual(b''.join(dl.streaming_content), b'%PDF-1.4 b4')

            self.assertEqual(self._client(self.outsider).get(dl_url).status_code, status.HTTP_404_NOT_FOUND)
        finally:
            TaskMessageFile.objects.filter(file=name).delete()
            try:
                if default_storage.exists(name):
                    default_storage.delete(name)
            except PermissionError:
                pass
