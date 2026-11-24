"""
کلاینت وب‌سرویس کاروران (راهنمای ۱.۰.۷).

- انتقال (transport) دو پیاده‌سازی دارد: HTTP واقعی و شبیه‌ساز درون‌برنامه‌ای؛ منطق توکن و خطا برای هر دو یکی است.
- توکن تا ۶۰ ثانیه پیش از expire در حافظه‌ی همین پروسه نگه داشته می‌شود و هرگز در پایگاه داده یا لاگ نمی‌رود.
- verify-otp و resend-otp از محدودکننده‌ی سمت ما می‌گذرند تا زیر سقف ۵ درخواست در ثانیه از هر IP بمانیم.
- رمز، توکن و کد تأیید در هیچ لاگ یا پیام خطایی نوشته نمی‌شود؛ لاگ فقط متد، کد HTTP، کد خطا و مدت است.
"""
import hashlib
import json
import logging
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque

from .errors import KarvarError
from .normalize import normalize_keyno, normalize_mobile, normalize_otp

logger = logging.getLogger('energy.karvar')

TOKEN_MARGIN_SECONDS = 60
DEFAULT_TIMEOUT_SECONDS = 20
# submit-key استعلام از سامانه‌ی شرکت گاز است و گاهی بیش از ۲۰ ثانیه طول می‌کشد (دیده‌شده ۲۴ نوامبر ۲۰۲۶)؛
# مهلت کوتاه پاسخ را می‌بُرد در حالی که شاید کاروران پیامک را فرستاده باشد. زیر سقف ۱۰۰ ثانیه‌ی کلادفلر می‌ماند.
SLOW_PATH_TIMEOUTS = {'submit-key': 60}
# با مهلت طولانی، چند submit-key هم‌زمان می‌توانند رشته‌های سرور را نگه دارند؛ بیش از این تعداد هم‌زمان در هر
# پروسه فوراً با RATE_LIMIT_EXCEEDED رد می‌شود (پیش از هر تماس، پس پیامکی نمی‌رود).
MAX_CONCURRENT_SUBMITS = 6
_SUBMIT_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_SUBMITS)


