"""
شبیه‌ساز وب‌سرویس کاروران، مطابق راهنمای ۱.۰.۷ (برای آزمون‌ها و محیط آزمایشی؛ هرگز پیامک واقعی نمی‌فرستد).

همان رابط HttpTransport را دارد: request(method, path, body, query, token) -> (کد HTTP، بدنه‌ی JSON).
وضعیت درخواست‌ها در جدول KarvarSimRequest می‌ماند تا با راه‌اندازی دوباره‌ی سرور از دست نرود؛ توکن‌ها فقط در حافظه‌اند
(پس از راه‌اندازی دوباره UNAUTHORIZED می‌گیرند و کلاینت دوباره وارد می‌شود، مثل سرویس واقعی).

قواعد ثابت شبیه‌ساز:
- ورود: هر نام کاربری و رمز غیرخالی پذیرفته می‌شود جز رمز «invalid» (INVALID_CREDENTIALS). هر نام کاربری یک کارور جداست.
- استان‌های مجاز: تنظیم KARVAR_SIM_PROVINCES (پیش‌فرض فارس، ۵).
- کد تأیید همه‌ی درخواست‌ها: تنظیم KARVAR_SIM_OTP (پیش‌فرض 12345)؛ در پایگاه داده ذخیره نمی‌شود.
- دفتر مشترکین ساختگی از روی شماره اشتراک ساخته می‌شود. پایان شماره رفتار خاص را انتخاب می‌کند:
    ...404 اشتراک پیدا نمی‌شود؛ ...000 موبایلی ثبت نیست؛ ...500 خطای سامانه‌ی شرکت گاز؛
    ...501 خطای پیامک در ثبت؛ ...502 خطای پیامک در ارسال دوباره.
  دو موبایل ثبت‌شده‌ی هر اشتراک: 0912 و 0935 به‌اضافه‌ی هفت رقم آخر شماره اشتراک.
"""
import secrets
import threading
import time
from collections import deque
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from .. import conf
from .normalize import PROVINCES, normalize_keyno, normalize_mobile, normalize_otp, province_code

REQUEST_LIFETIME = timedelta(days=3)
MAX_ATTEMPTS = 5
MAX_SMS = 5
RESEND_GAP_SECONDS = 120
TOKEN_SECONDS = 3600
RATE_PER_SECOND = 5

_CITY_BY_PROVINCE = {5: 'شیراز', 3: 'تهران', 2: 'اصفهان', 23: 'اردبیل'}


def _now():
    return timezone.now()


def _err(status, code, message='', **extra):
    body = {'status': False, 'error': code, 'message': message or code}
    body.update(extra)
    return status, body


def directory_entry(keyno: str):
    """
    مشخصات ساختگی اشتراک در «سامانه‌ی شرکت گاز» شبیه‌ساز.
    خروجی: None (پیدا نشد)، 'UPSTREAM' (خطای سامانه) یا dict با name, mobiles, cityName, address, usageType.
    """
    if keyno.endswith('404'):
        return None
    if keyno.endswith('500'):
        return 'UPSTREAM'
    tail = keyno[-7:].rjust(7, '0')
    code = province_code(keyno)
    return {
        'name': f'مشترک آزمایشی {keyno[-4:]}',
        'mobiles': [] if keyno.endswith('000') else [f'0912{tail}', f'0935{tail}'],
        'cityName': _CITY_BY_PROVINCE.get(code, PROVINCES.get(code, '')),
        'address': f'نشانی آزمایشی، پلاک {keyno[-4:]}',
        'usageType': '101',
    }


