"""
تست‌های قلاب موتور اختصاصی چاپ سند و توابع کمکی.
"""
from unittest.mock import MagicMock, patch

from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

import platform_core.registry
from reports.document_pdf import (
    DOCUMENT_FONT_FILES,
    PrintableDocument,
    company_brand,
    qr_png,
)


def make_doc(**kw):
    defaults = {
        'company_id': None,
        'title': 'Test title',
        'number': '1404-17',
        'attachments_count': 1,
        'paragraphs': ['Body text'],
    }
    defaults.update(kw)
    return PrintableDocument(**defaults)


class DocumentPdfRendererHookTests(APITestCase):
    def setUp(self):
        super().setUp()
        user_model = get_user_model()
        self.u = user_model.objects.create_user(
            username='user_hook_test', password='p', is_active=True, is_staff=False
        )

    def test_custom_renderer_used(self):
        self.client.force_authenticate(self.u)
        custom_pdf = b'%PDF-1.4 custom'
        mock_renderer = MagicMock(return_value=custom_pdf)
        hooks = {
            'can_view:zz_doc': [lambda user, eid: True],
            'printable:zz_doc': [lambda user, eid: make_doc()],
            'pdf_renderer:zz_doc': [mock_renderer],
        }
        with patch.dict(platform_core.registry._CONTRIBUTIONS, hooks):
            with patch('reports.document_views.render_document_pdf') as mock_fallback:
                res = self.client.get('/api/print/zz_doc/1/pdf/')
                self.assertEqual(res.status_code, 200)
                self.assertEqual(res.content, custom_pdf)
                mock_renderer.assert_called_once()
                mock_fallback.assert_not_called()

    def test_renderer_receives_size_and_verify_url(self):
        self.client.force_authenticate(self.u)
        received_docs = []

        def _renderer(doc):
            received_docs.append(doc)
            return b'%PDF-1.4 custom'

        hooks = {
            'can_view:zz_doc': [lambda user, eid: True],
            'printable:zz_doc': [lambda user, eid: make_doc()],
            'pdf_renderer:zz_doc': [_renderer],
        }
        with patch.dict(platform_core.registry._CONTRIBUTIONS, hooks):
            res = self.client.get('/api/print/zz_doc/1/pdf/?size=A5')
            self.assertEqual(res.status_code, 200)
            self.assertEqual(len(received_docs), 1)
            doc = received_docs[0]
            self.assertEqual(doc.size, 'A5')
            self.assertTrue(doc.verify_url)
            self.assertIn('/verify/', doc.verify_url)

    def test_renderer_exception_falls_back(self):
        self.client.force_authenticate(self.u)
        fallback_pdf = b'%PDF-1.4 fallback'

        def _bad_renderer(doc):
            raise RuntimeError('renderer failed')

        hooks = {
            'can_view:zz_doc': [lambda user, eid: True],
            'printable:zz_doc': [lambda user, eid: make_doc()],
            'pdf_renderer:zz_doc': [_bad_renderer],
        }
        with patch.dict(platform_core.registry._CONTRIBUTIONS, hooks):
            with patch('reports.document_views.render_document_pdf', return_value=fallback_pdf) as mock_fallback:
                with self.assertLogs('reports.document_views', level='WARNING') as cm:
                    res = self.client.get('/api/print/zz_doc/1/pdf/')
                    self.assertEqual(res.status_code, 200)
                    self.assertEqual(res.content, fallback_pdf)
                    mock_fallback.assert_called_once()
                self.assertTrue(any('zz_doc' in record.message and 'RuntimeError' in record.message for record in cm.records))

    def test_renderer_invalid_pdf_bytes_falls_back(self):
        self.client.force_authenticate(self.u)
        fallback_pdf = b'%PDF-1.4 fallback'

        def _invalid_renderer(doc):
            return b'not a pdf'

        hooks = {
            'can_view:zz_doc': [lambda user, eid: True],
            'printable:zz_doc': [lambda user, eid: make_doc()],
            'pdf_renderer:zz_doc': [_invalid_renderer],
        }
        with patch.dict(platform_core.registry._CONTRIBUTIONS, hooks):
            with patch('reports.document_views.render_document_pdf', return_value=fallback_pdf) as mock_fallback:
                with self.assertLogs('reports.document_views', level='WARNING') as cm:
                    res = self.client.get('/api/print/zz_doc/1/pdf/')
                    self.assertEqual(res.status_code, 200)
                    self.assertEqual(res.content, fallback_pdf)
                    mock_fallback.assert_called_once()
                self.assertTrue(any('zz_doc' in record.message for record in cm.records))

    def test_no_renderer_calls_fallback_once(self):
        self.client.force_authenticate(self.u)
        fallback_pdf = b'%PDF-1.4 fallback'
        hooks = {
            'can_view:zz_doc': [lambda user, eid: True],
            'printable:zz_doc': [lambda user, eid: make_doc()],
        }
        with patch.dict(platform_core.registry._CONTRIBUTIONS, hooks):
            with patch('reports.document_views.render_document_pdf', return_value=fallback_pdf) as mock_fallback:
                res = self.client.get('/api/print/zz_doc/1/pdf/')
                self.assertEqual(res.status_code, 200)
                self.assertEqual(res.content, fallback_pdf)
                mock_fallback.assert_called_once()

    def test_can_view_denied_returns_404_renderer_not_called(self):
        self.client.force_authenticate(self.u)
        mock_renderer = MagicMock(return_value=b'%PDF-1.4 custom')
        hooks = {
            'can_view:zz_doc': [lambda user, eid: False],
            'printable:zz_doc': [lambda user, eid: make_doc()],
            'pdf_renderer:zz_doc': [mock_renderer],
        }
        with patch.dict(platform_core.registry._CONTRIBUTIONS, hooks):
            res = self.client.get('/api/print/zz_doc/1/pdf/')
            self.assertEqual(res.status_code, 404)
            mock_renderer.assert_not_called()

    def test_helpers_qr_png_and_company_brand(self):
        png = qr_png('https://example.test/verify/x')
        self.assertIsInstance(png, bytes)
        self.assertTrue(png.startswith(b'\x89PNG'))

        name, logo = company_brand(None)
        self.assertEqual(name, '')
        self.assertIsNone(logo)

        self.assertEqual(len(DOCUMENT_FONT_FILES), 2)
        for font_path in DOCUMENT_FONT_FILES:
            self.assertTrue(font_path.endswith('.ttf'))
