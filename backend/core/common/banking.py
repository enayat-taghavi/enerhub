"""
هستهٔ بانکی مشترک (تنها منبع): فهرست بانک‌ها با کد شبا، پیش‌شمارهٔ کارت و شناسهٔ جیبیت؛ سنجش و ساختن شبا،
سنجش کارت، و قاعده‌های ناسازگاری شبا، حساب، کارت و جواب استعلام با متن پیام‌ها.

- حسابداری (`personnel.sheba_utils`، `personnel.card_utils`) و استعلام (`integrations.providers.jibit`)
  فقط از همین می‌خوانند؛ کد تکراری ممنوع است.
- جدول برنامهٔ کاربر (`frontend/src/app/core/utils/bank-table.generated.ts`) با
  `scripts/gen_bank_table.py` از همین ساخته می‌شود و نگهبان ۶۳ ناهمخوانی را می‌گیرد.
- قاعده‌های ناسازگاری در برنامهٔ کاربر هم هست (هشدار فوری)؛ هر دو روی نمونه‌های مشترک
  `core/common/bank_checks_cases.json` آزموده می‌شوند تا یکسان بمانند.
"""
import re
from typing import Dict, Optional, Tuple

# ─── فهرست بانک‌ها (تنها منبع) ─────────────────────────────────────────────────
# کد سه‌رقمی شبا، نام کامل، نام کوتاه، نشان، پیش‌شماره‌های شش‌رقمی کارت شتاب، شناسهٔ جیبیت.
# ملل ۰۷۵ و نور ۰۸۰ (جدول کارت و جیبیت)؛ جدول پیشین صفحه ملل را ۰۵۱ و نور را ۰۷۵ داشت که نادرست بود.
BANKS = (
    {'code': '010', 'name': 'بانک مرکزی جمهوری اسلامی ایران', 'short_name': 'مرکزی', 'icon': '🏛️', 'bins': ('636795',), 'jibit': 'MARKAZI'},
    {'code': '011', 'name': 'بانک صنعت و معدن', 'short_name': 'صنعت و معدن', 'icon': '🏭', 'bins': ('627961',), 'jibit': 'SANAT_VA_MADAN'},
    {'code': '012', 'name': 'بانک ملت', 'short_name': 'ملت', 'icon': '🔴', 'bins': ('610433', '991975'), 'jibit': 'MELLAT'},
    {'code': '013', 'name': 'بانک رفاه کارگران', 'short_name': 'رفاه', 'icon': '🔵', 'bins': ('589463',), 'jibit': 'REFAH'},
    {'code': '014', 'name': 'بانک مسکن', 'short_name': 'مسکن', 'icon': '🏠', 'bins': ('628023',), 'jibit': 'MASKAN'},
    # سپه و کارت‌های قدیمی بانک‌های ادغام‌شده در آن (انصار، حکمت، قوامین، کوثر، مهر اقتصاد)
    {'code': '015', 'name': 'بانک سپه', 'short_name': 'سپه', 'icon': '⭐', 'bins': ('589210', '627381', '636949', '639599', '505801', '639370'), 'jibit': 'SEPAH'},
    {'code': '016', 'name': 'بانک کشاورزی', 'short_name': 'کشاورزی', 'icon': '🌾', 'bins': ('603770', '639217'), 'jibit': 'KESHAVARZI'},
    {'code': '017', 'name': 'بانک ملی ایران', 'short_name': 'ملی', 'icon': '🦁', 'bins': ('603799',), 'jibit': 'MELLI'},
    {'code': '018', 'name': 'بانک تجارت', 'short_name': 'تجارت', 'icon': '🔷', 'bins': ('627353', '585983'), 'jibit': 'TEJARAT'},
    {'code': '019', 'name': 'بانک صادرات ایران', 'short_name': 'صادرات', 'icon': '💎', 'bins': ('603769',), 'jibit': 'SADERAT'},
    {'code': '020', 'name': 'بانک توسعه صادرات ایران', 'short_name': 'توسعه صادرات', 'icon': '🚢', 'bins': ('627648', '207177'), 'jibit': 'TOSEAH_SADERAT'},
    {'code': '021', 'name': 'پست بانک ایران', 'short_name': 'پست بانک', 'icon': '📮', 'bins': ('627760',), 'jibit': 'POST'},
    {'code': '022', 'name': 'بانک توسعه تعاون', 'short_name': 'توسعه تعاون', 'icon': '🤝', 'bins': ('502908',), 'jibit': 'TOSEAH_TAAVON'},
    {'code': '053', 'name': 'بانک کارآفرین', 'short_name': 'کارآفرین', 'icon': '💼', 'bins': ('627488', '502910'), 'jibit': 'KARAFARIN'},
    {'code': '054', 'name': 'بانک پارسیان', 'short_name': 'پارسیان', 'icon': '🌸', 'bins': ('622106', '639194', '627884'), 'jibit': 'PARSIAN'},
    {'code': '055', 'name': 'بانک اقتصاد نوین', 'short_name': 'اقتصاد نوین', 'icon': '🌐', 'bins': ('627412',), 'jibit': 'EGHTESAD_NOVIN'},
    {'code': '056', 'name': 'بانک سامان', 'short_name': 'سامان', 'icon': '🌊', 'bins': ('621986',), 'jibit': 'SAMAN'},
    {'code': '057', 'name': 'بانک پاسارگاد', 'short_name': 'پاسارگاد', 'icon': '🏛️', 'bins': ('502229', '639347'), 'jibit': 'PASARGAD'},
    {'code': '058', 'name': 'بانک سرمایه', 'short_name': 'سرمایه', 'icon': '📊', 'bins': ('639607',), 'jibit': 'SARMAYEH'},
    {'code': '059', 'name': 'بانک سینا', 'short_name': 'سینا', 'icon': '💠', 'bins': ('639346',), 'jibit': 'SINA'},
    {'code': '060', 'name': 'بانک قرض‌الحسنه مهر ایران', 'short_name': 'مهر ایران', 'icon': '☀️', 'bins': ('606373',), 'jibit': 'MEHR_IRAN'},
    {'code': '061', 'name': 'بانک شهر', 'short_name': 'شهر', 'icon': '🏙️', 'bins': ('502806', '504706'), 'jibit': 'SHAHR'},
    {'code': '062', 'name': 'بانک آینده', 'short_name': 'آینده', 'icon': '🔮', 'bins': ('636214',), 'jibit': 'AYANDEH'},
    {'code': '063', 'name': 'بانک انصار (ادغام در سپه)', 'short_name': 'انصار', 'icon': '⭐', 'bins': (), 'jibit': None},
    {'code': '064', 'name': 'بانک گردشگری', 'short_name': 'گردشگری', 'icon': '🧭', 'bins': ('505416',), 'jibit': 'GARDESHGARI'},
    {'code': '065', 'name': 'بانک حکمت ایرانیان (ادغام در سپه)', 'short_name': 'حکمت', 'icon': '⭐', 'bins': (), 'jibit': None},
    {'code': '066', 'name': 'بانک دی', 'short_name': 'دی', 'icon': '🦅', 'bins': ('502938',), 'jibit': None},
    {'code': '069', 'name': 'بانک ایران زمین', 'short_name': 'ایران زمین', 'icon': '🌍', 'bins': ('505785',), 'jibit': 'IRANZAMIN'},
    {'code': '070', 'name': 'بانک قرض‌الحسنه رسالت', 'short_name': 'رسالت', 'icon': '🌿', 'bins': ('504172',), 'jibit': 'RESALAT'},
    {'code': '075', 'name': 'موسسه اعتباری ملل', 'short_name': 'ملل', 'icon': '🏢', 'bins': ('606256',), 'jibit': 'MELAL'},
    {'code': '078', 'name': 'بانک خاورمیانه', 'short_name': 'خاورمیانه', 'icon': '🗺️', 'bins': ('585947',), 'jibit': 'KHAVARMIANEH'},
    {'code': '080', 'name': 'موسسه اعتباری نور', 'short_name': 'نور', 'icon': '💡', 'bins': ('507677',), 'jibit': 'NOOR'},
    {'code': '095', 'name': 'بانک ایران و ونزوئلا', 'short_name': 'ایران و ونزوئلا', 'icon': '🏦', 'bins': (), 'jibit': 'IRAN_VENEZUELA'},
)

