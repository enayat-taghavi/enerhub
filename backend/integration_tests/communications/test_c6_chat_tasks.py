"""
چ۶ (طرح کارهای چت): تبدیل پیام به کار (سرور).
- ساخت برای خود و دیگری؛ گیرندهٔ بیرون از شرکت ← 400؛ کاربر بیرون از گفتگو ← 404
- انجام، «نمی‌توانم» (دلیل اجباری)، «شروع کردم»، لغو و تغییر مهلت؛ یادآوری پیش از مهلت
- حذف پیام کار را خراب نمی‌کند و فایل می‌ماند؛ کاربر بیرون از کار و مدیر کل ← 404
"""
from datetime import timedelta

from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.utils import timezone
from rest_framework import status

from communications.chat_tasks import CHAT_TASK_WORKFLOW
from communications.models import ChatTask, ChatTaskAttachment, Message, MessageAttachment
from workflow.models import WorkflowTask
from workflow.scheduler import send_reminders
from workflow.events import REMINDER, task_event
from .base import BaseCommsTestCase

URL = '/api/communications/chat-tasks/'


class C6ChatTaskTests(BaseCommsTestCase):
    def setUp(self):
        super().setUp()
        from companies.models import SectionAssignment
        for u in (self.manager_wh1, self.staff_wh1):
            SectionAssignment.objects.create(user=u, company=self.company1, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.staff_wh2, company=self.company2, role='employee', is_active=True)

    def _create(self, user, targets, msg=None, **extra):
        self.auth(user)
        body = {'message_id': (msg or self.direct_message).id, 'company_id': self.company1.id, 'targets': targets,
                'title': 'بررسی', 'due_at': (timezone.now() + timedelta(days=2)).isoformat()}
        body.update(extra)
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post(URL, body, format='json')

    def _act(self, user, chat_task_id, action, **extra):
        self.auth(user)
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post(f'{URL}{chat_task_id}/action/', {'action': action, **extra}, format='json')

    def _branch(self, data, user):
        return next(b for b in data['branches'] if b['target']['id'] == user.pk)

    def test_create_for_other_and_self(self):
        resp = self._create(self.manager_wh1, [self.staff_wh1.pk, self.manager_wh1.pk], priority='urgent')
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.data)
        task = ChatTask.objects.get(pk=resp.data['id'])
        self.assertEqual(task.priority, 'urgent')
        self.assertEqual(task.conversation_id, self.direct_conv.id)
        self.assertEqual(len(resp.data['branches']), 2)
        self.assertEqual(resp.data['status'], 'open')
        mine = self.client.get('/api/workflow/tasks/').data
        items = mine.get('results', mine) if isinstance(mine, dict) else mine
        self.assertTrue(any(c['workflow_key'] == CHAT_TASK_WORKFLOW for c in items))

    def test_self_target_still_refused_for_other_workflows(self):
        from workflow.engine import _clean_targets
        from workflow.errors import WorkflowError
        with self.assertRaises(WorkflowError):
            _clean_targets(self.manager_wh1, [self.manager_wh1.pk])

    def test_target_outside_company_400(self):
        resp = self._create(self.manager_wh1, [self.staff_wh2.pk])
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(ChatTask.objects.exists())

    def test_creator_outside_conversation_404(self):
        resp = self._create(self.staff_wh2, [self.staff_wh2.pk], company_id=self.company2.id)
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)
        self.assertFalse(ChatTask.objects.exists())

    def test_superuser_cannot_create(self):
        self.direct_conv.participants.add(self.admin)
        resp = self._create(self.admin, [self.staff_wh1.pk])
        self.assertIn(resp.status_code, (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND))
        self.assertFalse(ChatTask.objects.exists())

    def test_start_done_and_status(self):
        data = self._create(self.manager_wh1, [self.staff_wh1.pk]).data
        branch = self._branch(data, self.staff_wh1)
        resp = self._act(self.staff_wh1, data['id'], 'start', task_id=branch['task_id'])
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertEqual(resp.data['status'], 'in_progress')
        resp = self._act(self.staff_wh1, data['id'], 'done', task_id=branch['task_id'], reason='تمام')
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertEqual(resp.data['status'], 'done')
        self.assertEqual(self._branch(resp.data, self.staff_wh1)['reply'], 'تمام')

    def test_decline_needs_reason_and_notifies_creator(self):
        from notifications.models import Notification
        data = self._create(self.manager_wh1, [self.staff_wh1.pk]).data
        branch = self._branch(data, self.staff_wh1)
        resp = self._act(self.staff_wh1, data['id'], 'decline', task_id=branch['task_id'])
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        resp = self._act(self.staff_wh1, data['id'], 'decline', task_id=branch['task_id'], reason='وقت ندارم')
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertEqual(resp.data['status'], 'declined')
        self.assertTrue(Notification.objects.filter(recipient=self.manager_wh1,
                                                    notification_type='workflow_task').exists())

    def test_recipient_cannot_cancel_creator_can(self):
        data = self._create(self.manager_wh1, [self.staff_wh1.pk]).data
        self.assertEqual(self._act(self.staff_wh1, data['id'], 'cancel').status_code, status.HTTP_403_FORBIDDEN)
        resp = self._act(self.manager_wh1, data['id'], 'cancel')
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertEqual(resp.data['status'], 'cancelled')
        self.assertFalse(WorkflowTask.objects.filter(instance__workflow_key=CHAT_TASK_WORKFLOW, is_open=True).exists())

    def test_set_due_resets_reminder(self):
        data = self._create(self.manager_wh1, [self.staff_wh1.pk]).data
        wt = WorkflowTask.objects.get(pk=self._branch(data, self.staff_wh1)['task_id'])
        wt.reminder_sent_at = timezone.now()
        wt.save(update_fields=['reminder_sent_at'])
        past = (timezone.now() - timedelta(hours=1)).isoformat()
        self.assertEqual(self._act(self.manager_wh1, data['id'], 'set_due', due_at=past).status_code,
                         status.HTTP_400_BAD_REQUEST)
        new_due = timezone.now() + timedelta(days=5)
        resp = self._act(self.manager_wh1, data['id'], 'set_due', due_at=new_due.isoformat())
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        wt.refresh_from_db()
        self.assertIsNone(wt.reminder_sent_at)
        self.assertAlmostEqual(wt.due_at.timestamp(), new_due.timestamp(), delta=1)
        self.assertEqual(self._act(self.staff_wh1, data['id'], 'set_due', due_at=new_due.isoformat()).status_code,
                         status.HTTP_403_FORBIDDEN)

    def test_reminder_before_due(self):
        data = self._create(self.manager_wh1, [self.staff_wh1.pk],
                            due_at=(timezone.now() + timedelta(hours=3)).isoformat()).data
        got = []

        def _listener(sender, event, **kwargs):
            got.append(event)
        task_event.connect(_listener)
        try:
            with self.captureOnCommitCallbacks(execute=True):
                send_reminders(timezone.now() + timedelta(hours=2, minutes=30), timezone.localdate())
        finally:
            task_event.disconnect(_listener)
        branch_id = self._branch(data, self.staff_wh1)['task_id']
        self.assertTrue(any(e['kind'] == REMINDER and e['task_id'] == branch_id for e in got))

    def test_outsider_and_superuser_404(self):
        data = self._create(self.manager_wh1, [self.staff_wh1.pk]).data
        for user in (self.staff_wh2, self.admin, self.unassigned_user):
            self.auth(user)
            self.assertEqual(self.client.get(f'{URL}{data["id"]}/').status_code, status.HTTP_404_NOT_FOUND)
            self.assertEqual(self.client.get(URL).data, [])
        self.assertEqual(self._act(self.staff_wh2, data['id'], 'cancel').status_code, status.HTTP_404_NOT_FOUND)
        # مدیر کل از راه API عمومی گردش هم کار چت را نمی‌بیند (تصمیم ۹)
        branch = WorkflowTask.objects.get(pk=self._branch(data, self.staff_wh1)['task_id'])
        self.auth(self.admin)
        hist = self.client.get('/api/workflow/history/', {'kind': 'communications_chat_task', 'id': data['id']})
        self.assertEqual(hist.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.client.get(f'/api/workflow/instances/{branch.instance_id}/referrals/').status_code,
                         status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.client.post(f'/api/workflow/tasks/{branch.pk}/read/').status_code,
                         status.HTTP_404_NOT_FOUND)

    def test_creator_cancel_skips_recipient_sub_referral(self):
        from companies.models import SectionAssignment
        from workflow import engine
        SectionAssignment.objects.create(user=self.unassigned_user, company=self.company1, role='employee',
                                         is_active=True)
        data = self._create(self.manager_wh1, [self.staff_wh1.pk]).data
        branch = WorkflowTask.objects.get(pk=self._branch(data, self.staff_wh1)['task_id'])
        with self.captureOnCommitCallbacks(execute=True):
            engine.refer(self.staff_wh1, branch.instance_id, [self.unassigned_user.pk], kind='refer')
        resp = self._act(self.manager_wh1, data['id'], 'cancel')
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        branch.refresh_from_db()
        self.assertFalse(branch.is_open)

    def test_recipient_outside_conversation_sees_snapshot_only(self):
        from companies.models import SectionAssignment
        SectionAssignment.objects.create(user=self.unassigned_user, company=self.company1, role='employee',
                                         is_active=True)
        data = self._create(self.manager_wh1, [self.unassigned_user.pk]).data
        self.auth(self.unassigned_user)
        resp = self.client.get(f'{URL}{data["id"]}/')
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertFalse(resp.data['can_open_message'])
        self.assertEqual(resp.data['message_text'], (self.direct_message.text or '').strip())

    def test_message_delete_keeps_task_and_file(self):
        msg = Message.objects.create(conversation=self.direct_conv, sender=self.manager_wh1, text='with file')
        name = default_storage.save('chat_attachments/test_c6/keep.pdf', ContentFile(b'%PDF-1.4 c6'))
        MessageAttachment.objects.create(message=msg, file=name, file_name='keep.pdf', file_size=11,
                                         content_type='application/pdf')
        data = self._create(self.manager_wh1, [self.staff_wh1.pk], msg=msg).data
        self.assertEqual(len(data['attachments']), 1)
        try:
            self.auth(self.manager_wh1)
            with self.captureOnCommitCallbacks(execute=True):
                resp = self.client.delete(f'/api/communications/messages/{msg.id}/')
            self.assertIn(resp.status_code, (status.HTTP_200_OK, status.HTTP_204_NO_CONTENT), resp.data)
            self.assertFalse(MessageAttachment.all_objects.filter(message=msg).exists())
            self.assertTrue(default_storage.exists(name))
            self.assertTrue(ChatTaskAttachment.objects.filter(file=name).exists())
            self.auth(self.staff_wh1)
            detail = self.client.get(f'{URL}{data["id"]}/')
            self.assertEqual(detail.status_code, status.HTTP_200_OK)
            self.assertEqual(detail.data['message_text'], 'with file')
            dl = self.client.get(detail.data['attachments'][0]['download_url'])
            self.assertEqual(dl.status_code, status.HTTP_200_OK)
            b''.join(dl.streaming_content)
            self.auth(self.staff_wh2)
            self.assertEqual(self.client.get(detail.data['attachments'][0]['download_url']).status_code,
                             status.HTTP_404_NOT_FOUND)
        finally:
            ChatTaskAttachment.objects.filter(file=name).delete()
            try:
                if default_storage.exists(name):
                    default_storage.delete(name)
            except PermissionError:
                pass  # ویندوز: پاسخ فایل هنوز دستهٔ فایل را نگه داشته؛ فقط پوشهٔ آزمون است

    def test_generic_refer_api_cannot_add_root_referral(self):
        data = self._create(self.manager_wh1, [self.staff_wh1.pk]).data
        inst_id = WorkflowTask.objects.get(pk=self._branch(data, self.staff_wh1)['task_id']).instance_id
        self.auth(self.manager_wh1)
        resp = self.client.post(f'/api/workflow/instances/{inst_id}/refer/',
                                {'targets': [self.staff_wh1.pk], 'kind': 'refer'}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_404_NOT_FOUND)
