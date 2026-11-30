"""
فرستنده‌ی پیامک کد ورود مشترک. یک رابط با دو پیاده‌سازی:

- test (فقط با تنظیم صریح PORTAL_SMS_BACKEND=test): هیچ پیامکی نمی‌رود و کد همیشه PORTAL_SMS_TEST_CODE است
  (مثل کد ثابت شبیه‌ساز کاروران). کد هیچ‌جا چاپ یا ثبت نمی‌شود (قانون امنیتی: کد یک‌بارمصرف در هیچ لاگی
  نمی‌آید). روی سرور اصلی (DJANGO_ENV=production یا KARVAR_BACKEND=real) پذیرفته نمی‌شود.
- kavenegar: پیامک واقعی با کاوه‌نگار مشترک هسته (integrations.providers.kavenegar)؛ کلید، نام الگو،
  روشن/خاموش و سقف روزانه از صفحه‌ی «سامانه‌های خارجی» (IntegrationConfig با کد kavenegar، رمزدار). کد تصادفی
  ۶ رقمی است. هر ارسال یک ردیف در سابقه‌ی تماس‌ها می‌گیرد (موبایل نیمه‌پوشیده، بی‌کد) و هر خطای کاوه‌نگار
  SmsSendFailed می‌شود.
- بی‌تنظیم یا هر مقدار دیگر: ورود بسته است (۵۰۳)؛ هیچ پیش‌فرضی کد ثابت را باز نمی‌کند.
"""
import os
import secrets

from energy import conf

# نوع ردیف سابقه‌ی تماس‌های کاوه‌نگار برای کد ورود مشترک
LOGIN_CODE_KIND = 'login_code'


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
    """ارسال با کاوه‌نگار مشترک هسته (integrations.providers.kavenegar)؛ کلید و الگو همان‌جا خوانده می‌شوند."""
    name = 'kavenegar'

    def make_code(self) -> str:
        return random_code()

    def send_login_code(self, mobile: str, code: str) -> None:
        from integrations.providers.kavenegar.client import KavenegarError
        from integrations.providers.kavenegar.services import KavenegarNotConfigured, send_lookup
        try:
            # هسته هر ارسال را با موبایل نیمه‌پوشیده و بی‌کد در سابقه‌ی تماس‌ها ثبت می‌کند؛ نشانی نامعتبر
            # (ردیف دست‌کاری‌شده) هم KavenegarError('CONFIG') است: کد باطل می‌شود و پاسخ ۵۰۳ است، نه ۵۰۰
            send_lookup(mobile, code, kind=LOGIN_CODE_KIND)
        except (KavenegarError, KavenegarNotConfigured) as exc:
            raise SmsSendFailed(exc.code) from None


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
        # پیش از ساختن کد: اگر ارسال ممکن نیست، ورود بسته است (۵۰۳) و کدی ساخته نمی‌شود
        from integrations.config import get_config
        from integrations.limits import paid_today
        from integrations.providers.kavenegar.services import CODE, credentials
        config = get_config(CODE)
        if not config.enabled or config.fake_mode:
            raise SmsNotConfigured('NO_SMS_ACCOUNT')
        api_key, _template = credentials(config)
        if not api_key:
            raise SmsNotConfigured('NO_SMS_ACCOUNT')
        if paid_today(CODE) >= config.daily_cap:
            raise SmsNotConfigured('DAILY_CAP')
        return KavenegarSmsSender()
    raise SmsNotConfigured('NO_SMS_PROVIDER')
