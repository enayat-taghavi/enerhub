"""
فرستنده‌ی پیامک کد ورود مشترک. یک رابط با دو پیاده‌سازی:

- test (فقط با تنظیم صریح PORTAL_SMS_BACKEND=test): هیچ پیامکی نمی‌رود و کد همیشه PORTAL_SMS_TEST_CODE است
  (مثل کد ثابت شبیه‌ساز کاروران). کد هیچ‌جا چاپ یا ثبت نمی‌شود (قانون امنیتی: کد یک‌بارمصرف در هیچ لاگی
  نمی‌آید). روی سرور اصلی (DJANGO_ENV=production یا KARVAR_BACKEND=real) پذیرفته نمی‌شود.
- real: پس از انتخاب پنل پیامک در مرحله‌ی ه۵ ساخته می‌شود؛ تا آن زمان «پیکربندی نشده» است.
- بی‌تنظیم: ورود بسته است (۵۰۳)؛ هیچ پیش‌فرضی کد ثابت را باز نمی‌کند.
"""
import os
import secrets

from energy import conf


class SmsNotConfigured(Exception):
    """ارسال پیامک ممکن نیست (پیکربندی ناقص یا فرستنده‌ی آزمایشی روی سرور اصلی)."""


class SmsSendFailed(Exception):
    """سرویس پیامک پیام را نپذیرفت؛ کد ساخته‌شده باطل می‌شود."""


CODE_DIGITS = 6


class TestSmsSender:
    name = 'test'

    def make_code(self) -> str:
        return str(conf.get('PORTAL_SMS_TEST_CODE'))

    def send_login_code(self, mobile: str, code: str) -> None:
        return None


def random_code() -> str:
    """کد تصادفی برای فرستنده‌ی واقعی (ه۵)."""
    return f'{secrets.randbelow(10 ** CODE_DIGITS):0{CODE_DIGITS}d}'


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
    raise SmsNotConfigured('NO_SMS_PROVIDER')