BANKS_BY_CODE: Dict[str, dict] = {b['code']: b for b in BANKS}
BIN_TO_BANK_CODE: Dict[str, str] = {bin_: b['code'] for b in BANKS for bin_ in b['bins']}
JIBIT_TO_BANK: Dict[str, dict] = {b['jibit']: b for b in BANKS if b['jibit']}

CARD_LENGTH = 16
SHEBA_DIGITS = 24

_PERSIAN_ARABIC_DIGITS = str.maketrans('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')


def _latin_digits(value) -> str:
    return str(value or '').translate(_PERSIAN_ARABIC_DIGITS)


# ─── شبا ──────────────────────────────────────────────────────────────────────

def extract_sheba_digits(raw_input) -> str:
    """فقط ارقام (فارسی/عربی → لاتین) از هر متن، حداکثر ۲۴ رقم."""
    if not raw_input:
        return ""
    return re.sub(r'\D', '', _latin_digits(raw_input))[:SHEBA_DIGITS]


def extract_account_number_from_sheba(raw_sheba) -> str:
    """شماره حساب درون شبا (صفرهای زائد چپ حذف)."""
    digits = extract_sheba_digits(raw_sheba)
    if len(digits) <= 6:
        return ""
    raw_account = digits[6:]
    trimmed = raw_account.lstrip('0')
    return trimmed or raw_account