class SimulatorTransport:
    def __init__(self):
        self._tokens = {}
        self._lock = threading.Lock()
        self._rate = deque()

    # ---------- ورودی عمومی ----------
    def request(self, method, path, *, body=None, query=None, token=None):
        path = path.strip('/')
        body = body or {}
        if method == 'POST' and path == 'login':
            return self._login(body)
        routes = {
            ('POST', 'submit-key'): self._submit_key,
            ('POST', 'verify-otp'): self._verify_otp,
            ('POST', 'resend-otp'): self._resend_otp,
            ('GET', 'key-list'): self._key_list,
        }
        handler = routes.get((method, path))
        if handler is None:
            return _err(404, 'NOT_FOUND')
        if not token:
            return _err(401, 'TOKEN_MISSING')
        with self._lock:
            entry = self._tokens.get(token)
        if not entry or entry[1] <= time.time():
            return _err(401, 'UNAUTHORIZED')
        karvar = entry[0]
        if path in ('verify-otp', 'resend-otp') and not self._rate_ok():
            return _err(429, 'RATE_LIMIT_EXCEEDED')
        return handler(karvar, query if method == 'GET' else body)

    def _rate_ok(self) -> bool:
        with self._lock:
            now = time.monotonic()
            while self._rate and now - self._rate[0] >= 1.0:
                self._rate.popleft()
            if len(self._rate) >= RATE_PER_SECOND:
                return False
            self._rate.append(now)
            return True

    def expire_tokens(self):
        """برای آزمون: همه‌ی توکن‌ها را باطل می‌کند (مثل گذشت یک ساعت یا راه‌اندازی دوباره)."""
        with self._lock:
            self._tokens.clear()

    # ---------- ورود ----------
    def _login(self, body):
        username = str(body.get('username') or '').strip()
        password = str(body.get('password') or '')
        if not username or not password or password == 'invalid':
            return _err(401, 'INVALID_CREDENTIALS')
        token = secrets.token_urlsafe(24)
        expire = int(time.time()) + TOKEN_SECONDS
        with self._lock:
            self._tokens[token] = (username, expire)
        return 200, {'status': True, 'message': 'ورود با موفقیت انجام شد', 'access_token': token,
                     'refresh_token': secrets.token_urlsafe(24), 'expire': expire}

    # ---------- کمکی ----------
    @staticmethod
    def _model():
        from ..models import KarvarSimRequest
        return KarvarSimRequest

    @staticmethod
    def _keyno(raw, missing_code):
        if raw in (None, ''):
            return None, _err(400, missing_code)
        try:
            keyno = normalize_keyno(raw)
        except ValueError:
            return None, _err(400, 'INVALID_KEYNO')
        if not keyno:
            return None, _err(400, 'INVALID_KEYNO')
        return keyno, None

    @staticmethod
    def _is_expired(row, now):
        return row.status == 'pending' and row.requested_at + REQUEST_LIFETIME <= now

    def _active_rows(self, keyno, now):
        """درخواست تأییدشده و درخواست در انتظار منقضی‌نشده‌ی این اشتراک (از هر کارور)."""
        Model = self._model()
        verified = Model.objects.filter(keyno=keyno, status='verified').first()
        pending = [r for r in Model.objects.filter(keyno=keyno, status='pending') if not self._is_expired(r, now)]
        return verified, (pending[0] if pending else None)

    def _latest_own(self, karvar, keyno):
        return (self._model().objects.filter(karvar_username=karvar, keyno=keyno)
                .exclude(status='verified').order_by('-requested_at', '-id').first())

    @staticmethod
    def _already_active(verified, karvar):
        return _err(409 if verified.karvar_username == karvar else 403, 'ALREADY_ACTIVE')

    # ---------- submit-key ----------
    def _submit_key(self, karvar, body):
        keyno, error = self._keyno(body.get('keyno'), 'KEYNO_REQUIRED')
        if error:
            return error
        try:
            mobile = normalize_mobile(body.get('mobile'))
        except ValueError:
            return _err(400, 'INVALID_MOBILE_FORMAT')
        code = province_code(keyno)
        if code is None:
            return _err(400, 'INVALID_PROVINCE_CODE')
        if code not in set(conf.get('KARVAR_SIM_PROVINCES')):
            return _err(403, 'PROVINCE_DENIED')

        Model = self._model()
        with self._lock, transaction.atomic():
            now = _now()
            verified, pending = self._active_rows(keyno, now)
            if verified:
                return self._already_active(verified, karvar)
            if pending:
                return _err(409, 'PENDING_REQUEST_EXISTS')
            entry = directory_entry(keyno)
            if entry is None:
                return _err(404, 'SUBSCRIPTION_NOT_FOUND')
            if entry == 'UPSTREAM':
                return _err(500, 'UPSTREAM_API_ERROR')
            if not entry['mobiles']:
                return _err(400, 'NO_MOBILE_REGISTERED')
            if mobile and mobile not in entry['mobiles']:
                return _err(400, 'MOBILE_MISMATCH')
            if keyno.endswith('501'):
                return _err(500, 'SMS_SEND_FAILED')
            # درخواست منقضی یا باطل قبلی همین کارور حذف می‌شود (جدول بند ۶)
            Model.objects.filter(karvar_username=karvar, keyno=keyno, status__in=('pending', 'voided')).delete()
            target = mobile or entry['mobiles'][0]
            Model.objects.create(karvar_username=karvar, keyno=keyno, mobile=target, status='pending',
                                 requested_at=now, last_sms_at=now, sms_count=1)
        return 200, {'status': True, 'message': 'کد تایید با موفقیت ارسال شد', 'details': {
            'name': entry['name'], 'mobile': target, 'cityName': entry['cityName'],
            'address': entry['address'], 'usageType': entry['usageType'],
        }}

    # ---------- verify-otp ----------
    def _verify_otp(self, karvar, body):
        if body.get('keyno') in (None, '') or body.get('otp') in (None, ''):
            return _err(400, 'MISSING_PARAMETERS')
        keyno, error = self._keyno(body.get('keyno'), 'MISSING_PARAMETERS')
        if error:
            return error
        try:
            mobile = normalize_mobile(body.get('mobile'))
        except ValueError:
            return _err(400, 'INVALID_MOBILE_FORMAT')
        try:
            otp = normalize_otp(body.get('otp'))
        except ValueError:
            return _err(400, 'INVALID_OTP_FORMAT')

        with self._lock, transaction.atomic():
            now = _now()
            verified, _pending = self._active_rows(keyno, now)
            if verified:
                return self._already_active(verified, karvar)
            row = self._latest_own(karvar, keyno)
            if row is None:
                return _err(404, 'REQUEST_NOT_FOUND')
            if row.status == 'voided':
                return _err(403, 'MAX_ATTEMPTS_EXCEEDED')
            if self._is_expired(row, now):
                return _err(400, 'OTP_EXPIRED')
            if mobile and mobile != row.mobile:
                return _err(400, 'MOBILE_MISMATCH')
            if otp != str(conf.get('KARVAR_SIM_OTP')):
                row.failed_attempts += 1
                if row.failed_attempts >= MAX_ATTEMPTS:
                    row.status = 'voided'
                    row.save(update_fields=['failed_attempts', 'status'])
                    return _err(403, 'MAX_ATTEMPTS_EXCEEDED')
                row.save(update_fields=['failed_attempts'])
                remaining = MAX_ATTEMPTS - row.failed_attempts
                return _err(400, 'INVALID_OTP', f'کد تایید اشتباه است. شما {remaining} فرصت دیگر دارید.',
                            remaining_attempts=remaining)
            row.status = 'verified'
            row.accepted_at = now
            row.save(update_fields=['status', 'accepted_at'])
        return 200, {'status': True, 'message': f'اشتراک {keyno} با موفقیت فعال شد.'}

    # ---------- resend-otp ----------
    def _resend_otp(self, karvar, body):
        keyno, error = self._keyno(body.get('keyno'), 'KEYNO_REQUIRED')
        if error:
            return error
        with self._lock, transaction.atomic():
            now = _now()
            verified, _pending = self._active_rows(keyno, now)
            if verified:
                return self._already_active(verified, karvar)
            row = self._latest_own(karvar, keyno)
            if row is None:
                return _err(404, 'REQUEST_NOT_FOUND')
            if row.status == 'voided':
                return _err(403, 'MAX_ATTEMPTS_EXCEEDED')
            if self._is_expired(row, now):
                return _err(400, 'OTP_EXPIRED')
            if row.sms_count >= MAX_SMS:
                return _err(429, 'RESEND_LIMIT_EXCEEDED')
            waited = (now - row.last_sms_at).total_seconds()
            if waited < RESEND_GAP_SECONDS:
                retry_after = int(RESEND_GAP_SECONDS - waited) or 1
                return _err(429, 'RESEND_TOO_SOON', retry_after=retry_after)
            if keyno.endswith('502'):
                return _err(500, 'SMS_SEND_FAILED')
            row.sms_count += 1
            row.last_sms_at = now
            row.save(update_fields=['sms_count', 'last_sms_at'])
        return 200, {'status': True, 'message': 'کد تایید دوباره ارسال شد', 'mobile': row.mobile,
                     'remaining_resends': MAX_SMS - row.sms_count, 'next_resend_after': RESEND_GAP_SECONDS}

    # ---------- key-list ----------
    def _key_list(self, karvar, query):
        query = query or {}
        status = str(query.get('status', 'pending'))
        status = {'0': 'pending', '1': 'verified'}.get(status, status)
        if status not in ('pending', 'verified', 'all'):
            return _err(400, 'INVALID_STATUS')
        try:
            page = max(1, int(query.get('page', 1)))
            limit = max(1, min(int(query.get('limit', 50)), 500))
        except (TypeError, ValueError):
            page, limit = 1, 50
        now = _now()
        rows = [r for r in self._model().objects.filter(karvar_username=karvar, status__in=('pending', 'verified'))
                if not self._is_expired(r, now)]
        if status != 'all':
            rows = [r for r in rows if r.status == status]
        if status == 'verified':
            rows.sort(key=lambda r: r.accepted_at, reverse=True)
        else:
            rows.sort(key=lambda r: r.requested_at, reverse=True)
        total = len(rows)
        pages = (total + limit - 1) // limit if total else 0
        chunk = rows[(page - 1) * limit: page * limit]
        data = []
        for r in chunk:
            entry = directory_entry(r.keyno)
            entry = entry if isinstance(entry, dict) else {}
            data.append({
                'KeyNo': int(r.keyno), 'MobNo': int(r.mobile.lstrip('0')),
                'Name': entry.get('name', ''), 'CityName': entry.get('cityName', ''),
                'RequestTime': int(r.requested_at.timestamp()),
                'AcceptTime': int(r.accepted_at.timestamp()) if r.accepted_at else None,
                'Status': 1 if r.status == 'verified' else 0,
            })
        return 200, {'status': True, 'message': 'لیست با موفقیت دریافت شد', 'filter': status, 'pagination': {
            'current_page': page, 'per_page': limit, 'total_records': total, 'total_pages': pages,
            'has_next_page': page < pages,
        }, 'data': data}
