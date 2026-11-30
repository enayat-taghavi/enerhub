import re as _re

# ─── سطح و نوع مدرک بایگانی (طرح Documents/Company_Archive/plan.md، ۴.۱ و ۴.۲) ───
DOC_LEVEL_COMPANY = 'company'
DOC_LEVEL_PROJECT = 'project'
DOC_LEVEL_SECTION = 'section'
DOC_LEVELS = (DOC_LEVEL_COMPANY, DOC_LEVEL_PROJECT, DOC_LEVEL_SECTION)
_CO = (DOC_LEVEL_COMPANY,)
_CO_PR = (DOC_LEVEL_COMPANY, DOC_LEVEL_PROJECT)
_PR_SE = (DOC_LEVEL_PROJECT, DOC_LEVEL_SECTION)

# نوع‌های ثابت: (کد، عنوان، سطح‌های مجاز، «انقضا دارد»). حذف نمی‌شوند؛ کد در ردیف‌های موجود ذخیره است.
BUILTIN_DOCUMENT_TYPES = (
    ('statute', 'اساسنامه شرکت', _CO, False),
    ('establishment_gazette', 'روزنامه رسمی تأسیس', _CO, False),
    ('changes_gazette', 'روزنامه رسمی آخرین تغییرات هیئت‌مدیره', _CO, False),
    ('auditors_gazette', 'روزنامه رسمی تمدید بازرسان', _CO, False),
    ('capital_gazette', 'روزنامه رسمی تغییرات سرمایه و آدرس', _CO, False),
    ('vat_certificate', 'گواهی ثبت‌نام ارزش افزوده', _CO, True),
    ('tax_clearance', 'مفاصاحساب مالیاتی / بیمه‌ای', _CO, True),
    ('commercial_card', 'کارت بازرگانی', _CO, True),
    ('contractor_qualification', 'گواهی رتبه‌بندی / صلاحیت پیمانکاری (ساجار)', _CO, True),
    ('labor_safety_certificate', 'گواهی صلاحیت ایمنی پیمانکاران (اداره کار)', _CO, True),
    ('operating_license', 'پروانه بهره‌برداری / جواز فعالیت', _CO, True),
    ('lease_contract', 'سند مالکیت / اجاره‌نامه رسمی', _CO, True),
    ('master_agreement', 'قرارداد مادر یا تفاهم‌نامه', _CO_PR, False),
    ('progress_statement', 'صورت وضعیت', _PR_SE, False),
    ('project_contract', 'قرارداد پروژه', _PR_SE, False),
    ('permit', 'مجوز', _PR_SE, True),
    ('drawing', 'نقشه', _PR_SE, False),
    ('minutes', 'صورت‌جلسه', _PR_SE, False),
    ('other', 'سایر مدارک و اسناد رسمی', DOC_LEVELS, False),
)
CUSTOM_DOCUMENT_TYPE = 'custom'
BUILTIN_DOCUMENT_TYPE_MAP = {code: (title, levels, has_expiry) for code, title, levels, has_expiry in BUILTIN_DOCUMENT_TYPES}

_TITLE_KEY_DROP = _re.compile(r'[\s‌‍‎‏ـ]+')


def archive_title_key(title):
    """نام یکسان‌شدهٔ نوع مدرک برای یافتن تکراری: ی و ک عربی، فاصله، نیم‌فاصله و کشیده (همان قاعدهٔ فرانت)."""
    text = str(title or '').replace('ي', 'ی').replace('ى', 'ی').replace('ك', 'ک')
    return _TITLE_KEY_DROP.sub('', text).lower()
