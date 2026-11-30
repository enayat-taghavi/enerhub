"""
کلاینت وب‌سرویس کاوه‌نگار (https://kavenegar.com/rest.html): ارسال پیامک با الگو (verify/lookup)
و خواندن ماندهٔ اعتبار (account/info).

- کلید API بخشی از نشانی است؛ پس نشانی، کلید، نام الگو و کد/توکن هرگز در لاگ یا پیام خطا نمی‌آیند.
  لاگ فقط نام متد و کد خطاست.
- فقط https، بی‌پیروی از تغییر مسیر (کلید به نشانی دیگری نمی‌رود)، با سقف زمان ۱۰ ثانیه و سقف حجم پاسخ.
- آزمون‌ها هرگز به کاوه‌نگار واقعی نمی‌روند: get_transport در اجرای آزمون خطا می‌دهد و آزمون‌ها انتقال
  ساختگی می‌گذارند.
"""
from __future__ import annotations

import json
import logging
import sys
import urllib.error
import urllib.parse
import urllib.request

logger = logging.getLogger('integrations.kavenegar')

BASE_URL = 'https://api.kavenegar.com/v1'
TIMEOUT_SECONDS = 10
MAX_RESPONSE_BYTES = 2 * 1024 * 1024


class KavenegarError(Exception):
    """خطای غیرمحرمانهٔ کاوه‌نگار، مثل KAVENEGAR_418، NETWORK_ERROR یا BAD_RESPONSE."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """پیرو تغییر مسیر نمی‌شود تا کلید API در نشانی به جای دیگری نرود."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class HttpTransport:
    """انتقال HTTPS با کتابخانهٔ استاندارد پایتون (بدون تغییر مسیر، مهلت ۱۰ ثانیه، سقف حجم پاسخ)."""

    def __init__(self, base_url: str, timeout: float = TIMEOUT_SECONDS):
        if not str(base_url or '').lower().startswith('https://'):
            raise ValueError('Kavenegar base URL must use https')
        self.base_url = base_url.rstrip('/')
        self.timeout = timeout
        self._opener = urllib.request.build_opener(_NoRedirect)

    def call(self, api_key: str, method: str, params: dict | None = None) -> dict:
        clean_method = method.lstrip('/')
        url = f'{self.base_url}/{urllib.parse.quote(api_key, safe="")}/{clean_method}.json'
        data = urllib.parse.urlencode(params or {}).encode('utf-8')
        req = urllib.request.Request(url, data=data, method='POST')
        req.add_header('Content-Type', 'application/x-www-form-urlencoded; charset=utf-8')
        req.add_header('Accept', 'application/json')
        try:
            with self._opener.open(req, timeout=self.timeout) as resp:
                status, raw = resp.status, resp.read(MAX_RESPONSE_BYTES + 1)
        except urllib.error.HTTPError as exc:
            status, raw = exc.code, exc.read(MAX_RESPONSE_BYTES + 1)
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            logger.warning('kavenegar %s network error: %s', clean_method, type(exc).__name__)
            raise KavenegarError('NETWORK_ERROR') from None
        if len(raw) > MAX_RESPONSE_BYTES:
            raise KavenegarError('BAD_RESPONSE')
        try:
            payload = json.loads(raw.decode('utf-8')) if raw else None
        except (ValueError, UnicodeDecodeError):
            payload = None
        if not isinstance(payload, dict):
            # پاسخ بی‌JSON (مثلاً صفحهٔ خطای واسطه یا ریدایرکت مسدودشده) فقط کد HTTP را دارد
            raise KavenegarError(f'KAVENEGAR_{status}' if status != 200 else 'BAD_RESPONSE')
        return payload


def _running_tests() -> bool:
    return len(sys.argv) > 1 and sys.argv[1] == 'test'


def get_transport(base_url: str | None = None) -> HttpTransport:
    if _running_tests():
        raise RuntimeError('real Kavenegar transport is not allowed while running tests')
    return HttpTransport(base_url or BASE_URL)


class KavenegarClient:
    """کلاینت کاوه‌نگار با تزریق transport."""

    def __init__(self, api_key: str, transport=None):
        self.api_key = api_key
        self.transport = transport if transport is not None else get_transport()

    def _call(self, method: str, params: dict | None = None):
        payload = self.transport.call(self.api_key, method, params)
        ret = payload.get('return')
        status = ret.get('status') if isinstance(ret, dict) else None
        if isinstance(status, bool) or not isinstance(status, int):
            raise KavenegarError('BAD_RESPONSE')
        if status != 200:
            logger.warning('kavenegar %s failed: %s', method, status)
            raise KavenegarError(f'KAVENEGAR_{status}')
        return payload.get('entries')

    def lookup(self, receptor: str, template: str, token: str) -> None:
        """ارسال پیامک با الگوی تأییدشده (verify/lookup)."""
        entries = self._call('verify/lookup', {'receptor': receptor, 'template': template, 'token': token})
        if not isinstance(entries, list) or not entries:
            raise KavenegarError('BAD_RESPONSE')

    def remain_credit(self) -> int:
        """ماندهٔ اعتبار به ریال (بی‌ارسال پیامک)."""
        entries = self._call('account/info')
        credit = entries.get('remaincredit') if isinstance(entries, dict) else None
        if isinstance(credit, bool) or not isinstance(credit, (int, float)):
            raise KavenegarError('BAD_RESPONSE')
        return int(credit)
