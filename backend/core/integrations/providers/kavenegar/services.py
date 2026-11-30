"""
سرویس سامانهٔ کاوه‌نگار در هستهٔ «سامانه‌های خارجی»:

- اعتبارسنجی نشانی و کلید/الگو، پوشاندن شمارهٔ موبایل، ثبت سابقهٔ تماس، آزمایش اتصال (فقط ماندهٔ اعتبار)
  و ارسال پیامک با الگو (send_lookup) همراه با بررسی روشن‌بودن، حالت آزمایشی و سقف روزانه.
- کلید API، نام الگو، نشانی و کد/توکن هرگز در لاگ، پیام خطا یا ردیف IntegrationCall نمی‌آیند.
"""
from __future__ import annotations

import re
import time
from urllib.parse import urlsplit

from django.utils import timezone

from integrations import registry
from integrations.config import base_url, get_config, get_secrets
from integrations.limits import paid_today
from integrations.models import IntegrationCall

from . import client
from .client import BASE_URL, KavenegarClient, KavenegarError

CODE = 'kavenegar'
TEMPLATE_RE = re.compile(r'^[A-Za-z0-9_-]{1,100}$')
API_KEY_RE = re.compile(r'^[A-Za-z0-9+/=_-]{16,200}$')

FAKE_MODE_MSG = 'حالت آزمایشی برای کاوه‌نگار پشتیبانی نمی‌شود؛ آن را خاموش کنید.'
BAD_VALUES_MSG = 'کلید API یا نام الگو درست نیست؛ هر دو را کامل و بی‌فاصله از پنل کاوه‌نگار کپی کنید.'
NO_VALUES_MSG = 'کلید API و نام الگو را وارد کنید.'
BAD_BASE_MSG = 'آدرس کاوه‌نگار مجاز نیست'


class KavenegarNotConfigured(Exception):
    """ارسال پیامک ممکن نیست (خاموش، حالت آزمایشی، کلید/الگو نامعتبر یا پایان سقف روزانه)."""

    def __init__(self, code: str = 'NOT_CONFIGURED'):
        super().__init__(code)
        self.code = code


def validate_base(value: str) -> str:
    cleaned = str(value or '').strip().rstrip('/')
    parts = urlsplit(cleaned)
    if parts.scheme != 'https' or parts.hostname != 'api.kavenegar.com' or cleaned != BASE_URL:
        raise ValueError(BAD_BASE_MSG)
    return cleaned


def credentials(config) -> tuple[str, str]:
    """(کلید API، نام الگو) اگر هر دو ثبت و معتبر باشند؛ وگرنه ('', '')."""
    stored = get_secrets(config)
    api_key = str(stored.get('api_key') or '').strip()
    template = str(stored.get('template') or '').strip()
    if not API_KEY_RE.match(api_key) or not TEMPLATE_RE.match(template):
        return '', ''
    return api_key, template


def service_url(config) -> str:
    spec = registry.get(CODE)
    return base_url(config, spec) if spec is not None else BASE_URL


def mask_mobile(mobile: str) -> str:
    text = str(mobile or '').strip()
    return f'{text[:4]}***{text[-4:]}' if len(text) >= 8 else '***'


def record_call(
    mobile: str,
    outcome: str,
    error_code: str = '',
    started: float | None = None,
    kind: str = 'sms',
) -> None:
    """یک ردیف در سابقهٔ تماس‌های صفحهٔ سامانه‌ها: موبایل نیمه‌پوشیده و نتیجه؛ کلید و کد هرگز."""
    IntegrationCall.objects.create(
        provider=CODE,
        kind=str(kind or 'sms')[:30],
        value=mask_mobile(mobile),
        outcome=outcome,
        error_code=str(error_code or '')[:60],
        charged=outcome == 'success',
        duration_ms=int((time.monotonic() - started) * 1000) if started is not None else None,
        origin='form',
    )


def test_connection(config, save_result: bool = True) -> tuple[bool, str]:
    """فقط ماندهٔ اعتبار را می‌خواند؛ هیچ پیامکی نمی‌فرستد."""
    if config.fake_mode:
        ok, message = False, FAKE_MODE_MSG
    else:
        stored = get_secrets(config)
        api_key, _template = credentials(config)
        if not stored.get('api_key') or not stored.get('template'):
            ok, message = False, NO_VALUES_MSG
        elif not api_key:
            ok, message = False, BAD_VALUES_MSG
        else:
            try:
                url = validate_base(service_url(config))
                credit = KavenegarClient(api_key, client.get_transport(url)).remain_credit()
            except KavenegarError as exc:
                ok, message = False, f'کاوه‌نگار پاسخ نداد یا کلید را نپذیرفت ({exc.code})'
            except ValueError:
                ok, message = False, BAD_BASE_MSG
            else:
                ok, message = True, f'اتصال برقرار است؛ مانده‌ی اعتبار {credit:,} ریال'
    if not save_result:
        return ok, message
    config.last_test_at = timezone.now()
    config.last_test_ok = ok
    config.last_test_message = message[:300]
    config.save(update_fields=['last_test_at', 'last_test_ok', 'last_test_message', 'updated_at'])
    return ok, message


def send_lookup(
    mobile: str,
    token: str,
    *,
    template: str | None = None,
    kind: str = 'sms',
    transport=None,
) -> None:
    """
    ارسال پیامک الگویی با کاوه‌نگار پس از بررسی روشن‌بودن، حالت آزمایشی، کلید/الگو و سقف روزانه.
    در موفقیت و خطا یک ردیف در IntegrationCall ثبت می‌کند و خطاهای کاوه‌نگار را به شکل KavenegarError بالا می‌فرستد.
    """
    config = get_config(CODE)
    if not config.enabled:
        raise KavenegarNotConfigured('DISABLED')
    if config.fake_mode:
        raise KavenegarNotConfigured('FAKE_MODE')

    if template is None:
        api_key, chosen_template = credentials(config)
    else:
        stored = get_secrets(config)
        api_key = str(stored.get('api_key') or '').strip()
        chosen_template = str(template).strip()
        if not API_KEY_RE.match(api_key) or not TEMPLATE_RE.match(chosen_template):
            api_key, chosen_template = '', ''
    if not api_key or not chosen_template:
        raise KavenegarNotConfigured('NOT_CONFIGURED')

    if paid_today(CODE) >= config.daily_cap:
        raise KavenegarNotConfigured('DAILY_CAP')

    started = time.monotonic()
    try:
        active_transport = (
            transport if transport is not None else client.get_transport(validate_base(service_url(config)))
        )
        KavenegarClient(api_key, active_transport).lookup(mobile, chosen_template, token)
    except KavenegarError as exc:
        record_call(mobile, 'error', exc.code, started, kind=kind)
        raise
    except ValueError:
        record_call(mobile, 'error', 'CONFIG', started, kind=kind)
        raise KavenegarError('CONFIG') from None
    record_call(mobile, 'success', '', started, kind=kind)
