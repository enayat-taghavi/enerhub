"""
کدهای خطای وب‌سرویس کاروران (راهنمای ۱.۰.۷) و پیام فارسی هر کد برای کارمند و مشترک.

منطق برنامه بر پایه‌ی کد خطا و کد HTTP است، نه متن پیام کاروران (بند ۴ راهنما). پیام‌ها همین‌جا یک بار نوشته
می‌شوند تا پنل کارکنان و پرتال مشترکین یک متن ببینند.
"""

# کد خطا → پیام فارسی
ERROR_MESSAGES = {
    # مشترک همه‌ی متدهای دارای توکن
    'TOKEN_MISSING': 'اتصال به سامانه‌ی کاروران برقرار نشد (توکن ارسال نشد).',
    'UNAUTHORIZED': 'نشست سامانه‌ی کاروران منقضی شده است؛ دوباره تلاش کنید.',
    # ورود
    'INVALID_CREDENTIALS': 'نام کاربری یا رمز حساب کاروران اشتباه است.',
    # ثبت اولیه
    'KEYNO_REQUIRED': 'شماره اشتراک را وارد کنید.',
    'INVALID_KEYNO': 'شماره اشتراک فقط باید رقم باشد.',
    'INVALID_MOBILE_FORMAT': 'قالب شماره موبایل درست نیست.',
    'INVALID_PROVINCE_CODE': 'کد استان در شماره اشتراک معتبر نیست.',
    'PROVINCE_DENIED': 'شرکت مجوز فعالیت در استان این اشتراک را ندارد.',
    'PENDING_REQUEST_EXISTS': 'برای این اشتراک درخواست در انتظار تأیید (کمتر از سه روز) وجود دارد.',
    'SUBSCRIPTION_NOT_FOUND': 'این اشتراک در سامانه‌ی شرکت گاز پیدا نشد.',
    'MOBILE_MISMATCH': 'این شماره موبایل برای این اشتراک در شرکت گاز ثبت نشده است.',
    'NO_MOBILE_REGISTERED': 'برای این اشتراک هیچ شماره موبایلی در شرکت گاز ثبت نشده است.',
    'UPSTREAM_API_ERROR': 'سامانه‌ی شرکت گاز پاسخ نداد؛ کمی بعد دوباره تلاش کنید.',
    'SMS_SEND_FAILED': 'پیامک کد تأیید فرستاده نشد؛ می‌توانید همین حالا دوباره تلاش کنید.',
    # تأیید کد
    'MISSING_PARAMETERS': 'شماره اشتراک یا کد تأیید وارد نشده است.',
    'INVALID_OTP_FORMAT': 'کد تأیید فقط باید رقم باشد.',
    'INVALID_OTP': 'کد تأیید اشتباه است.',
    'OTP_EXPIRED': 'بیش از سه روز از ثبت درخواست گذشته است؛ اشتراک را دوباره ثبت کنید.',
    'MAX_ATTEMPTS_EXCEEDED': 'سقف پنج بار کد اشتباه پر شد و درخواست باطل شد؛ اشتراک را دوباره ثبت کنید.',
    'REQUEST_NOT_FOUND': 'درخواست در انتظار تأییدی از طرف این شرکت برای این اشتراک وجود ندارد.',
    'REQUEST_STATE_CHANGED': 'وضعیت درخواست هم‌زمان تغییر کرد؛ دوباره تلاش کنید.',
    'RATE_LIMIT_EXCEEDED': 'درخواست‌ها بیش از حد مجاز است؛ چند لحظه بعد دوباره تلاش کنید.',
    # ارسال دوباره
    'RESEND_TOO_SOON': 'هنوز نمی‌توان کد را دوباره فرستاد؛ کمی صبر کنید.',
    'RESEND_LIMIT_EXCEEDED': 'سقف پنج پیامک برای این درخواست پر شده است.',
    # فهرست
    'INVALID_STATUS': 'فیلتر وضعیت معتبر نیست.',
    'NOT_FOUND': 'نشانی متد سامانه‌ی کاروران پیدا نشد.',
    # خطاهای سمت ما (در راهنما نیست)
    'NETWORK_ERROR': 'ارتباط با سامانه‌ی کاروران برقرار نشد؛ کمی بعد دوباره تلاش کنید.',
    'BAD_RESPONSE': 'پاسخ سامانه‌ی کاروران قابل خواندن نبود.',
    'NOT_CONFIGURED': 'حساب کاروران این شرکت هنوز ثبت نشده است.',
    'DAILY_LIMIT_EXCEEDED': 'سقف روزانه‌ی ثبت اشتراک پر شده است؛ فردا دوباره تلاش کنید.',
}


