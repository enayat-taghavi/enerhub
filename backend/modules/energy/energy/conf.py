"""
تنظیمات ماژول انرژی. هسته جایی برای تنظیمات ماژول ندارد و نباید settings.py هسته به خاطر ماژول عوض شود؛
پس هر مقدار اول از django.conf.settings (برای آزمون‌ها با override_settings)، بعد از متغیر محیطی
(backend/.env که settings.py هسته در os.environ بار می‌کند) و در آخر از پیش‌فرض همین‌جا خوانده می‌شود.
"""
import os

from django.conf import settings

DEFAULTS = {
    # simulator (پیش‌فرض) یا real؛ real فقط روی سرور اصلی
    'KARVAR_BACKEND': 'simulator',
    'KARVAR_BASE_URL': 'https://karvar.artadata.ir/api',
    # سقف سمت ما برای verify-otp و resend-otp (کاروران: ۵ در ثانیه از هر IP)
    'KARVAR_OUTBOUND_PER_SECOND': 4,
    # فاصله‌ی هم‌خوان‌سازی وضعیت درخواست‌ها با key-list (دقیقه)
    'KARVAR_SYNC_MINUTES': 15,
    # سقف ثبت (submit-key، هر کدام یک پیامک به مشترک) در ۲۴ ساعت برای هر کارمند و هر شرکت
    'KARVAR_DAILY_USER_CAP': 200,
    'KARVAR_DAILY_COMPANY_CAP': 2000,
    # پوشه‌ی خصوصی فایل‌های ورود فهرست هدف؛ خالی یعنی <پوشه‌ی بالای MEDIA_ROOT>/private_uploads/energy_imports.
    # هرگز زیر MEDIA_ROOT نباشد: مسیر /media/ هسته فایل را بدون ورود سرو می‌کند.
    'ENERGY_IMPORT_DIR': '',
    # پوشه‌ی خصوصی خروجی‌های اکسل فهرست هدف (خالی یعنی private_uploads/energy_exports)، با همان شرط
    'ENERGY_EXPORT_DIR': '',
    # نگهداری فایل خروجی (ساعت)؛ خروجی فقط رونوشت داده است و پس از آن برای حفظ حریم پاک می‌شود
    'ENERGY_EXPORT_KEEP_HOURS': 24,
    # فقط شبیه‌ساز
    'KARVAR_SIM_OTP': '12345',
    'KARVAR_SIM_PROVINCES': (5,),
    # ---- پرتال مشترکین (energy_portal)
    # خالی (پیش‌فرض) یعنی ورود پیامکی بسته است. test فقط با تنظیم صریح روی دستگاه آزمایشی: کد ثابت
    # PORTAL_SMS_TEST_CODE، هیچ پیامکی نمی‌رود و کد هیچ‌جا چاپ نمی‌شود؛ با DJANGO_ENV=production یا
    # KARVAR_BACKEND=real پذیرفته نمی‌شود. real در مرحله‌ی ه۵.
    'PORTAL_SMS_BACKEND': '',
    'PORTAL_SMS_TEST_CODE': '123456',
    'PORTAL_OTP_TTL_SECONDS': 120,
    'PORTAL_OTP_MAX_ATTEMPTS': 5,
    'PORTAL_OTP_RESEND_SECONDS': 120,
    # سقف کد ورود در ۲۴ ساعت: هر موبایل، هر IP (کاربران اینترنت همراه IP مشترک دارند) و کل پیامک‌ها (هزینه)
    'PORTAL_OTP_DAILY_PER_MOBILE': 10,
    'PORTAL_OTP_DAILY_PER_IP': 100,
    'PORTAL_OTP_DAILY_TOTAL': 3000,
    # اعتبار نشست مشترک (روز)؛ با هر استفاده تمدید می‌شود
    'PORTAL_SESSION_DAYS': 30,
    # کد شرکت کاروری که همه‌ی ثبت‌های پرتال به آن می‌رود (مرحله‌ی ه۳)؛ خالی یعنی ثبت از پرتال بسته است
    'ENERGY_PORTAL_COMPANY': '',
    # سقف ثبت اشتراک (submit-key، هر کدام یک پیامک کاروران) در ۲۴ ساعت برای هر حساب مشترک
    'PORTAL_SUBMIT_DAILY_PER_ACCOUNT': 5,
}


def get(name: str):
    if hasattr(settings, name):
        return getattr(settings, name)
    default = DEFAULTS[name]
    raw = os.environ.get(name)
    if raw is None or raw.strip() == '':
        return default
    raw = raw.strip()
    if isinstance(default, tuple):
        return tuple(int(part) for part in raw.split(',') if part.strip())
    if isinstance(default, int):
        try:
            return int(raw)
        except ValueError:
            return default
    return raw
