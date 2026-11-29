"""
تست‌های API کارها: ساخت چندبخشی/JSON، کلید یکتایی، اقدام‌های تخصیص و سطح کار،
شمارش، دسترسی، کاربران مجاز، پیش‌نمایش پیام و سیاست دسترسی (بخش ۴.۹ طرح کارها).
"""
import hashlib
import json
import shutil
import tempfile
import uuid
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APIRequestFactory
from rest_framework.views import APIView
from rest_framework_simplejwt.tokens import AccessToken

from attachments.models import Attachment, StagedUpload
from attachments.staged import create_staged
from communications.models import (
    ChatCompanyPolicy,
    Conversation,
    ConversationType,
    Message,
    MessageAttachment,
    MessageHidden,
)
from companies.models import Company, Project, ProjectSection, SectionAssignment, UserCompanyAccess
from tasks.models import Task, TaskAssignment, TaskEvent, TaskEventFile, TaskEventKind, TaskUserPolicy

User = get_user_model()


class TaskAPITests(TestCase):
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
        self.factory = APIRequestFactory()
        self.co = Company.objects.create(code='B2A-1', name='شرکت اول', is_active=True)
        self.co2 = Company.objects.create(code='B2A-2', name='شرکت دوم', is_active=True)
        self.p1 = Project.objects.create(company=self.co, code='P1', name='پروژه ۱')
        self.p2 = Project.objects.create(company=self.co, code='P2', name='پروژه ۲')
        self.s1 = ProjectSection.objects.create(project=self.p1, code='S1', name='بخش ۱')
        self.s2 = ProjectSection.objects.create(project=self.p2, code='S2', name='بخش ۲')

        self.su = User.objects.create_superuser(username='api_su', email='su@api.test', password='x')
        self.creator = User.objects.create_user(
            username='api_creator', first_name='علی', last_name='رضایی', password='x', is_active=True,
        )
        self.assignee = User.objects.create_user(
            username='api_assignee', first_name='مریم', last_name='کاظمی', password='x', is_active=True,
        )
        self.other_sec = User.objects.create_user(
            username='api_other_sec', first_name='سهراب', last_name='نوری', password='x', is_active=True,
        )
        self.outsider = User.objects.create_user(
            username='api_outsider', first_name='حسین', last_name='اکبری', password='x', is_active=True,
        )
        self.manager = User.objects.create_user(
            username='api_manager', first_name='مدیر', last_name='شرکت', password='x', is_active=True,
        )

        SectionAssignment.objects.create(user=self.creator, section=self.s1, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.assignee, section=self.s1, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.other_sec, section=self.s2, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.manager, company=self.co, role='manager', is_active=True)
        UserCompanyAccess.objects.create(user=self.manager, company=self.co)
        perm = Permission.objects.get(codename='perm_usr_edit')
        self.manager.user_permissions.add(perm)
        self.manager = User.objects.get(pk=self.manager.pk)

        SectionAssignment.objects.create(user=self.outsider, company=self.co2, role='employee', is_active=True)

        self.conv = Conversation.objects.create(
            title='گفتگوی آزمون',
            conv_type=ConversationType.DIRECT,
            created_by=self.creator,
        )
        self.conv.participants.add(self.creator, self.assignee)
        self.msg = Message.objects.create(conversation=self.conv, sender=self.assignee, text='متن پیام اصلی برای کار')
        MessageAttachment.objects.create(
            message=self.msg,
            file='chat_attachments/2026/11/msg.pdf',
            file_name='msg.pdf',
            file_size=450,
            content_type='application/pdf',
            is_deleted=False,
        )

    def _client(self, user=None, *, jwt=False):
        client = APIClient()
        if user is not None:
            if jwt:
                client.credentials(HTTP_AUTHORIZATION=f'Bearer {AccessToken.for_user(user)}')
            else:
                client.force_authenticate(user=user)
        return client

    def _stage_file(self, user, name, payload):
        upload_id = str(uuid.uuid4())
        sha = hashlib.sha256(payload).hexdigest()
        wsgi_req = self.factory.post('/api/uploads/', {}, format='json', HTTP_X_COMPANY_ID=str(self.co.pk))
        wsgi_req.user = user
        req = APIView().initialize_request(wsgi_req)
        req.user = user
        create_staged(req, {
            'upload_id': upload_id,
            'name': name,
            'size': len(payload),
            'sha256': sha,
        })
        res = self._client(user).generic(
            'PATCH',
            f'/api/uploads/{upload_id}/',
            payload,
            content_type='application/octet-stream',
            HTTP_CONTENT_RANGE=f'bytes 0-{len(payload) - 1}/{len(payload)}',
            HTTP_X_COMPANY_ID=str(self.co.pk),
        )
        self.assertEqual(res.status_code, 200, res.content)
        return upload_id

    def test_multipart_create_with_voice_webm_and_pdf_returns_detail_shape(self):
        due = (timezone.now() + timedelta(days=2)).isoformat()
        voice = SimpleUploadedFile('voice_100_11s.webm', b'OggS-voice-bytes', content_type='audio/webm')
        pdf = SimpleUploadedFile('spec.pdf', b'%PDF-1.4\nspec', content_type='application/pdf')

        with self.captureOnCommitCallbacks(execute=True):
            res = self._client(self.creator).post(
                '/api/tasks/',
                {
                    'company_id': str(self.co.pk),
                    'section_id': str(self.s1.pk),
                    'title': 'بررسی فنی',
                    'description': 'لطفاً بررسی شود',
                    'priority': 'urgent',
                    'due_at': due,
                    'assignee_ids': json.dumps([self.assignee.pk]),
                    'needs_approval': 'true',
                    'voice': voice,
                    'file_0': pdf,
                },
                format='multipart',
            )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.content)
        data = res.json()

        expected_detail_keys = {
            'id', 'title', 'priority', 'source', 'company', 'section', 'created_by', 'is_creator',
            'is_closed', 'due_at', 'due_at_shamsi', 'created_at', 'created_at_shamsi', 'closed_at',
            'waiting_me', 'my_assignment', 'assignments_summary', 'conversation_id', 'message_id',
            'description', 'needs_approval', 'message_text', 'sender_name', 'message_sent_at',
            'can_open_message', 'message_files', 'events', 'assignments', 'task_actions',
        }
        self.assertEqual(set(data.keys()), expected_detail_keys)
        self.assertEqual(data['source'], 'menu')
        self.assertTrue(data['needs_approval'])
        self.assertEqual(data['company'], {'id': self.co.pk, 'name': self.co.name})
        self.assertEqual(data['section'], {'id': self.s1.pk, 'name': self.s1.name})
        self.assertEqual(data['created_by'], {'id': self.creator.pk, 'name': 'علی رضایی'})
        self.assertTrue(data['due_at_shamsi'])
        self.assertTrue(data['created_at_shamsi'])
        self.assertEqual(data['task_actions'], ['cancel', 'set_due'])
        self.assertEqual(data['assignments_summary'], {'total': 1, 'open': 1, 'waiting_me': 0})

        self.assertEqual(len(data['events']), 1)
        ev = data['events'][0]
        self.assertEqual(ev['kind'], 'created')
        self.assertEqual(len(ev['files']), 2)
        self.assertEqual(ev['files'][0]['kind'], 'voice')
        self.assertEqual(ev['files'][0]['duration_seconds'], 11)
        self.assertTrue(ev['files'][0]['download_url'].startswith('/api/attachments/'))
        self.assertEqual(ev['files'][1]['kind'], 'file')
        self.assertIsNone(ev['files'][1]['duration_seconds'])

        self.assertEqual(len(data['assignments']), 1)
        asg = data['assignments'][0]
        self.assertEqual(asg['assignee'], {'id': self.assignee.pk, 'name': 'مریم کاظمی'})
        self.assertEqual(asg['actions'], ['comment', 'cancel', 'set_due'])

    def test_create_with_staged_voice_upload_id(self):
        upload_id = self._stage_file(self.creator, 'voice_55_14s.webm', b'webm-staged-audio')
        res = self._client(self.creator).post(
            '/api/tasks/',
            {
                'company_id': self.co.pk,
                'title': 'کار با صدای مرحله‌ای',
                'assignee_ids': [self.assignee.pk],
                'voice_upload_id': upload_id,
            },
            format='json',
            HTTP_X_COMPANY_ID=str(self.co.pk),
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.content)
        data = res.json()
        files = data['events'][0]['files']
        self.assertEqual(len(files), 1)
        self.assertEqual(files[0]['kind'], 'voice')
        self.assertEqual(files[0]['duration_seconds'], 14)
        self.assertEqual(StagedUpload.objects.get(upload_id=upload_id).status, StagedUpload.STATUS_TAKEN)

    def test_wrong_extension_returns_400(self):
        exe = SimpleUploadedFile('bad.exe', b'MZ\x90\x00', content_type='application/octet-stream')
        res = self._client(self.creator).post(
            '/api/tasks/',
            {
                'company_id': str(self.co.pk),
                'title': 'فایل غیرمجاز',
                'assignee_ids': json.dumps([self.assignee.pk]),
                'file_0': exe,
            },
            format='multipart',
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, res.content)
        self.assertIn('error', res.json())
        self.assertIn('code', res.json())
        self.assertFalse(Task.objects.exists())

    def test_idempotency_key_replay_creates_one_task(self):
        key = 'task-create-idem-0001'
        body = {
            'company_id': self.co.pk,
            'title': 'کار یکتا',
            'assignee_ids': [self.assignee.pk],
        }
        client = self._client(self.creator, jwt=True)
        first = client.post(
            '/api/tasks/',
            body,
            format='json',
            HTTP_X_COMPANY_ID=str(self.co.pk),
            HTTP_IDEMPOTENCY_KEY=key,
        )
        self.assertEqual(first.status_code, status.HTTP_201_CREATED, first.content)

        second = client.post(
            '/api/tasks/',
            body,
            format='json',
            HTTP_X_COMPANY_ID=str(self.co.pk),
            HTTP_IDEMPOTENCY_KEY=key,
        )
        self.assertEqual(second.status_code, status.HTTP_201_CREATED, second.content)
        self.assertEqual(second['Idempotent-Replay'], 'true')
        self.assertEqual(second.json()['id'], first.json()['id'])
        self.assertEqual(Task.objects.filter(title='کار یکتا').count(), 1)

    def test_multipart_assignee_ids_json_string_and_needs_approval_false(self):
        res = self._client(self.creator).post(
            '/api/tasks/',
            {
                'company_id': str(self.co.pk),
                'title': 'چند مسئول',
                'assignee_ids': json.dumps([self.assignee.pk, self.other_sec.pk]),
                'needs_approval': 'false',
            },
            format='multipart',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.content)
        data = res.json()
        self.assertFalse(data['needs_approval'])
        self.assertEqual(len(data['assignments']), 2)
        self.assertIsNone(data['my_assignment'])

    def test_stale_revision_on_assignment_action_returns_409_task_changed(self):
        create_res = self._client(self.creator).post(
            '/api/tasks/',
            {'company_id': self.co.pk, 'title': 'کار ویرایش', 'assignee_ids': [self.assignee.pk]},
            format='json',
        )
        self.assertEqual(create_res.status_code, 201)
        task_id = create_res.json()['id']
        asg_id = create_res.json()['assignments'][0]['id']

        ok = self._client(self.assignee).post(
            f'/api/tasks/{task_id}/assignments/{asg_id}/action/',
            {'action': 'start', 'revision': 0},
            format='json',
        )
        self.assertEqual(ok.status_code, 200, ok.content)
        self.assertEqual(ok.json()['assignments'][0]['revision'], 1)

        stale = self._client(self.assignee).post(
            f'/api/tasks/{task_id}/assignments/{asg_id}/action/',
            {'action': 'submit', 'revision': 0, 'text': 'تحویل'},
            format='json',
        )
        self.assertEqual(stale.status_code, status.HTTP_409_CONFLICT, stale.content)
        self.assertEqual(stale.json()['code'], 'task_changed')
        self.assertIn('error', stale.json())

    def test_assignment_action_multipart_voice_submit_and_approve(self):
        create_res = self._client(self.creator).post(
            '/api/tasks/',
            {'company_id': self.co.pk, 'title': 'کار گردش کامل', 'assignee_ids': [self.assignee.pk]},
            format='json',
        )
        task_id = create_res.json()['id']
        asg_id = create_res.json()['assignments'][0]['id']

        voice = SimpleUploadedFile('voice_22_6s.webm', b'webm-submit', content_type='audio/webm')
        sub = self._client(self.assignee).post(
            f'/api/tasks/{task_id}/assignments/{asg_id}/action/',
            {'action': 'submit', 'revision': '0', 'text': 'انجام شد', 'voice': voice},
            format='multipart',
        )
        self.assertEqual(sub.status_code, 200, sub.content)
        asg_data = sub.json()['assignments'][0]
        self.assertEqual(asg_data['state'], 'submitted')
        self.assertEqual(asg_data['events'][-1]['files'][0]['kind'], 'voice')

        app = self._client(self.creator).post(
            f'/api/tasks/{task_id}/assignments/{asg_id}/action/',
            {'action': 'approve', 'revision': 1, 'text': 'تأیید'},
            format='json',
        )
        self.assertEqual(app.status_code, 200, app.content)
        self.assertTrue(app.json()['is_closed'])
        self.assertEqual(app.json()['assignments'][0]['state'], 'approved')
        self.assertEqual(app.json()['task_actions'], [])

    def test_task_level_cancel_and_set_due(self):
        create_res = self._client(self.creator).post(
            '/api/tasks/',
            {
                'company_id': self.co.pk,
                'title': 'لغو سطح کار',
                'assignee_ids': [self.assignee.pk, self.other_sec.pk],
            },
            format='json',
        )
        task_id = create_res.json()['id']

        new_due = (timezone.now() + timedelta(days=5)).isoformat()
        due_res = self._client(self.creator).post(
            f'/api/tasks/{task_id}/action/',
            {'action': 'set_due', 'due_at': new_due},
            format='json',
        )
        self.assertEqual(due_res.status_code, 200, due_res.content)
        self.assertIsNotNone(due_res.json()['due_at'])
        self.assertTrue(due_res.json()['due_at_shamsi'])

        cancel_res = self._client(self.creator).post(
            f'/api/tasks/{task_id}/action/',
            {'action': 'cancel', 'text': 'لغو کلی'},
            format='json',
        )
        self.assertEqual(cancel_res.status_code, 200, cancel_res.content)
        self.assertTrue(cancel_res.json()['is_closed'])
        self.assertEqual(
            [a['state'] for a in cancel_res.json()['assignments']],
            ['cancelled', 'cancelled'],
        )

    def test_counts_endpoint(self):
        self._client(self.creator).post(
            '/api/tasks/',
            {'company_id': self.co.pk, 'title': 'کار شمارش', 'assignee_ids': [self.assignee.pk]},
            format='json',
        )
        res_assignee = self._client(self.assignee).get('/api/tasks/counts/')
        self.assertEqual(res_assignee.status_code, 200)
        self.assertEqual(res_assignee.json(), {'waiting_me': 1, 'open_created': 0, 'open_assigned': 1})

        res_creator = self._client(self.creator).get('/api/tasks/counts/')
        self.assertEqual(res_creator.status_code, 200)
        self.assertEqual(res_creator.json(), {'waiting_me': 0, 'open_created': 1, 'open_assigned': 0})

    def test_access_endpoint_true_and_false(self):
        res_ok = self._client(self.creator).get('/api/tasks/access/')
        self.assertEqual(res_ok.status_code, 200)
        self.assertEqual(res_ok.json(), {'allowed': True})

        TaskUserPolicy.objects.create(user=self.creator, tasks_allowed=False)
        res_blocked = self._client(self.creator).get('/api/tasks/access/')
        self.assertEqual(res_blocked.status_code, 200)
        self.assertEqual(res_blocked.json(), {'allowed': False})

        res_su = self._client(self.su).get('/api/tasks/access/')
        self.assertEqual(res_su.status_code, 200)
        self.assertEqual(res_su.json(), {'allowed': False})

    def test_assignable_users_respects_scope_and_requires_company(self):
        ChatCompanyPolicy.objects.update_or_create(company=self.co, defaults={'contact_scope': 'section'})
        missing = self._client(self.creator).get('/api/tasks/assignable-users/')
        self.assertEqual(missing.status_code, 400)

        res = self._client(self.creator).get(f'/api/tasks/assignable-users/?company={self.co.pk}')
        self.assertEqual(res.status_code, 200, res.content)
        ids = {row['id'] for row in res.json()}
        self.assertEqual(ids, {self.creator.pk, self.assignee.pk, self.manager.pk})
        self.assertNotIn(self.other_sec.pk, ids)
        self.assertNotIn(self.outsider.pk, ids)

        res_q = self._client(self.creator).get(f'/api/tasks/assignable-users/?company={self.co.pk}&q=مریم')
        self.assertEqual(res_q.status_code, 200)
        self.assertEqual([r['id'] for r in res_q.json()], [self.assignee.pk])

    def test_message_preview_readable_and_404_when_unreadable(self):
        ok = self._client(self.creator).get(f'/api/tasks/message-preview/{self.msg.pk}/')
        self.assertEqual(ok.status_code, 200, ok.content)
        self.assertEqual(ok.json()['message_id'], self.msg.pk)
        self.assertEqual(ok.json()['conversation_id'], self.conv.pk)
        self.assertEqual(ok.json()['text'], 'متن پیام اصلی برای کار')
        self.assertEqual(ok.json()['sender_name'], 'مریم کاظمی')
        self.assertEqual(ok.json()['files'], [{'name': 'msg.pdf', 'size': 450}])

        # عضو شرکت دیگر یا کاربر نامرتبط به گفتگو ۴۰۴ می‌گیرد
        outsider_res = self._client(self.outsider).get(f'/api/tasks/message-preview/{self.msg.pk}/')
        self.assertEqual(outsider_res.status_code, 404)

        # پیام پنهان‌شده برای کاربر ۴۰۴ می‌گیرد
        MessageHidden.objects.create(user=self.creator, message=self.msg)
        hidden_res = self._client(self.creator).get(f'/api/tasks/message-preview/{self.msg.pk}/')
        self.assertEqual(hidden_res.status_code, 404)

    def test_policies_endpoint_manager_plain_member_and_self_rules(self):
        url = f'/api/tasks/policies/{self.assignee.pk}/'

        # کاربر عادی نمی‌تواند سیاست دیگری را بخواند یا تغییر دهد
        self.assertEqual(self._client(self.creator).get(url).status_code, 403)
        self.assertEqual(self._client(self.creator).put(url, {'tasks_allowed': False}, format='json').status_code, 403)

        # خواندن سیاست خودش آزاد و نوشتنش ممنوع است
        own_url = f'/api/tasks/policies/{self.assignee.pk}/'
        own_get = self._client(self.assignee).get(own_url)
        self.assertEqual(own_get.status_code, 200)
        self.assertEqual(own_get.json(), {'user_id': self.assignee.pk, 'tasks_allowed': True})
        self.assertEqual(
            self._client(self.assignee).put(own_url, {'tasks_allowed': False}, format='json').status_code,
            403,
        )

        # مدیر همان شرکت می‌تواند سیاست کاربر هم‌شرکت را بخواند و تغییر دهد
        mgr_get = self._client(self.manager).get(url)
        self.assertEqual(mgr_get.status_code, 200)
        mgr_put = self._client(self.manager).put(url, {'tasks_allowed': False}, format='json')
        self.assertEqual(mgr_put.status_code, 200, mgr_put.content)
        self.assertEqual(mgr_put.json(), {'user_id': self.assignee.pk, 'tasks_allowed': False})
        self.assertFalse(TaskUserPolicy.objects.get(user=self.assignee).tasks_allowed)

        # مدیر شرکت اول به کاربر شرکت دوم دسترسی ندارد
        cross_url = f'/api/tasks/policies/{self.outsider.pk}/'
        self.assertEqual(self._client(self.manager).get(cross_url).status_code, 403)
        self.assertEqual(
            self._client(self.manager).put(cross_url, {'tasks_allowed': False}, format='json').status_code,
            403,
        )