def _bounded_int(value, upper=100000):
    """عدد صحیح محدود از پاسخ بیرونی؛ هر چیز دیگر None."""
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if 0 <= number <= upper else None

# ALREADY_ACTIVE دو معنا دارد: ۴۰۹ یعنی همین شرکت قبلاً فعال کرده، ۴۰۳ یعنی شرکت کارور دیگر.
ALREADY_ACTIVE_OURS = 'این اشتراک قبلاً توسط همین شرکت تأیید و فعال شده است.'
ALREADY_ACTIVE_OTHER = 'این اشتراک قبلاً توسط شرکت کارور دیگری فعال شده است.'

# خطاهایی که درخواست ثبت را در سمت کاروران پایان‌یافته نشان می‌دهند
TERMINAL_VERIFY_ERRORS = frozenset({'OTP_EXPIRED', 'MAX_ATTEMPTS_EXCEEDED'})

# خطاهای موقت که تکرار همان درخواست کمی بعد بی‌خطر است
RETRYABLE_ERRORS = frozenset({
    'UPSTREAM_API_ERROR', 'SMS_SEND_FAILED', 'REQUEST_STATE_CHANGED', 'RATE_LIMIT_EXCEEDED',
    'NETWORK_ERROR', 'UNAUTHORIZED',
})


def message_for(code: str, http_status: int = 0, remaining_attempts=None, retry_after=None) -> str:
    """پیام فارسی یک کد خطا، با فرصت باقی‌مانده یا زمان انتظار اگر داده شده باشد."""
    if code == 'ALREADY_ACTIVE':
        return ALREADY_ACTIVE_OTHER if http_status == 403 else ALREADY_ACTIVE_OURS
    text = ERROR_MESSAGES.get(code, 'سامانه‌ی کاروران خطای ناشناخته داد.')
    if code == 'INVALID_OTP' and remaining_attempts is not None:
        text = f'{text} {remaining_attempts} فرصت دیگر باقی است.'
    if code == 'RESEND_TOO_SOON' and retry_after:
        text = f'{text} ({retry_after} ثانیه‌ی دیگر)'
    return text


class KarvarError(Exception):
    """خطای وب‌سرویس کاروران با کد ماشینی، کد HTTP و پیام فارسی. هیچ رمز، توکن یا کد تأییدی در آن نیست."""

    def __init__(self, code: str, http_status: int = 0, remaining_attempts=None, retry_after=None):
        # کد ناشناخته‌ی پاسخ بیرونی به BAD_RESPONSE تبدیل می‌شود تا به مرورگر و جدول لاگ چیز ناشناخته نرسد
        known = isinstance(code, str) and (code in ERROR_MESSAGES or code == 'ALREADY_ACTIVE')
        self.code = code if known else 'BAD_RESPONSE'
        self.http_status = _bounded_int(http_status, 999) or 0
        self.remaining_attempts = _bounded_int(remaining_attempts, 5) if remaining_attempts is not None else None
        self.retry_after = _bounded_int(retry_after, 86400) if retry_after is not None else None
        code, remaining_attempts, retry_after = self.code, self.remaining_attempts, self.retry_after
        self.message = message_for(code, self.http_status, remaining_attempts, retry_after)
        super().__init__(f'{code} ({http_status})')

    @property
    def retryable(self) -> bool:
        return self.code in RETRYABLE_ERRORS

    def as_dict(self) -> dict:
        data = {'error': self.code, 'message': self.message}
        if self.remaining_attempts is not None:
            data['remaining_attempts'] = self.remaining_attempts
        if self.retry_after is not None:
            data['retry_after'] = self.retry_after
        return data