MAX_RESPONSE_BYTES = 2 * 1024 * 1024


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """پیرو تغییر مسیر نمی‌شود تا سرآیند Authorization به نشانی دیگری نرود."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class HttpTransport:
    """انتقال HTTPS واقعی به karvar.artadata.ir با کتابخانه‌ی استاندارد پایتون (فقط https، بدون تغییر مسیر)."""

    def __init__(self, base_url: str, timeout: float = DEFAULT_TIMEOUT_SECONDS):
        if not str(base_url).lower().startswith('https://'):
            raise ValueError('KARVAR_BASE_URL must use https')
        self.base_url = base_url.rstrip('/')
        self.timeout = timeout
        self._opener = urllib.request.build_opener(_NoRedirect)

    def request(self, method: str, path: str, *, body=None, query=None, token=None):
        url = f'{self.base_url}/{path.lstrip("/")}'
        if query:
            url = f'{url}?{urllib.parse.urlencode(query)}'
        data = json.dumps(body).encode('utf-8') if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header('Content-Type', 'application/json')
        req.add_header('Accept', 'application/json')
        if token:
            req.add_header('Authorization', f'Bearer {token}')
        try:
            timeout = max(self.timeout, SLOW_PATH_TIMEOUTS.get(path.strip('/'), 0))
            with self._opener.open(req, timeout=timeout) as resp:
                status, raw = resp.status, resp.read(MAX_RESPONSE_BYTES + 1)
        except urllib.error.HTTPError as exc:
            status, raw = exc.code, exc.read(MAX_RESPONSE_BYTES + 1)
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            logger.warning('karvar %s %s network error: %s', method, path, type(exc).__name__)
            raise KarvarError('NETWORK_ERROR') from None
        if len(raw) > MAX_RESPONSE_BYTES:
            raise KarvarError('BAD_RESPONSE', status)
        try:
            payload = json.loads(raw.decode('utf-8')) if raw else {}
        except (ValueError, UnicodeDecodeError):
            raise KarvarError('BAD_RESPONSE', status) from None
        if not isinstance(payload, dict):
            raise KarvarError('BAD_RESPONSE', status)
        return status, payload


class OutboundLimiter:
    """
    محدودکننده‌ی پنجره‌ی لغزان یک‌ثانیه‌ای برای متدهای verify-otp و resend-otp.
    اگر جا نباشد تا max_wait ثانیه صبر می‌کند و بعد RATE_LIMIT_EXCEEDED می‌دهد (به کاروران فرستاده نمی‌شود).
    """

    def __init__(self, per_second: int, max_wait: float = 2.0):
        self.per_second = max(1, int(per_second))
        self.max_wait = max_wait
        self._calls = deque()
        self._lock = threading.Lock()

    def acquire(self):
        deadline = time.monotonic() + self.max_wait
        while True:
            with self._lock:
                now = time.monotonic()
                while self._calls and now - self._calls[0] >= 1.0:
                    self._calls.popleft()
                if len(self._calls) < self.per_second:
                    self._calls.append(now)
                    return
                wait = 1.0 - (now - self._calls[0])
            if time.monotonic() + wait > deadline:
                raise KarvarError('RATE_LIMIT_EXCEEDED', 429)
            time.sleep(max(wait, 0.01))


# توکن‌های حافظه‌ی پروسه: کلید = شناسه‌ی حساب + درهم نام کاربری و رمز (عوض شدن رمز توکن قبلی را بی‌اثر می‌کند)
_TOKENS = {}
_TOKENS_LOCK = threading.Lock()


def clear_token_cache():
    with _TOKENS_LOCK:
        _TOKENS.clear()


class KarvarClient:
    def __init__(self, transport, username: str, password: str, *, cache_key: str = '', limiter=None):
        self.transport = transport
        self._username = username or ''
        self._password = password or ''
        digest = hashlib.sha256(f'{self._username}\x00{self._password}'.encode('utf-8')).hexdigest()
        self._cache_key = f'{cache_key}:{digest}'
        self.limiter = limiter

    # ---------- توکن ----------
    def login(self) -> str:
        """ورود و ذخیره‌ی توکن در حافظه؛ برای آزمون اتصال هم به کار می‌رود."""
        status, data = self._send('POST', 'login', body={'username': self._username, 'password': self._password})
        token = data.get('access_token') if data.get('status') is True else None
        if not token:
            raise self._error(status, data)
        try:
            expire = int(data.get('expire') or 0)
        except (TypeError, ValueError):
            expire = 0
        if expire <= 0:
            expire = int(time.time()) + 3600
        with _TOKENS_LOCK:
            _TOKENS[self._cache_key] = (token, expire)
        return token

    def _token(self) -> str:
        with _TOKENS_LOCK:
            cached = _TOKENS.get(self._cache_key)
        if cached and cached[1] - TOKEN_MARGIN_SECONDS > time.time():
            return cached[0]
        return self.login()

    def _drop_token(self):
        with _TOKENS_LOCK:
            _TOKENS.pop(self._cache_key, None)

    # ---------- فراخوانی ----------
    def _send(self, method, path, *, body=None, query=None, token=None):
        started = time.monotonic()
        status, data = self.transport.request(method, path, body=body, query=query, token=token)
        logger.info('karvar %s %s -> %s %s (%d ms)', method, path, status,
                    data.get('error') or 'ok', int((time.monotonic() - started) * 1000))
        return status, data

    @staticmethod
    def _error(status, data) -> KarvarError:
        code = data.get('error') or ('NOT_FOUND' if status == 404 else 'BAD_RESPONSE')
        return KarvarError(code, status, remaining_attempts=data.get('remaining_attempts'),
                           retry_after=data.get('retry_after'))

    def _call(self, method, path, *, body=None, query=None, limited=False):
        for attempt in (1, 2):
            if limited and self.limiter:
                self.limiter.acquire()
            status, data = self._send(method, path, body=body, query=query, token=self._token())
            if data.get('status') is True:
                return data
            if status == 401 and data.get('error') in ('UNAUTHORIZED', 'TOKEN_MISSING') and attempt == 1:
                self._drop_token()
                continue
            raise self._error(status, data)
        raise KarvarError('UNAUTHORIZED', 401)

    # ---------- متدها ----------
    @staticmethod
    def _keyno(value) -> str:
        try:
            keyno = normalize_keyno(value)
        except ValueError:
            raise KarvarError('INVALID_KEYNO', 400) from None
        if not keyno:
            raise KarvarError('KEYNO_REQUIRED', 400)
        return keyno

    @staticmethod
    def _mobile(value) -> str:
        try:
            return normalize_mobile(value)
        except ValueError:
            raise KarvarError('INVALID_MOBILE_FORMAT', 400) from None

    def submit_key(self, keyno, mobile=None) -> dict:
        """استعلام و ثبت اولیه؛ مشخصات مشترک (details) را برمی‌گرداند."""
        body = {'keyno': self._keyno(keyno)}
        mobile = self._mobile(mobile)
        if mobile:
            body['mobile'] = mobile
        if not _SUBMIT_SLOTS.acquire(blocking=False):
            raise KarvarError('RATE_LIMIT_EXCEEDED', 429)
        try:
            data = self._call('POST', 'submit-key', body=body)
        finally:
            _SUBMIT_SLOTS.release()
        return data.get('details') or {}

    def verify_otp(self, keyno, otp, mobile=None) -> dict:
        keyno = self._keyno(keyno)
        if otp in (None, ''):
            raise KarvarError('MISSING_PARAMETERS', 400)
        try:
            otp = normalize_otp(otp)
        except ValueError:
            raise KarvarError('INVALID_OTP_FORMAT', 400) from None
        body = {'keyno': keyno, 'otp': otp}
        mobile = self._mobile(mobile)
        if mobile:
            body['mobile'] = mobile
        return self._call('POST', 'verify-otp', body=body, limited=True)

    def resend_otp(self, keyno) -> dict:
        data = self._call('POST', 'resend-otp', body={'keyno': self._keyno(keyno)}, limited=True)
        return {
            'mobile': data.get('mobile'),
            'remaining_resends': data.get('remaining_resends'),
            'next_resend_after': data.get('next_resend_after'),
        }

    def key_list(self, status='pending', page=1, limit=50) -> dict:
        if status not in ('pending', 'verified', 'all'):
            raise KarvarError('INVALID_STATUS', 400)
        limit = max(1, min(int(limit), 500))
        return self._call('GET', 'key-list', query={'status': status, 'page': int(page), 'limit': limit})
