"""
فرستنده‌ی پیامک کد ورود مشترک. یک رابط با دو پیاده‌سازی:

- test (فقط با تنظیم صریح PORTAL_SMS_BACKEND=test): هیچ پیامکی نمی‌رود و کد همیشه PORTAL_SMS_TEST_CODE است
  (مثل کد ثابت شبیه‌ساز کاروران). کد هیچ‌جا چاپ یا ثبت نمی‌شود (قانون امنیتی: کد یک‌بارمصرف در هیچ لاگی
  نمی‌آید). روی سرور اصلی (DJANGO_ENV=production یا KARVAR_BACKEND=real) پذیرفته نمی‌شود.
- kavenegar: پیامک واقعی با verify/lookup کاوه‌نگار؛ کلید و نام الگو از PortalSmsAccount (پنل کارکنان، رمزدار).
  کد تصادفی ۶ رقمی است. هر خطای کاوه‌نگار SmsSendFailed می‌شود و کد خطا (بی‌محرمانه) روی حساب می‌ماند.
- بی‌تنظیم یا هر مقدار دیگر: ورود بسته است (۵۰۳)؛ هیچ پیش‌فرضی کد ثابت را باز نمی‌کند.
"""
import os
import secrets

from django.utils import timezone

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

    def __init__(self, account, api_key: str, transport=None):
        self.account = account
        self.api_key = api_key
        self.transport = transport

    def make_code(self) -> str:
        return random_code()

    def send_login_code(self, mobile: str, code: str) -> None:
        from .kavenegar import KavenegarClient, KavenegarError
        try:
            KavenegarClient(self.api_key, self.transport).lookup(mobile, self.account.template, code)
        except KavenegarError as exc:
            type(self.account).objects.filter(pk=self.account.pk).update(last_error_code=exc.code,
                                                                         last_error_at=timezone.now())
            raise SmsSendFailed(exc.code) from None


def sms_account():
    """تنها ردیف حساب پیامک (یا None)."""
    from .models import PortalSmsAccount
    return PortalSmsAccount.objects.filter(pk=1).first()


def decrypt_key(account) -> str:
    from energy.services import _decrypt
    return (_decrypt(account.api_key_encrypted) or '') if account and account.api_key_encrypted else ''


def encrypt_key(value: str) -> str:
    from energy.services import _encrypt
    return _encrypt(value)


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
        account = sms_account()
        if account is None or not account.is_active or not account.template:
            raise SmsNotConfigured('NO_SMS_ACCOUNT')
        api_key = decrypt_key(account)
        if not api_key:
            raise SmsNotConfigured('NO_SMS_ACCOUNT')
        return KavenegarSmsSender(account, api_key)
    raise SmsNotConfigured('NO_SMS_PROVIDER')
