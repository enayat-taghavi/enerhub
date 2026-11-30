"""Unit tests for Kavenegar HttpTransport, KavenegarClient, and test-mode guard."""
from __future__ import annotations

import io
import json
import logging
import urllib.error
import urllib.request
from unittest import mock

from django.test import SimpleTestCase

from .. import client
from ..client import (
    BASE_URL,
    MAX_RESPONSE_BYTES,
    TIMEOUT_SECONDS,
    HttpTransport,
    KavenegarClient,
    KavenegarError,
    _NoRedirect,
)

API_KEY = 'K/EY+1234567890ABCDEF'


class _Resp(io.BytesIO):
    def __init__(self, status: int, body: bytes):
        super().__init__(body)
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class FakeTransport:
    """Fake Kavenegar transport recording calls without any network I/O."""

    def __init__(self, status: int = 200, entries=None, error: str | None = None):
        self.calls: list[tuple[str, str, dict]] = []
        self.status = status
        self.error = error
        self.entries = entries if entries is not None else [{'messageid': 1, 'status': 5, 'cost': 1200}]

    def call(self, api_key: str, method: str, params: dict | None = None) -> dict:
        self.calls.append((api_key, method, dict(params or {})))
        if self.error:
            raise KavenegarError(self.error)
        entries = self.entries
        if method == 'account/info':
            entries = {'remaincredit': 1500000, 'expiredate': 0, 'type': 'master'}
        return {'return': {'status': self.status, 'message': '-'}, 'entries': entries}


class KavenegarClientTests(SimpleTestCase):
    def _transport(self, opener_result=None, opener_error=None):
        transport = HttpTransport('https://api.example.test/v1')
        opener = mock.Mock()
        if opener_error is not None:
            opener.open.side_effect = opener_error
        else:
            opener.open.return_value = opener_result
        transport._opener = opener
        return transport, opener

    def test_https_only_and_defaults(self):
        self.assertEqual(TIMEOUT_SECONDS, 10)
        self.assertEqual(MAX_RESPONSE_BYTES, 2 * 1024 * 1024)
        self.assertEqual(BASE_URL, 'https://api.kavenegar.com/v1')
        for bad in ('http://api.kavenegar.com/v1', '', 'ftp://api.kavenegar.com/v1'):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    HttpTransport(bad)

    def test_no_redirect_handler_blocks_redirects(self):
        handler = _NoRedirect()
        req = urllib.request.Request('https://api.kavenegar.com/v1/secret/account/info.json')
        self.assertIsNone(handler.redirect_request(req, None, 302, 'Found', {}, 'https://evil.example'))

        transport = HttpTransport('https://api.example.test/v1')
        self.assertTrue(any(isinstance(h, _NoRedirect) for h in transport._opener.handlers))

        redirect_err = urllib.error.HTTPError('https://api.example.test/v1/k/x.json', 302, 'Found', {}, io.BytesIO(b''))
        t_redir, _ = self._transport(opener_error=redirect_err)
        with self.assertRaises(KavenegarError) as ctx:
            KavenegarClient('secret-key-123456', t_redir).remain_credit()
        self.assertEqual(ctx.exception.code, 'KAVENEGAR_302')
        self.assertNotIn('secret-key-123456', str(ctx.exception))

    def test_post_form_with_quoted_key_in_path_and_timeout(self):
        body = json.dumps({'return': {'status': 200}, 'entries': [{'messageid': 1}]}).encode()
        transport, opener = self._transport(_Resp(200, body))

        KavenegarClient('K/EY+1', transport).lookup('09123456789', 'tpl', '123456')

        req = opener.open.call_args[0][0]
        timeout_used = opener.open.call_args[1]['timeout']
        self.assertEqual(timeout_used, 10)
        self.assertEqual(req.get_method(), 'POST')
        self.assertEqual(req.full_url, 'https://api.example.test/v1/K%2FEY%2B1/verify/lookup.json')
        self.assertIn(b'receptor=09123456789', req.data)
        self.assertIn(b'template=tpl', req.data)
        self.assertIn(b'token=123456', req.data)

    def test_error_status_from_body_or_http_without_secret_leak(self):
        body = json.dumps({'return': {'status': 418, 'message': 'x'}, 'entries': None}).encode()
        transport, _ = self._transport(_Resp(418, body))
        with self.assertLogs('integrations.kavenegar', level='WARNING') as logs:
            with self.assertRaises(KavenegarError) as ctx:
                KavenegarClient(API_KEY, transport).lookup('09123456789', 'secret-tpl', '654321')
        self.assertEqual(ctx.exception.code, 'KAVENEGAR_418')
        log_text = '\n'.join(logs.output)
        self.assertIn('verify/lookup', log_text)
        self.assertIn('418', log_text)
        for secret in (API_KEY, 'secret-tpl', '654321', '09123456789'):
            self.assertNotIn(secret, log_text)
            self.assertNotIn(secret, str(ctx.exception))

        http_error = urllib.error.HTTPError('https://api.example.test/secret', 502, 'bad', {}, io.BytesIO(b'<html>gateway</html>'))
        transport, _ = self._transport(opener_error=http_error)
        with self.assertRaises(KavenegarError) as ctx2:
            KavenegarClient(API_KEY, transport).lookup('09123456789', 'secret-tpl', '654321')
        self.assertEqual(ctx2.exception.code, 'KAVENEGAR_502')

    def test_network_and_bad_responses(self):
        cases = (
            (None, urllib.error.URLError('down'), 'NETWORK_ERROR'),
            (None, TimeoutError(), 'NETWORK_ERROR'),
            (_Resp(200, b'not json'), None, 'BAD_RESPONSE'),
            (_Resp(200, b'[]'), None, 'BAD_RESPONSE'),
            (_Resp(200, b'{"return": {"status": "200"}}'), None, 'BAD_RESPONSE'),
            (_Resp(200, b'{"return": {"status": true}}'), None, 'BAD_RESPONSE'),
            (_Resp(200, b'{"return": {"status": 200}, "entries": []}'), None, 'BAD_RESPONSE'),
            (_Resp(200, b'x' * (MAX_RESPONSE_BYTES + 10)), None, 'BAD_RESPONSE'),
        )
        for result, error, expected in cases:
            with self.subTest(expected=expected, error=type(error).__name__ if error else None):
                transport, _ = self._transport(result, error)
                with self.assertRaises(KavenegarError) as ctx:
                    KavenegarClient('secret-key-value', transport).lookup('09123456789', 'tpl', '999888')
                self.assertEqual(ctx.exception.code, expected)
                self.assertNotIn('secret-key-value', str(ctx.exception))
                self.assertNotIn('999888', str(ctx.exception))

    def test_remain_credit(self):
        body = json.dumps({'return': {'status': 200}, 'entries': {'remaincredit': 2500000}}).encode()
        transport, _ = self._transport(_Resp(200, body))
        self.assertEqual(KavenegarClient('k', transport).remain_credit(), 2500000)

        for bad_entries in ({}, {'remaincredit': True}, {'remaincredit': '100'}, None):
            bad_body = json.dumps({'return': {'status': 200}, 'entries': bad_entries}).encode()
            transport, _ = self._transport(_Resp(200, bad_body))
            with self.assertRaises(KavenegarError) as ctx:
                KavenegarClient('k', transport).remain_credit()
            self.assertEqual(ctx.exception.code, 'BAD_RESPONSE')

    def test_real_transport_refused_in_tests(self):
        with self.assertRaises(RuntimeError):
            client.get_transport()
        with self.assertRaises(RuntimeError):
            KavenegarClient('k')