def get_bank_by_name(bank_name) -> Optional[Tuple[str, dict]]:
    """(کد، بانک) از نام کامل، نام کوتاه یا کد؛ وگرنه None."""
    if not bank_name:
        return None
    name_clean = str(bank_name).strip()
    for bank in BANKS:
        if bank['name'] == name_clean or bank['short_name'] == name_clean or bank['code'] == name_clean:
            return bank['code'], bank
    for bank in BANKS:
        if name_clean in bank['name'] or bank['name'] in name_clean:
            return bank['code'], bank
    return None


def validate_account_number(account_number) -> Tuple[bool, Optional[str], str]:
    """خروجی: (درست است؟، پیام خطا، شماره حساب پیراسته)."""
    if not account_number or not str(account_number).strip():
        return False, "شماره حساب نمی‌تواند خالی باشد.", ""
    clean_digits = re.sub(r'\D', '', _latin_digits(account_number))
    if not clean_digits:
        return False, "شماره حساب فاقد هرگونه رقم عددی است.", ""
    if re.match(r'^0+$', clean_digits):
        return False, "شماره حساب نمی‌تواند صفر یا تماماً صفر باشد.", clean_digits
    if len(clean_digits) < 4:
        return False, f"طول شماره حساب ناقص است ({len(clean_digits)} از حداقل ۴ رقم).", clean_digits
    if len(clean_digits) > 18:
        return False, "طول شماره حساب بیشتر از سقف مجاز بانکی (۱۸ رقم) است.", clean_digits
    return True, None, clean_digits


