"""
فرستنده‌ی پیامک کد ورود مشترک. یک رابط با دو پیاده‌سازی:

- test (فقط با تنظیم صریح PORTAL_SMS_BACKEND=test): هیچ پیامکی نمی‌رود و کد همیشه PORTAL_SMS_TEST_CODE است
  (مثل کد ثابت شبیه‌ساز کاروران). کد هیچ‌جا چاپ یا ثبت نمی‌شود (قانون امنیتی: کد یک‌بارمصرف در هیچ لاگی
  نمی‌آید). روی سرور اصلی (DJANGO_ENV=production یا KARVAR_BACKEND=real) پذیرفته نمی‌شود.
- kavenegar: پیامک واقعی با verify/lookup کاوه‌نگار؛ کلید، نام الگو، روشن/خاموش و سقف روزانه از صفحه‌ی
  «سامانه‌های خارجی» (IntegrationConfig با کد kavenegar، رمزدار؛ integration.py). کد تصادفی ۶ رقمی است. هر ارسال
  یک ردیف در سابقه‌ی تماس‌ها می‌گیرد (موبایل نیمه‌پوشیده، بی‌کد) و هر خطای کاوه‌نگار SmsSendFailed می‌شود.
- بی‌تنظیم یا هر مقدار دیگر: ورود بسته است (۵۰۳)؛ هیچ پیش‌فرضی کد ثابت را باز نمی‌کند.
"""
import os
import secrets
import time

from energy import conf


class SmsNotConfigured(Exception):
    """ارسال پیامک ممکن نیست (پیکربندی ناقص یا فرستنده‌ی آزمایشی روی سرور اصلی)."""


class SmsSendFailed(Exception):
    """سرویس پیامک پیام را نپذیرفت؛ کد ساخته‌شده باطل می‌شود."""

    def __init__(self, code: str = 'SEND_FAILED'):
        super().__init__(code)
        self.code = code


CODE_DIGITS = 6


class TestSmsSender:
    name = 'test'

    def make_code(self) -> str:
        return str(conf.get('PORTAL_SMS_TEST_CODE'))

    def send_login_code(self, mobile: str, code: str) -> None:
        return None


def random_code() -> str:
    """کد تصادفی امن برای فرستنده‌ی واقعی."""
    return f'{secrets.randbelow(10 ** CODE_DIGITS):0{CODE_DIGITS}d}'


class KavenegarSmsSender:
    name = 'kavenegar'

    def __init__(self, api_key: str, template: str, base_url: str, transport=None):
        self.api_key = api_key
        self.template = template
        self.base_url = base_url
        self.transport = transport

    def make_code(self) -> str:
        return random_code()

    def send_login_code(self, mobile: str, code: str) -> None:
        from .integration import record_call
        from .kavenegar import KavenegarClient, KavenegarError, get_transport
        started = time.monotonic()
        try:
            transport = self.transport or get_transport(self.base_url)
            KavenegarClient(self.api_key, transport).lookup(mobile, self.template, code)
        except KavenegarError as exc:
            record_call(mobile, 'error', exc.code, started)
            raise SmsSendFailed(exc.code) from None
        except ValueError:
            # نشانی سرویس نامعتبر (مثلاً ردیف دست‌کاری‌شده): کد باطل می‌شود و پاسخ ۵۰۳ است، نه ۵۰۰
            record_call(mobile, 'error', 'CONFIG', started)
            raise SmsSendFailed('CONFIG') from None
        record_call(mobile, 'success', '', started)


def is_production() -> bool:
    return (os.environ.get('DJANGO_ENV') == 'production'
            or str(conf.get('KARVAR_BACKEND')).strip().lower() == 'real')


def login_code_sender():
    """بسته به‌طور پیش‌فرض: فقط PORTAL_SMS_BACKEND صریح فرستنده می‌دهد؛ test هرگز روی سرور اصلی."""
    backend = str(conf.get('PORTAL_SMS_BACKEND') or '').strip().lower()
    if backend == 'test':
        if is_production():
            raise SmsNotConfigured('TEST_SENDER_ON_PRODUCTION')
        return TestSmsSender()
    if backend == 'kavenegar':
        from integrations.limits import paid_today
        from .integration import CODE, credentials, kavenegar_config, service_url
        config = kavenegar_config()
        if not config.enabled or config.fake_mode:
            raise SmsNotConfigured('NO_SMS_ACCOUNT')
        api_key, template = credentials(config)
        if not api_key:
            raise SmsNotConfigured('NO_SMS_ACCOUNT')
        if paid_today(CODE) >= config.daily_cap:
            raise SmsNotConfigured('DAILY_CAP')
        return KavenegarSmsSender(api_key, template, service_url(config))
    raise SmsNotConfigured('NO_SMS_PROVIDER')
