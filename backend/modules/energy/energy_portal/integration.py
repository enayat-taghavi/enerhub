"""
ثبت کاوه‌نگار در رجیستری «سامانه‌های خارجی» هسته (صفحه‌ی /app/operations/integrations، فقط مدیر کل).

- تنظیمات در ردیف IntegrationConfig با کد kavenegar است: روشن/خاموش، سقف روزانه‌ی کل پیامک‌های کد ورود و دو
  مقدار محرمانه (کلید API و نام الگو) که با رمزنگاری بخش سامانه‌ها ذخیره می‌شوند و هرگز به مرورگر یا لاگ نمی‌روند.
- نشانی سرویس ثابت است (فقط https://api.kavenegar.com/v1)؛ نشانی دیگری پذیرفته نمی‌شود تا کلید جای دیگری نرود.
- «آزمایش اتصال» فقط مانده‌ی اعتبار را می‌خواند؛ هیچ پیامکی فرستاده نمی‌شود.
- حالت آزمایشی پشتیبانی نمی‌شود: کد ثابت فقط با تنظیم صریح PORTAL_SMS_BACKEND=test و هرگز روی سرور اصلی است.
"""
import re
import time
from urllib.parse import urlsplit

from django.utils import timezone

from integrations.config import base_url, get_config, get_secrets
from integrations.models import IntegrationCall
from integrations.registry import ProviderSpec, get, register

CODE = 'kavenegar'
BASE_URL = 'https://api.kavenegar.com/v1'
TEMPLATE_RE = re.compile(r'^[A-Za-z0-9_-]{1,100}$')
API_KEY_RE = re.compile(r'^[A-Za-z0-9+/=_-]{16,200}$')

FAKE_MODE_MSG = 'حالت آزمایشی برای کاوه‌نگار پشتیبانی نمی‌شود؛ آن را خاموش کنید.'
BAD_VALUES_MSG = 'کلید API یا نام الگو درست نیست؛ هر دو را کامل و بی‌فاصله از پنل کاوه‌نگار کپی کنید.'
NO_VALUES_MSG = 'کلید API و نام الگو را وارد کنید.'


def validate_base(value: str) -> str:
    cleaned = str(value or '').strip().rstrip('/')
    parts = urlsplit(cleaned)
    if parts.scheme != 'https' or parts.hostname != 'api.kavenegar.com' or cleaned != BASE_URL:
        raise ValueError('آدرس کاوه‌نگار مجاز نیست')
    return cleaned


def credentials(config) -> tuple[str, str]:
    """(کلید، نام الگو) اگر هر دو ثبت و درست باشند؛ وگرنه ('', '')."""
    stored = get_secrets(config)
    api_key = str(stored.get('api_key') or '').strip()
    template = str(stored.get('template') or '').strip()
    if not API_KEY_RE.match(api_key) or not TEMPLATE_RE.match(template):
        return '', ''
    return api_key, template


def service_url(config) -> str:
    return base_url(config, get(CODE))


def mask_mobile(mobile: str) -> str:
    text = str(mobile or '')
    return f'{text[:4]}***{text[-4:]}' if len(text) >= 8 else '***'


def record_call(mobile: str, outcome: str, error_code: str = '', started: float | None = None) -> None:
    """یک ردیف در سابقه‌ی تماس‌های صفحه‌ی سامانه‌ها: موبایل نیمه‌پوشیده و نتیجه؛ کد ورود هرگز."""
    IntegrationCall.objects.create(
        provider=CODE, kind='login_code', value=mask_mobile(mobile), outcome=outcome,
        error_code=error_code[:60], charged=outcome == 'success',
        duration_ms=int((time.monotonic() - started) * 1000) if started is not None else None,
        origin='form',
    )


def test_connection(config, save_result: bool = True) -> tuple[bool, str]:
    from .kavenegar import KavenegarClient, KavenegarError, get_transport
    if config.fake_mode:
        ok, message = False, FAKE_MODE_MSG
    else:
        stored = get_secrets(config)
        api_key, template = credentials(config)
        if not stored.get('api_key') or not stored.get('template'):
            ok, message = False, NO_VALUES_MSG
        elif not api_key:
            ok, message = False, BAD_VALUES_MSG
        else:
            try:
                credit = KavenegarClient(api_key, get_transport(service_url(config))).remain_credit()
            except KavenegarError as exc:
                ok, message = False, f'کاوه‌نگار پاسخ نداد یا کلید را نپذیرفت ({exc.code})'
            except ValueError:
                ok, message = False, 'آدرس کاوه‌نگار مجاز نیست'
            else:
                ok, message = True, f'اتصال برقرار است؛ مانده‌ی اعتبار {credit:,} ریال'
    if not save_result:
        return ok, message
    config.last_test_at = timezone.now()
    config.last_test_ok = ok
    config.last_test_message = message[:300]
    config.save(update_fields=['last_test_at', 'last_test_ok', 'last_test_message', 'updated_at'])
    return ok, message


SPEC = ProviderSpec(
    code=CODE,
    label_fa='کاوه‌نگار',
    description_fa='پیامک کد ورود مشترکان به پرتال',
    base_labels={'ir': 'ایران'},
    default_bases={'ir': BASE_URL},
    validate_base=validate_base,
    secret_fields=(('api_key', 'کلید API'), ('template', 'نام الگوی پیامک')),
    test_connection=test_connection,
)


def kavenegar_config():
    return get_config(CODE)


register(SPEC)