def generate_sheba_from_account(bank_identifier, account_number, account_type: str = "0") -> str:
    """شبای رسمی (ISO 7064 Mod 97-10) از بانک (نام یا کد) و شماره حساب؛ ورودی نادرست → ''."""
    if not bank_identifier or not account_number:
        return ""
    is_valid, _, clean_acc = validate_account_number(account_number)
    if not is_valid:
        return ""
    if bank_identifier in BANKS_BY_CODE:
        bank_code = bank_identifier
    else:
        found = get_bank_by_name(bank_identifier)
        bank_code = found[0] if found else None
    if not bank_code:
        return ""
    bban = f"{bank_code}{account_type or '0'}{clean_acc.zfill(18)}"
    check_digits = str(98 - int(f"{bban}182700") % 97).zfill(2)
    return f"IR{check_digits}{bban}"


def clean_sheba(raw_sheba) -> str:
    """«IR» و ارقام (بی سنجش طول)."""
    if not raw_sheba:
        return ""
    digits = extract_sheba_digits(raw_sheba)
    return "IR" + digits if digits else ""


def normalize_sheba(raw_sheba) -> str:
    """شکل ذخیره: «IR» و ۲۴ رقم لاتین؛ ورودی بی ۲۴ رقم فقط پیراسته می‌شود تا validate_sheba خطای درست بدهد."""
    if not raw_sheba:
        return ""
    digits = extract_sheba_digits(raw_sheba)
    if len(digits) == SHEBA_DIGITS:
        return "IR" + digits
    return str(raw_sheba).strip().upper()


def bank_code_from_sheba(raw_sheba) -> Optional[str]:
    digits = extract_sheba_digits(raw_sheba)
    return digits[2:5] if len(digits) >= 5 else None


def get_bank_from_sheba(raw_sheba) -> Optional[dict]:
    code = bank_code_from_sheba(raw_sheba)
    return BANKS_BY_CODE.get(code) if code else None


def iban_checksum_ok(iban: str) -> bool:
    """رقم کنترل ISO 13616 برای هر IBAN (حروف و رقم)."""
    try:
        rearranged = iban[4:] + iban[:4]
        return int(''.join(str(int(ch, 36)) for ch in rearranged)) % 97 == 1
    except ValueError:
        return False


def validate_sheba(raw_sheba) -> Tuple[bool, Optional[str], Optional[dict]]:
    """خروجی: (درست است؟، پیام خطا، بانک)."""
    if not raw_sheba or not str(raw_sheba).strip():
        return False, "شماره شبا نمی‌تواند خالی باشد.", None
    digits = extract_sheba_digits(raw_sheba)
    bank_info = get_bank_from_sheba(digits)
    if len(digits) == 0:
        return False, "شماره شبا فاقد هرگونه رقم عددی است.", None
    if len(digits) < SHEBA_DIGITS:
        return False, f"طول ارقام شبا ناقص است ({len(digits)} از ۲۴ رقم).", bank_info
    check_digits = digits[:2]
    if check_digits in ('00', '01', '99'):
        return False, "ارقام کنترلی شبا نامعتبر است.", bank_info
    account_part = extract_account_number_from_sheba(digits)
    if not account_part or re.match(r'^0+$', account_part):
        return False, "شماره حساب مندرج در شبا نامعتبر (صفر) است.", bank_info
    if int(digits[2:] + "1827" + check_digits) % 97 != 1:
        return False, "کد کنترلی شبا نامعتبر است (خطای محاسباتی Mod 97).", bank_info
    return True, None, bank_info


# ─── کارت ─────────────────────────────────────────────────────────────────────

def clean_card(raw) -> str:
    """فقط رقم (فارسی/عربی → لاتین)."""
    if raw is None:
        return ''
    return re.sub(r'\D', '', _latin_digits(raw))


def luhn_valid(digits: str) -> bool:
    if not digits or not digits.isdigit():
        return False
    total = 0
    for i, ch in enumerate(reversed(digits)):
        n = int(ch)
        if i % 2:
            n *= 2
            if n > 9:
                n -= 9
        total += n
    return total % 10 == 0


def is_valid_card(raw) -> bool:
    digits = clean_card(raw)
    return len(digits) == CARD_LENGTH and luhn_valid(digits)


