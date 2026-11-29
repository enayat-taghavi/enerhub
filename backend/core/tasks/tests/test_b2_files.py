"""
تست کمک‌کننده‌های فایل و پیام صوتی کارها و گزینه‌های تازهٔ attachments/staged (بخش ۴.۵ طرح کارها).
"""
import hashlib
import shutil
import tempfile
import uuid
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from rest_framework import serializers
from rest_framework.test import APIClient, APIRequestFactory
from rest_framework.views import APIView

import platform_core.registry
from attachments.models import Attachment, StagedUpload
from attachments.services import create_attachment, read_upload
from attachments.staged import create_staged, take_from_request, take_staged_file
from companies.models import Company, SectionAssignment
from tasks.errors import TaskError
from tasks.files import attach_files, collect_files
from tasks.models import Task, TaskEvent, TaskEventFile, TaskEventKind

User = get_user_model()


class TaskFilesTests(TestCase):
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
        self.co = Company.objects.create(code='TF-A', name='شرکت فایل', is_active=True)
        self.user = User.objects.create_user(username='tf_user', password='x', is_active=True)
        SectionAssignment.objects.create(user=self.user, company=self.co, role='employee', is_active=True)
        self.task = Task.objects.create(company=self.co, created_by=self.user, title='کار با فایل')
        self.event = TaskEvent.objects.create(task=self.task, actor=self.user, kind=TaskEventKind.CREATED)

    def _drf_request(self, data=None, *, multipart=True):
        fmt = 'multipart' if multipart else 'json'
        wsgi_req = self.factory.post('/api/tasks/', data or {}, format=fmt, HTTP_X_COMPANY_ID=str(self.co.pk))
        wsgi_req.user = self.user
        req = APIView().initialize_request(wsgi_req)
        req.user = self.user
        return req

    def _stage_file(self, name, payload):
        upload_id = str(uuid.uuid4())
        sha = hashlib.sha256(payload).hexdigest()
        req = self._drf_request(multipart=False)
        obj, created = create_staged(req, {
            'upload_id': upload_id,
            'name': name,
            'size': len(payload),
            'sha256': sha,
        })
        self.assertTrue(created)
        client = APIClient()
        client.force_authenticate(self.user)
        res = client.generic(
            'PATCH',
            f'/api/uploads/{upload_id}/',
            payload,
            content_type='application/octet-stream',
            HTTP_CONTENT_RANGE=f'bytes 0-{len(payload) - 1}/{len(payload)}',
            HTTP_X_COMPANY_ID=str(self.co.pk),
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(StagedUpload.objects.get(pk=obj.pk).status, StagedUpload.STATUS_COMPLETE)
        return upload_id

    def test_voice_webm_accepted_with_duration_from_name(self):
        voice = SimpleUploadedFile('voice_1700000_12s.webm', b'OggS-webm-bytes', content_type='audio/webm')
        items = collect_files(self._drf_request({'voice': voice}))
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]['kind'], 'voice')
        self.assertEqual(items[0]['duration_seconds'], 12)

    def test_voice_mp3_refused_400(self):
        bad_voice = SimpleUploadedFile('voice_1_12s.mp3', b'ID3-mp3-bytes', content_type='audio/mpeg')
        with self.assertRaises(TaskError) as ctx:
            collect_files(self._drf_request({'voice': bad_voice}))
        self.assertEqual(ctx.exception.status, 400)

    def test_pdf_file_accepted_and_exe_refused_400(self):
        pdf = SimpleUploadedFile('report.pdf', b'%PDF-1.4\n%test', content_type='application/pdf')
        items = collect_files(self._drf_request({'file_0': pdf}))
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]['kind'], 'file')
        self.assertIsNone(items[0]['duration_seconds'])

        exe = SimpleUploadedFile('malware.exe', b'MZ\x90\x00', content_type='application/octet-stream')
        with self.assertRaises(TaskError) as ctx:
            collect_files(self._drf_request({'file_0': exe}))
        self.assertEqual(ctx.exception.status, 400)

    def test_max_size_bytes_enforced_by_attachments_functions(self):
        f = SimpleUploadedFile('doc.pdf', b'%PDF-1.4-too-big', content_type='application/pdf')
        with self.assertRaises(serializers.ValidationError):
            read_upload(f, max_size_bytes=5)
        with self.assertRaises(serializers.ValidationError):
            create_attachment(self.user, 'tasks_task', str(self.task.pk), f, max_size_bytes=5)
        with self.assertRaises(serializers.ValidationError):
            take_from_request(self._drf_request({'file': f}), 'file', max_size_bytes=5)

        upload_id = self._stage_file('staged.pdf', b'%PDF-1.4-staged-big')
        with self.assertRaises(serializers.ValidationError):
            take_staged_file(self._drf_request(multipart=False), upload_id, max_size_bytes=5)

    def test_voice_upload_id_after_create_staged_is_taken(self):
        payload = b'webm-voice-payload-1234'
        upload_id = self._stage_file('voice_99_15s.webm', payload)
        req = self._drf_request({'voice_upload_id': upload_id}, multipart=False)
        items = collect_files(req)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]['kind'], 'voice')
        self.assertEqual(items[0]['duration_seconds'], 15)
        self.assertEqual(StagedUpload.objects.get(upload_id=upload_id).status, StagedUpload.STATUS_TAKEN)

    def test_generic_attachments_endpoint_still_refuses_webm(self):
        client = APIClient()
        client.force_authenticate(self.user)
        hooks = patch.dict(
            platform_core.registry._CONTRIBUTIONS,
            {'can_view:zz_doc': [lambda u, eid: True], 'can_attach:zz_doc': [lambda u, eid: True]},
        )
        with hooks:
            direct = client.post(
                '/api/attachments/',
                {
                    'kind': 'zz_doc',
                    'id': '7',
                    'file': SimpleUploadedFile('voice_1_5s.webm', b'webm', content_type='audio/webm'),
                },
                format='multipart',
            )
            self.assertEqual(direct.status_code, 400)

            upload_id = self._stage_file('voice_2_5s.webm', b'webm-staged')
            staged_res = client.post(
                '/api/attachments/',
                {'kind': 'zz_doc', 'id': '7', 'file_upload_id': upload_id},
                format='json',
                HTTP_X_COMPANY_ID=str(self.co.pk),
            )
            self.assertEqual(staged_res.status_code, 400)
            self.assertEqual(StagedUpload.objects.get(upload_id=upload_id).status, StagedUpload.STATUS_COMPLETE)

    def test_attach_files_creates_attachment_and_event_files_in_order(self):
        voice = SimpleUploadedFile('voice_10_12s.webm', b'webm-audio', content_type='audio/webm')
        pdf = SimpleUploadedFile('plan.pdf', b'%PDF-1.4\nbody', content_type='application/pdf')
        items = collect_files(self._drf_request({'voice': voice, 'file_0': pdf}))
        event_files = attach_files(self.user, self.task, self.event, items)

        self.assertEqual(len(event_files), 2)
        self.assertEqual(TaskEventFile.objects.filter(event=self.event).count(), 2)
        self.assertEqual(Attachment.objects.filter(entity_kind='tasks_task', entity_id=str(self.task.pk)).count(), 2)

        first, second = event_files
        self.assertEqual((first.kind, first.duration_seconds, first.order), ('voice', 12, 0))
        self.assertEqual((first.attachment.entity_kind, first.attachment.label), ('tasks_task', 'voice'))
        self.assertEqual((second.kind, second.duration_seconds, second.order), ('file', None, 1))
        self.assertEqual((second.attachment.entity_kind, second.attachment.label), ('tasks_task', 'file'))
