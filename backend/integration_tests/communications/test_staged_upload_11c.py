"""
گام ۱۱-ج طرح آفلاین‌محور: پیوست چت از انبار موقت بارگذاری ادامه‌پذیر (`file_upload_id`).
مالکیت، شرکت درخواست، اعتبارسنجی محتوای چت، برگشت تراکنش و پاسخ تکراری با Idempotency-Key.
"""
import hashlib
import shutil
import tempfile
import uuid

from django.test import override_settings
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from attachments.models import StagedUpload
from communications.models import MessageAttachment
from .base import BaseCommsTestCase

UPLOADS = '/api/uploads/'
ATTACH = '/api/communications/messages/upload/'
PDF = b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<<\n/Type /Catalog\n>>\nendobj\ntrailer\n<<\n/Root 1 0 R\n>>\n%%EOF'


class ChatStagedUpload11cTests(BaseCommsTestCase):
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

    def jwt_client(self, user):
        # میان‌افزار کلید یکتایی کاربر را از JWT می‌شناسد (force_authenticate به آن نمی‌رسد)
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f'Bearer {AccessToken.for_user(user)}')
        return c

    def stage(self, api, content=PDF, name='report.pdf'):
        upload_id = str(uuid.uuid4())
        res = api.post(UPLOADS, {'upload_id': upload_id, 'name': name, 'size': len(content),
                                 'sha256': hashlib.sha256(content).hexdigest()}, format='json')
        self.assertIn(res.status_code, (200, 201), res.content)
        res = api.generic('PATCH', f'{UPLOADS}{upload_id}/', content, content_type='application/octet-stream',
                          HTTP_CONTENT_RANGE=f'bytes 0-{len(content) - 1}/{len(content)}')
        self.assertEqual(res.status_code, 200, res.content)
        return upload_id

    def staged_status(self, upload_id):
        return StagedUpload.objects.get(upload_id=upload_id).status

    def test_staged_file_attaches_once_and_is_taken(self):
        api = self.jwt_client(self.manager_wh1)
        upload_id = self.stage(api)
        res = api.post(ATTACH, {'file_upload_id': upload_id, 'message_id': str(self.direct_message.id)})
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.content)
        att = MessageAttachment.objects.get(pk=res.data['id'])
        self.assertEqual(att.message_id, self.direct_message.id)
        self.assertEqual(att.file_name, 'report.pdf')
        self.assertEqual(att.file_size, len(PDF))
        self.assertEqual(self.staged_status(upload_id), StagedUpload.STATUS_TAKEN)
        # بی کلید یکتایی، برداشتن دوباره رد می‌شود و پیوست دوم ساخته نمی‌شود
        again = api.post(ATTACH, {'file_upload_id': upload_id, 'message_id': str(self.direct_message.id)})
        self.assertEqual(again.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(MessageAttachment.objects.filter(message=self.direct_message).count(), 1)

    def test_same_idempotency_key_replays_without_second_attachment(self):
        api = self.jwt_client(self.manager_wh1)
        upload_id = self.stage(api)
        body = {'file_upload_id': upload_id, 'message_id': str(self.direct_message.id)}
        key = f'chat-att-{uuid.uuid4()}'
        first = api.post(ATTACH, body, format='json', HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(first.status_code, status.HTTP_201_CREATED, first.content)
        second = api.post(ATTACH, body, format='json', HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(second.status_code, status.HTTP_201_CREATED, second.content)
        self.assertEqual(second.json()['id'], first.json()['id'])
        self.assertEqual(MessageAttachment.objects.filter(message=self.direct_message).count(), 1)

    def test_file_and_upload_id_together_rejected(self):
        api = self.jwt_client(self.manager_wh1)
        upload_id = self.stage(api)
        from django.core.files.uploadedfile import SimpleUploadedFile
        res = api.post(ATTACH, {'file_upload_id': upload_id, 'message_id': str(self.direct_message.id),
                                'file': SimpleUploadedFile('a.pdf', PDF, content_type='application/pdf')},
                       format='multipart')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.staged_status(upload_id), StagedUpload.STATUS_COMPLETE)

    def test_other_users_upload_cannot_be_taken(self):
        upload_id = self.stage(self.jwt_client(self.staff_wh1))
        api = self.jwt_client(self.manager_wh1)
        res = api.post(ATTACH, {'file_upload_id': upload_id, 'message_id': str(self.direct_message.id)})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(MessageAttachment.objects.filter(message=self.direct_message).exists())
        self.assertEqual(self.staged_status(upload_id), StagedUpload.STATUS_COMPLETE)

    def test_non_sender_cannot_attach_and_upload_stays_free(self):
        api = self.jwt_client(self.staff_wh1)
        upload_id = self.stage(api)
        res = api.post(ATTACH, {'file_upload_id': upload_id, 'message_id': str(self.direct_message.id)})
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.staged_status(upload_id), StagedUpload.STATUS_COMPLETE)

    def test_content_mismatch_rolls_back_take(self):
        api = self.jwt_client(self.manager_wh1)
        upload_id = self.stage(api, content=b'<html><body>not a pdf</body></html>', name='fake.pdf')
        res = api.post(ATTACH, {'file_upload_id': upload_id, 'message_id': str(self.direct_message.id)})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(MessageAttachment.objects.filter(message=self.direct_message).exists())
        self.assertEqual(self.staged_status(upload_id), StagedUpload.STATUS_COMPLETE)