def bank_code_from_card(raw) -> Optional[str]:
    """کد سه‌رقمی بانک (همان کد شبا) یا None اگر پیش‌شماره ناشناخته است."""
    digits = clean_card(raw)
    return BIN_TO_BANK_CODE.get(digits[:6]) if len(digits) >= 6 else None


# ─── ناسازگاری‌ها (همان bankFieldIssues و هشدار استعلام برنامهٔ کاربر) ───────────
MISMATCH_CARD_INVALID = 'شماره کارت اشتباه است'
MISMATCH_CARD_SHEBA_BANK = 'کارت و شبا مال دو بانک‌اند'
MISMATCH_CHOSEN_BANK = 'بانک انتخاب‌شده با کارت یا شبا نمی‌خواند'
MISMATCH_ACCOUNT_SHEBA = 'شماره حساب با شبا نمی‌خواند'
MISMATCH_CARD_IBAN = 'شبای این کارت با شبای واردشده یکی نیست'
MAX_MISMATCH_WARNINGS = 10


def owner_name_mismatch_text(owner: str) -> str:
    return f"نام صاحب حساب «{(owner or '').strip()}» با نام شخص نمیخواند"


def _masked(value) -> bool:
    return value is not None and '*' in str(value)


def bank_mismatch_warnings(*, sheba='', account_number='', card_number='', bank_name='',
                           iban_res=None, card_res=None) -> list:
    """ناسازگاری‌های یک حساب از خود شماره‌ها و جواب ذخیره‌شدهٔ استعلام؛ فهرست خالی یعنی سازگار."""
    warnings = []
    sheba = normalize_sheba(sheba) if sheba and not _masked(sheba) else ''
    sheba_ok = bool(sheba) and validate_sheba(sheba)[0]
    sheba_bank = bank_code_from_sheba(sheba) if sheba_ok else None
    raw_card = '' if _masked(card_number) else (card_number or '')
    card_ok = bool(raw_card) and is_valid_card(raw_card)
    card_bank = bank_code_from_card(raw_card) if card_ok else None
    if clean_card(raw_card) and not card_ok:
        warnings.append(MISMATCH_CARD_INVALID)
    if card_bank and sheba_bank and card_bank != sheba_bank:
        warnings.append(MISMATCH_CARD_SHEBA_BANK)
    chosen = get_bank_by_name(bank_name) if bank_name and not _masked(bank_name) else None
    chosen_code = chosen[0] if chosen else None
    if chosen_code and ((card_bank and chosen_code != card_bank) or (sheba_bank and chosen_code != sheba_bank)):
        warnings.append(MISMATCH_CHOSEN_BANK)
    acc = str(account_number or '').strip()
    if acc and not _masked(acc) and sheba_ok and bank_name and not _masked(bank_name):
        generated = generate_sheba_from_account(bank_name, acc)
        if generated and generated != sheba:
            warnings.append(MISMATCH_ACCOUNT_SHEBA)
    card_iban = str((card_res or {}).get('iban') or '').upper()
    if card_iban and sheba_ok and card_iban != sheba:
        warnings.append(MISMATCH_CARD_IBAN)
    for res in (iban_res, card_res):
        if res and res.get('compare') == 'mismatch':
            text = owner_name_mismatch_text(res.get('owner_name') or '')
            if text not in warnings:
                warnings.append(text)
    return warnings[:MAX_MISMATCH_WARNINGS]


def inquiry_owner_name(sheba, iban_res=None, card_res=None) -> str:
    """نام صاحب حساب از بانک: جواب شبا، وگرنه جواب کارتی که به همین شبا می‌رسد؛ نبود → ''."""
    owner = str((iban_res or {}).get('owner_name') or '').strip()
    if owner:
        return owner
    sheba = normalize_sheba(sheba) if sheba else ''
    if card_res and sheba and str(card_res.get('iban') or '').upper() == sheba:
        return str(card_res.get('owner_name') or '').strip()
    return ''
