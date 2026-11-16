"""
بارگذاری ادامه‌پذیر، سرور (طرح حسابداری آفلاین‌محور، گام ۵-الف): ساخت، تکه‌ها، ادامه پس از قطعی، چکیده،
قلمرو مالک و شرکت، برداشتن در تراکنش کار اصلی، پیوست عمومی با file_upload_id و پاک‌سازی ۳۰ روزه.
اجرا: PYTHONUTF8=1 ./venv/Scripts/python.exe manage.py test attachments.tests.test_staged_uploads_5a --keepdb
"""
import hashlib
import os
import shutil
import tempfile
import uuid
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import transaction
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework import serializers
from rest_framework.test import APIClient

import platform_core.registry
from attachments.models import Attachment, StagedUpload
from attachments.staged import CHUNK_MAX_BYTES, purge_staged_uploads, take_staged_file

UPLOADS = '/api/uploads/'


class StagedUpload5aTests(TestCase):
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
        User = get_user_model()
        self.owner = User.objects.create_user(username='su5a_owner', password='p')
        self.other = User.objects.create_user(username='su5a_other', password='p')
        self.api = self.client_for(self.owner)
        self.content = os.urandom(CHUNK_MAX_BYTES // 2 * 3 + 123)  # سه تکهٔ ۵۱۲ کیلوبایتی و کمی بیشتر
        self.sha = hashlib.sha256(self.content).hexdigest()

    def client_for(self, user):
        c = APIClient()
        c.force_authenticate(user)
        return c

    def create(self, api=None, upload_id=None, name='receipt.pdf', size=None, sha=None, **headers):
        upload_id = upload_id or str(uuid.uuid4())
        res = (api or self.api).post(UPLOADS, {
            'upload_id': upload_id, 'name': name, 'size': len(self.content) if size is None else size,
            'sha256': sha or self.sha,
        }, format='json', **headers)
        return upload_id, res

    def chunk(self, upload_id, start, end, api=None, data=None, **headers):
        body = self.content[start:end + 1] if data is None else data
        return (api or self.api).generic(
            'PATCH', f'{UPLOADS}{upload_id}/', body, content_type='application/octet-stream',
            HTTP_CONTENT_RANGE=f'bytes {start}-{end}/{len(self.content)}', **headers)

    def upload_all(self, upload_id, api=None, **headers):
        step = 512 * 1024
        res = None
        for start in range(0, len(self.content), step):
            end = min(start + step, len(self.content)) - 1
            res = self.chunk(upload_id, start, end, api=api, **headers)
            self.assertEqual(res.status_code, 200, res.content)
        return res

    # ---- ساخت ----
    def test_create_then_same_id_returns_same_row(self):
        upload_id, res = self.create()
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.json()['received_bytes'], 0)
        _, again = self.create(upload_id=upload_id)
        self.assertEqual(again.status_code, 200, again.content)
        self.assertEqual(StagedUpload.objects.filter(owner=self.owner).count(), 1)

    def test_create_same_id_other_meta_conflicts(self):
        upload_id, _ = self.create()
        _, res = self.create(upload_id=upload_id, size=10)
        self.assertEqual(res.status_code, 409, res.content)
        self.assertEqual(res.json()['code'], 'upload_id_conflict')

    def test_create_rejects_bad_meta_extension_and_size(self):
        self.assertEqual(self.create(upload_id='not-a-uuid')[1].status_code, 400)
        self.assertEqual(self.create(sha='abc')[1].status_code, 400)
        self.assertEqual(self.create(name='evil.exe')[1].json()['code'], 'upload_file_rejected')
        self.assertEqual(self.create(size=26 * 1024 * 1024)[1].json()['code'], 'upload_file_rejected')
        self.assertFalse(StagedUpload.objects.exists())

    def test_same_upload_id_for_two_users_is_two_rows(self):
        upload_id, _ = self.create()
        _, res = self.create(api=self.client_for(self.other), upload_id=upload_id)
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(StagedUpload.objects.filter(upload_id=upload_id).count(), 2)

    # ---- تکه‌ها و ادامه ----
    def test_chunks_complete_and_verify_sha(self):
        upload_id, _ = self.create()
        res = self.upload_all(upload_id)
        self.assertEqual(res.json()['status'], 'complete')
        self.assertEqual(res.json()['received_bytes'], len(self.content))
        obj = StagedUpload.objects.get(upload_id=upload_id)
        with open(os.path.join(self._tmp_media, obj.file.name), 'rb') as fh:
            self.assertEqual(fh.read(), self.content)

    def test_resume_after_cut_and_out_of_order_416(self):
        upload_id, _ = self.create()
        self.assertEqual(self.chunk(upload_id, 0, 524287).status_code, 200)
        # قطعی: کلاینت می‌پرسد تا کجا رسیده
        got = self.api.get(f'{UPLOADS}{upload_id}/')
        self.assertEqual(got.json()['received_bytes'], 524288)
        # تکهٔ جلوتر از دریافتی ⇒ ۴۱۶ با offset
        skip = self.chunk(upload_id, 1048576, 1572863)
        self.assertEqual(skip.status_code, 416, skip.content)
        self.assertEqual(skip.json()['received_bytes'], 524288)
        # تکهٔ تکراری (پاسخ گم‌شده) بی‌اثر است
        dup = self.chunk(upload_id, 0, 524287)
        self.assertEqual(dup.status_code, 200)
        self.assertEqual(dup.json()['received_bytes'], 524288)
        for start in (524288, 1048576, 1572864):
            end = min(start + 524288, len(self.content)) - 1
            self.assertEqual(self.chunk(upload_id, start, end).status_code, 200)
        self.assertEqual(StagedUpload.objects.get(upload_id=upload_id).status, 'complete')

    def test_bad_range_and_oversized_chunk(self):
        upload_id, _ = self.create()
        bad = self.api.generic('PATCH', f'{UPLOADS}{upload_id}/', b'x', content_type='application/octet-stream',
                               HTTP_CONTENT_RANGE='bytes=0-0')
        self.assertEqual(bad.status_code, 400)
        short = self.chunk(upload_id, 0, 9, data=b'12345')
        self.assertEqual(short.json()['code'], 'chunk_invalid')
        self.assertEqual(StagedUpload.objects.get(upload_id=upload_id).received_bytes, 0)

    def test_sha_mismatch_restarts_from_zero(self):
        upload_id, _ = self.create(sha='0' * 64)
        step = 512 * 1024
        last = None
        for start in range(0, len(self.content), step):
            last = self.chunk(upload_id, start, min(start + step, len(self.content)) - 1)
        self.assertEqual(last.status_code, 409, last.content)
        self.assertEqual(last.json()['code'], 'sha256_mismatch')
        obj = StagedUpload.objects.get(upload_id=upload_id)
        self.assertEqual((obj.received_bytes, obj.status), (0, 'receiving'))
        self.assertEqual(os.path.getsize(os.path.join(self._tmp_media, obj.file.name)), 0)

    # ---- قلمرو ----
    def test_other_user_gets_404_everywhere(self):
        upload_id, _ = self.create()
        other = self.client_for(self.other)
        self.assertEqual(other.get(f'{UPLOADS}{upload_id}/').status_code, 404)
        self.assertEqual(self.chunk(upload_id, 0, 524287, api=other).status_code, 404)
        self.assertEqual(StagedUpload.objects.get(upload_id=upload_id).received_bytes, 0)

    def test_other_company_header_gets_404_and_cannot_take(self):
        upload_id, _ = self.create(HTTP_X_COMPANY_ID='901')
        self.upload_all(upload_id, HTTP_X_COMPANY_ID='901')
        self.assertEqual(self.api.get(f'{UPLOADS}{upload_id}/', HTTP_X_COMPANY_ID='902').status_code, 404)
        self.assertEqual(self.api.get(f'{UPLOADS}{upload_id}/').status_code, 404)
        req = type('R', (), {'user': self.owner, 'META': {'HTTP_X_COMPANY_ID': '902'}})()
        with transaction.atomic(), self.assertRaises(serializers.ValidationError):
            take_staged_file(req, upload_id)

    # ---- برداشتن ----
    def _req(self, user=None):
        return type('R', (), {'user': user or self.owner, 'META': {}})()

    def test_take_needs_transaction_complete_and_once(self):
        upload_id, _ = self.create()
        # TestCase خودش تراکنش دارد؛ بیرون از تراکنش با جایگزین اتصال سنجیده می‌شود
        outside = type('C', (), {'in_atomic_block': False})()
        with patch('attachments.staged.transaction.get_connection', return_value=outside), \
                self.assertRaises(RuntimeError):
            take_staged_file(self._req(), upload_id)
        with transaction.atomic(), self.assertRaises(serializers.ValidationError) as ctx:
            take_staged_file(self._req(), upload_id)
        self.assertEqual(ctx.exception.detail['code'], 'upload_incomplete')
        self.upload_all(upload_id)
        with transaction.atomic():
            f = take_staged_file(self._req(), upload_id)
        self.assertEqual((f.name, f.size), ('receipt.pdf', len(self.content)))
        self.assertEqual(StagedUpload.objects.get(upload_id=upload_id).status, 'taken')
        with transaction.atomic(), self.assertRaises(serializers.ValidationError) as ctx:
            take_staged_file(self._req(), upload_id)
        self.assertEqual(ctx.exception.detail['code'], 'upload_taken')

    def test_take_rolled_back_with_business_failure(self):
        upload_id, _ = self.create()
        self.upload_all(upload_id)
        with self.assertRaises(ValueError):
            with transaction.atomic():
                take_staged_file(self._req(), upload_id)
                raise ValueError('business save failed')
        self.assertEqual(StagedUpload.objects.get(upload_id=upload_id).status, 'complete')

    def test_other_user_cannot_take(self):
        upload_id, _ = self.create()
        self.upload_all(upload_id)
        with transaction.atomic(), self.assertRaises(serializers.ValidationError) as ctx:
            take_staged_file(self._req(self.other), upload_id)
        self.assertEqual(ctx.exception.detail['code'], 'upload_not_found')

    # ---- پیوست عمومی ----
    def _hooks(self):
        return patch.dict(platform_core.registry._CONTRIBUTIONS, {
            'can_view:zz_doc': [lambda user, eid: True], 'can_attach:zz_doc': [lambda user, eid: True]})

    def test_generic_attachment_with_file_upload_id(self):
        upload_id, _ = self.create()
        self.upload_all(upload_id)
        with self._hooks():
            res = self.api.post('/api/attachments/', {'kind': 'zz_doc', 'id': '7', 'file_upload_id': upload_id},
                                format='json')
        self.assertEqual(res.status_code, 201, res.content)
        att = Attachment.objects.get(pk=res.json()['id'])
        self.assertEqual((att.original_name, att.size, att.sha256), ('receipt.pdf', len(self.content), self.sha))
        self.assertEqual(StagedUpload.objects.get(upload_id=upload_id).status, 'taken')

    def test_generic_attachment_denied_keeps_upload_free(self):
        upload_id, _ = self.create()
        self.upload_all(upload_id)
        with patch.dict(platform_core.registry._CONTRIBUTIONS, {'can_attach:zz_doc': [lambda user, eid: False]}):
            res = self.api.post('/api/attachments/', {'kind': 'zz_doc', 'id': '7', 'file_upload_id': upload_id},
                                format='json')
        self.assertEqual(res.status_code, 403)
        self.assertEqual(StagedUpload.objects.get(upload_id=upload_id).status, 'complete')
        self.assertFalse(Attachment.objects.exists())

    def test_staged_files_not_served_from_media(self):
        upload_id, _ = self.create()
        obj = StagedUpload.objects.get(upload_id=upload_id)
        self.assertEqual(self.api.get(f'/media/{obj.file.name}').status_code, 403)

    # ---- پاک‌سازی ----
    def test_purge_old_untaken_and_taken_copies_only(self):
        fresh, _ = self.create()
        old, _ = self.create()
        taken, _ = self.create()
        self.upload_all(taken)
        with transaction.atomic():
            take_staged_file(self._req(), taken)
        now = timezone.now()
        StagedUpload.objects.filter(upload_id=old).update(created_at=now - timedelta(days=31))
        StagedUpload.objects.filter(upload_id=taken).update(taken_at=now - timedelta(days=2))
        old_path = os.path.join(self._tmp_media, StagedUpload.objects.get(upload_id=old).file.name)
        self.assertEqual(purge_staged_uploads(now), 2)
        self.assertEqual(list(StagedUpload.objects.values_list('upload_id', flat=True)), [uuid.UUID(fresh)])
        self.assertFalse(os.path.exists(old_path))

    def test_purge_is_a_scheduler_step(self):
        steps = dict(platform_core.registry.contributions('workflow_scheduler_steps'))
        self.assertIs(steps.get('staged_uploads_purge'), purge_staged_uploads)
