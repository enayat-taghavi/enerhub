"""
یکسان‌سازی ورودی‌های وب‌سرویس کاروران (راهنمای ۱.۰.۷، بند ۵-۲ و پیوست الف).

این توابع هم پیش از فرستادن به کاروران و هم در شبیه‌ساز به کار می‌روند تا هر دو یک قاعده داشته باشند.
"""
import re

# ارقام فارسی و عربی به انگلیسی
_DIGIT_MAP = str.maketrans('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')

# پیوست الف — کد استان از ابتدای شماره اشتراک
PROVINCES = {
    1: 'خوزستان', 2: 'اصفهان', 3: 'تهران', 4: 'خراسان رضوی', 5: 'فارس', 6: 'کرمان',
    7: 'همدان', 8: 'آذربایجان شرقی', 9: 'مازندران', 10: 'گیلان', 12: 'مرکزی',
    13: 'چهارمحال و بختیاری', 14: 'یزد', 15: 'قم', 16: 'کهگیلویه و بویراحمد',
    17: 'سمنان', 18: 'قزوین', 19: 'زنجان', 20: 'کردستان', 21: 'لرستان',
    22: 'آذربایجان غربی', 23: 'اردبیل', 24: 'کرمانشاه', 25: 'گلستان', 34: 'البرز',
    35: 'ایلام', 37: 'خراسان شمالی', 38: 'خراسان جنوبی', 39: 'بوشهر',
    40: 'سیستان و بلوچستان', 41: 'هرمزگان',
}

_MOBILE_RE = re.compile(r'^(?:\+98|0098|98|0)?(9\d{9})$')


def to_latin_digits(value) -> str:
    """رقم فارسی و عربی را انگلیسی و فاصله‌های دو طرف را حذف می‌کند."""
    return str(value if value is not None else '').translate(_DIGIT_MAP).strip()


# ي ى ك عربی به ی و ک فارسی؛ نشانه‌های جهت (RLM، LRM) حذف
_ARABIC_LETTERS = str.maketrans({0x064A: 0x06CC, 0x0649: 0x06CC, 0x0643: 0x06A9, 0x200F: None, 0x200E: None})
_SPACES_RE = re.compile(r'\s+')


def normalize_text(value) -> str:
    """متن یکسان‌شده: «ي/ك» عربی به فارسی، رقم انگلیسی، فاصله‌های تکراری یکی و دو طرف حذف."""
    if value is None:
        return ''
    text = str(value).translate(_ARABIC_LETTERS).translate(_DIGIT_MAP)
    return _SPACES_RE.sub(' ', text).strip()


def normalize_keyno(value) -> str:
    """
    شماره اشتراک یکسان‌شده: رقم انگلیسی بدون صفرهای ابتدایی.
    ورودی خالی رشته‌ی خالی برمی‌گرداند؛ ورودی غیرعددی ValueError می‌دهد.
    """
    text = to_latin_digits(value)
    if not text:
        return ''
    if not text.isdigit():
        raise ValueError('INVALID_KEYNO')
    return text.lstrip('0')


def province_code(keyno: str):
    """کد استان شماره اشتراک یکسان‌شده: در شماره‌ی ده‌رقمی رقم اول و در بقیه دو رقم اول؛ نامعتبر None."""
    if not keyno or not keyno.isdigit():
        return None
    code = int(keyno[0]) if len(keyno) == 10 else int(keyno[:2])
    return code if code in PROVINCES else None


def province_name(keyno: str) -> str:
    code = province_code(keyno)
    return PROVINCES.get(code, '') if code is not None else ''


def normalize_mobile(value) -> str:
    """
    موبایل یکسان‌شده به قالب 09xxxxxxxxx. قالب‌های 9xxxxxxxxx، 989xxxxxxxxx و +989xxxxxxxxx و رقم فارسی پذیرفته
    می‌شود. ورودی خالی رشته‌ی خالی برمی‌گرداند؛ قالب نامعتبر ValueError می‌دهد.
    """
    text = re.sub(r'[\s\-]', '', to_latin_digits(value))
    if not text:
        return ''
    match = _MOBILE_RE.match(text)
    if not match:
        raise ValueError('INVALID_MOBILE_FORMAT')
    return '0' + match.group(1)


def normalize_otp(value) -> str:
    """کد تأیید با رقم انگلیسی؛ غیرعددی ValueError می‌دهد."""
    text = to_latin_digits(value)
    if not text.isdigit():
        raise ValueError('INVALID_OTP_FORMAT')
    return text
