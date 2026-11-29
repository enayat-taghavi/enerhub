"""
تست‌های دیدنی بودن کارها، تفکیک نخ‌های تخصیص، جانشین، مدیر کل، خروج از شرکت و دانلود پیوست (بخش ۴.۳ تا ۴.۵ و ۹.۳).
"""
import json
import shutil
import tempfile
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.core.files.base import ContentFile
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from attachments.models import Attachment
from communications.models import Conversation, ConversationType, Message, MessageAttachment
from companies.models import Company, SectionAssignment
from tasks.models import TaskMessageFile
from workflow.models import WorkflowSubstitute

User = get_user_model()


class TaskVisibilityTests(TestCase):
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
        self.co = Company.objects.create(code='B2V-1', name='شرکت اول', is_active=True)
        self.co2 = Company.objects.create(code='B2V-2', name='شرکت دوم', is_active=True)

        self.su = User.objects.create_superuser(username='vis_su', email='su@vis.test', password='x')
        self.creator = User.objects.create_user(username='vis_creator', first_name='علی', last_name='رضایی', password='x')
        self.a1 = User.objects.create_user(username='vis_a1', first_name='مریم', last_name='کاظمی', password='x')
        self.a2 = User.objects.create_user(username='vis_a2', first_name='سعید', last_name='تهرانی', password='x')
        self.sub = User.objects.create_user(username='vis_sub', first_name='نازنین', last_name='شریفی', password='x')
        self.peer = User.objects.create_user(username='vis_peer', first_name='امیر', last_name='موسوی', password='x')
        self.outsider = User.objects.create_user(username='vis_outsider', first_name='پویا', last_name='اکبری', password='x')

        for u in (self.creator, self.a1, self.a2, self.sub, self.peer):
            SectionAssignment.objects.create(user=u, company=self.co, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.outsider, company=self.co2, role='employee', is_active=True)

        self.conv = Conversation.objects.create(title='گروه', conv_type=ConversationType.DIRECT, created_by=self.creator)
        self.conv.participants.add(self.creator, self.a1)
        self.msg = Message.objects.create(conversation=self.conv, sender=self.creator, text='پیام با فایل')
        self.msg_att = MessageAttachment.objects.create(
            message=self.msg,
            file=ContentFile(b'%PDF-1.4\nlegacy', name='legacy.pdf'),
            file_name='legacy.pdf',
            file_size=15,
            content_type='application/pdf',
        )

        pdf = SimpleUploadedFile('report.pdf', b'%PDF-1.4\nreport', content_type='application/pdf')
        res = self._client(self.creator).post(
            '/api/tasks/',
            {
                'company_id': str(self.co.pk),
                'title': 'کار محرمانه',
                'description': 'فایل پیوست',
                'assignee_ids': json.dumps([self.a1.pk, self.a2.pk]),
                'message_id': str(self.msg.pk),
                'file_0': pdf,
            },
            format='multipart',
        )
        self.assertEqual(res.status_code, 201, res.content)
        self.task_data = res.json()
        self.task_id = self.task_data['id']
        self.att_id = self.task_data['events'][0]['files'][0]['id']
        self.msg_file_id = self.task_data['message_files'][0]['id']

    def _client(self, user=None):
        client = APIClient()
        if user is not None:
            client.force_authenticate(user=user)
        return client

    def test_creator_sees_all_threads_and_task_actions(self):
        res = self._client(self.creator).get(f'/api/tasks/{self.task_id}/')
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual({a['assignee']['id'] for a in data['assignments']}, {self.a1.pk, self.a2.pk})
        self.assertEqual(data['task_actions'], ['cancel', 'set_due'])
        self.assertEqual(data['assignments_summary'], {'total': 2, 'open': 2, 'waiting_me': 0})

    def test_assignee_sees_only_own_thread_not_other_assignee(self):
        res = self._client(self.a1).get(f'/api/tasks/{self.task_id}/')
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(len(data['assignments']), 1)
        self.assertEqual(data['assignments'][0]['assignee']['id'], self.a1.pk)
        self.assertTrue(data['assignments'][0]['waiting_me'])
        self.assertEqual(data['task_actions'], [])
        self.assertEqual(data['assignments_summary'], {'total': 1, 'open': 1, 'waiting_me': 1})

    def test_substitute_sees_only_held_assignment(self):
        today = timezone.localdate()
        WorkflowSubstitute.objects.create(
            principal=self.a1,
            substitute=self.sub,
            company=self.co,
            start_date=today,
            end_date=today + timedelta(days=2),
        )
        res = self._client(self.sub).get(f'/api/tasks/{self.task_id}/')
        self.assertEqual(res.status_code, 200, res.content)
        data = res.json()
        self.assertEqual(len(data['assignments']), 1)
        self.assertEqual(data['assignments'][0]['assignee']['id'], self.a1.pk)
        self.assertTrue(data['assignments'][0]['waiting_me'])
        self.assertIn('submit', data['assignments'][0]['actions'])

    def test_same_company_peer_and_other_company_member_get_404(self):
        for viewer in (self.peer, self.outsider):
            self.assertEqual(self._client(viewer).get(f'/api/tasks/{self.task_id}/').status_code, 404)
            self.assertEqual(
                self._client(viewer).post(
                    f'/api/tasks/{self.task_id}/action/',
                    {'action': 'cancel'},
                    format='json',
                ).status_code,
                404,
            )

    def test_superuser_gets_404_on_reads_and_403_on_writes(self):
        SectionAssignment.objects.create(user=self.su, company=self.co, role='employee', is_active=True)
        self.assertEqual(self._client(self.su).get(f'/api/tasks/{self.task_id}/').status_code, 404)
        self.assertEqual(self._client(self.su).get(f'/api/tasks/message-preview/{self.msg.pk}/').status_code, 404)

        create_res = self._client(self.su).post(
            '/api/tasks/',
            {'company_id': self.co.pk, 'title': 'ساخت مدیر کل', 'assignee_ids': [self.a1.pk]},
            format='json',
        )
        self.assertEqual(create_res.status_code, 403)
        self.assertEqual(create_res.json()['code'], 'superuser_view_only')

        act_res = self._client(self.su).post(
            f'/api/tasks/{self.task_id}/action/',
            {'action': 'cancel'},
            format='json',
        )
        self.assertEqual(act_res.status_code, 403)
        self.assertEqual(act_res.json()['code'], 'superuser_view_only')

    def test_user_who_left_company_gets_404_and_cannot_download(self):
        SectionAssignment.objects.filter(user=self.a1, company=self.co).update(is_active=False)
        self.assertEqual(self._client(self.a1).get(f'/api/tasks/{self.task_id}/').status_code, 404)
        self.assertEqual(self._client(self.a1).get(f'/api/attachments/{self.att_id}/download/').status_code, 403)
        self.assertEqual(
            self._client(self.a1).get(f'/api/tasks/{self.task_id}/message-files/{self.msg_file_id}/download/').status_code,
            404,
        )

    def test_attachment_and_message_file_download_allowed_for_assignee_and_refused_for_outsider(self):
        ok_att = self._client(self.a1).get(f'/api/attachments/{self.att_id}/download/')
        self.assertEqual(ok_att.status_code, 200)
        self.assertEqual(b''.join(ok_att.streaming_content), b'%PDF-1.4\nreport')

        ok_msg = self._client(self.a1).get(f'/api/tasks/{self.task_id}/message-files/{self.msg_file_id}/download/')
        self.assertEqual(ok_msg.status_code, 200)
        self.assertEqual(b''.join(ok_msg.streaming_content), b'%PDF-1.4\nlegacy')

        for outsider in (self.peer, self.outsider):
            self.assertEqual(self._client(outsider).get(f'/api/attachments/{self.att_id}/download/').status_code, 403)
            self.assertEqual(
                self._client(outsider).get(f'/api/tasks/{self.task_id}/message-files/{self.msg_file_id}/download/').status_code,
                404,
            )

    def test_generic_post_attachments_with_kind_tasks_task_is_refused(self):
        pdf = SimpleUploadedFile('sneaky.pdf', b'%PDF-1.4\nsneaky', content_type='application/pdf')
        for user in (self.creator, self.a1):
            res = self._client(user).post(
                '/api/attachments/',
                {'kind': 'tasks_task', 'id': str(self.task_id), 'file': pdf},
                format='multipart',
            )
            self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN, res.content)
        self.assertEqual(Attachment.objects.filter(entity_kind='tasks_task', entity_id=str(self.task_id)).count(), 1)

    def test_thread_file_of_one_assignee_hidden_from_other_assignee(self):
        from tasks.models import TaskAssignment, TaskEventFile
        asg = TaskAssignment.objects.get(task_id=self.task_id, assignee=self.a1)
        pdf = SimpleUploadedFile('mine.pdf', b'%PDF-1.4\nmine', content_type='application/pdf')
        res = self._client(self.a1).post(
            f'/api/tasks/{self.task_id}/assignments/{asg.pk}/action/',
            {'action': 'comment', 'text': 'فایل من', 'file_0': pdf},
            format='multipart',
        )
        self.assertEqual(res.status_code, 200, res.content)
        att_id = TaskEventFile.objects.get(event__assignment=asg).attachment_id

        for viewer in (self.a1, self.creator):
            self.assertEqual(self._client(viewer).get(f'/api/attachments/{att_id}/download/').status_code, 200)
        self.assertEqual(self._client(self.a2).get(f'/api/attachments/{att_id}/download/').status_code, 403)

        listed = self._client(self.a2).get('/api/attachments/', {'kind': 'tasks_task', 'id': str(self.task_id)})
        self.assertEqual(listed.status_code, 200, listed.content)
        ids = {row['id'] for row in listed.json()}
        self.assertIn(self.att_id, ids)
        self.assertNotIn(att_id, ids)

    def test_source_message_only_for_creator_and_chat_members(self):
        # a1 is in the conversation, a2 is not: a2 sees the task but not the chat message or its files
        member = self._client(self.a1).get(f'/api/tasks/{self.task_id}/').json()
        self.assertEqual(member['message_text'], 'پیام با فایل')
        self.assertEqual(len(member['message_files']), 1)

        other = self._client(self.a2).get(f'/api/tasks/{self.task_id}/')
        self.assertEqual(other.status_code, 200)
        data = other.json()
        self.assertEqual(data['message_text'], '')
        self.assertEqual(data['sender_name'], '')
        self.assertEqual(data['message_files'], [])
        self.assertFalse(data['can_open_message'])
        self.assertEqual(
            self._client(self.a2).get(f'/api/tasks/{self.task_id}/message-files/{self.msg_file_id}/download/').status_code,
            404,
        )

        creator = self._client(self.creator).get(f'/api/tasks/{self.task_id}/').json()
        self.assertEqual(creator['message_text'], 'پیام با فایل')

        from workflow.models import WorkflowInstance
        inst = WorkflowInstance.objects.get(entity_kind='tasks_task', entity_id=self.task_id)
        self.assertNotIn('message_text', inst.summary or {})
        self.assertNotIn('sender_name', inst.summary or {})

    def test_reminder_hides_task_title_after_access_is_lost(self):
        from tasks.models import Reminder
        from tasks.views_reminders import reminder_payload
        reminder = Reminder.objects.create(
            user=self.a1, task_id=self.task_id, remind_at=timezone.now() + timedelta(hours=1),
        )
        self.assertEqual(reminder_payload(reminder)['task_title'], 'کار محرمانه')
        SectionAssignment.objects.filter(user=self.a1, company=self.co).update(is_active=False)
        reminder.refresh_from_db()
        self.assertEqual(reminder_payload(reminder)['task_title'], '')
