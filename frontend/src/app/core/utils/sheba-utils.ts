import { normalizeDigits } from './date-utils';
import {
  GENERATED_BANKS,
  MISMATCH_ACCOUNT_SHEBA,
  MISMATCH_CARD_INVALID,
  MISMATCH_CARD_SHEBA_BANK,
  MISMATCH_CHOSEN_BANK
} from './bank-table.generated';
/**
 * Iranian IBAN (Sheba) Validation and Bank Detection Utility
 * Standard: ISO 7064 Mod 97-10 & ISO 13616
 */

export interface IranianBankInfo {
  code: string;       // کد ۳ رقمی شبا
  binCodes?: string[]; // پیش‌شماره‌های ۶ رقمی کارت شتاب
  name: string;       // نام فارسی بانک
  shortName: string;  // نام کوتاه
  icon?: string;      // ایموجی یا آیکون
}

// فهرست بانک‌ها از تنها منبع سرور (backend/core/common/banking.py) ساخته می‌شود؛ دستی اینجا افزوده نشود.
export const IRANIAN_BANKS: IranianBankInfo[] = GENERATED_BANKS;

export interface ShebaValidationResult {
  isValid: boolean;
  rawSheba: string;          // مثل IR120170000000101111111001
  shebaDigitsOnly: string;   // صرفاً ۲۴ رقم: 120170000000101111111001
  accountNumber: string;     // شماره حساب استخراج‌شده (مثلاً 101111111001)
  formattedDigits: string;   // فرمت ۲۴ رقمی: 12 0170 0000 0010 1111 1110 01
  formattedSheba: string;    // فرمت کامل: IR12 0170 0000 0010 1111 1110 01
  bank: IranianBankInfo | null;
  errorMessage: string | null;
}

export interface AccountValidationResult {
  isValid: boolean;
  errorMessage: string | null;
  cleanAccountNumber: string;
}

/**
 * اعتبارسنجی سخت‌گیرانه شماره حساب بانکی بر اساس استانداردهای شبکه بانکی کشور
 * (حداقل ۴ رقم، حداکثر ۱۸ رقم، رد قاطع شماره حساب صفر و پوچ)
 */
export function validateAccountNumber(accountNumber?: string | null, bankCode?: string): AccountValidationResult {
  if (!accountNumber || !accountNumber.toString().trim()) {
    return { isValid: false, errorMessage: 'شماره حساب نمی‌تواند خالی باشد.', cleanAccountNumber: '' };
  }
  const cleanDigits = normalizeDigits(accountNumber.toString()).replace(/\D/g, '');

  if (!cleanDigits) {
    return { isValid: false, errorMessage: 'شماره حساب فاقد هرگونه رقم عددی است.', cleanAccountNumber: '' };
  }
  if (/^0+$/.test(cleanDigits)) {
    return { isValid: false, errorMessage: 'شماره حساب نمی‌تواند صفر یا تماماً صفر باشد.', cleanAccountNumber: cleanDigits };
  }
  if (cleanDigits.length < 4) {
    return { isValid: false, errorMessage: `طول شماره حساب ناقص است (${cleanDigits.length} از حداقل ۴ رقم).`, cleanAccountNumber: cleanDigits };
  }
  if (cleanDigits.length > 18) {
    return { isValid: false, errorMessage: 'طول شماره حساب بیشتر از سقف مجاز بانکی (۱۸ رقم) است.', cleanAccountNumber: cleanDigits };
  }

  return { isValid: true, errorMessage: null, cleanAccountNumber: cleanDigits };
}

/**
 * استخراج شماره حساب بانکی از داخل ارقام شماره شبا (حذف صفرهای زائد سمت چپ)
 */
export function extractAccountNumberFromSheba(input: string): string {
  const digits = extractShebaDigits(input);
  if (digits.length <= 6) return '';
  const rawAccount = digits.substring(6);
  const trimmed = rawAccount.replace(/^0+/, '');
  return trimmed || '';
}

/**
 * یافتن اطلاعات بانک بر اساس نام، نام کوتاه یا کد ۳ رقمی
 */
export function getBankByName(bankName?: string | null): IranianBankInfo | null {
  if (!bankName) return null;
  const clean = bankName.trim();
  // همان ترتیب get_bank_by_name سرور: اول برابری کامل، بعد دربرگیری
  return IRANIAN_BANKS.find(b => b.name === clean || b.shortName === clean || b.code === clean)
    || IRANIAN_BANKS.find(b => clean.includes(b.name) || b.name.includes(clean))
    || null;
}

/**
 * تبدیل مستقیم شماره حساب و بانک به شماره شبای رسمی بر مبنای استاندارد ISO 7064 Mod 97-10 با گارد اعتبارسنجی
 */
export function generateShebaFromAccount(bankIdentifier?: string | null, accountNumber?: string | null, accountType: string = '0'): string {
  if (!bankIdentifier || !accountNumber) return '';
  const bank = getBankByName(bankIdentifier) || IRANIAN_BANKS.find(b => b.code === bankIdentifier);
  if (!bank) return '';

  const accValidation = validateAccountNumber(accountNumber, bank.code);
  if (!accValidation.isValid) return '';

  const paddedAccount = accValidation.cleanAccountNumber.padStart(18, '0');
  const bban = bank.code + (accountType || '0') + paddedAccount;
  const payload = bban + '182700';

  try {
    const remainder = BigInt(payload) % 97n;
    const checkDigits = (98n - remainder).toString().padStart(2, '0');
    return 'IR' + checkDigits + bban;
  } catch {
    return '';
  }
}

/**
 * استخراج هوشمند فقط ارقام عددی از هرگونه رشته، متن، کاراکترهای فارسی، انگلیسی یا نمادها هنگام تایپ و کپی‌پیست
 */
export function extractShebaDigits(input: string): string {
  if (!input) return '';
  // ۱. تبدیل ارقام فارسی و عربی به انگلیسی
  const normalized = normalizeDigits(input);

  // ۲. استخراج دقیقاً ارقام عددی 0-9 و حذف کلیه حروف، فواصل و نشانه‌ها (مثل I, R, ث, ل, $, _, -, ...)
  const digitsOnly = normalized.replace(/\D/g, '');
  
  // ۳. سقف حداکثر ۲۴ رقم شبا
  return digitsOnly.substring(0, 24);
}

/**
 * متن کپی شبا برای چسباندن در سایت بانک: فقط ۲۴ رقم، بی «IR» (کادر بانک‌ها IR را خودش دارد).
 * شبای پوشیدهٔ سرور (دارای *) رشتهٔ خالی می‌دهد تا تکهٔ ناقص کپی نشود.
 */
export function shebaCopyText(input?: string | null): string {
  if (!input || input.includes('*')) return '';
  return extractShebaDigits(input);
}

/**
 * متن چسبانده‌شده در کادر شبا؛ کادر فقط‌خواندنی (شبای پوشیده) null می‌دهد و چیزی جایگزین نمی‌شود.
 * چسباندن پیش‌فرض مرورگر گرفته می‌شود تا maxlength متن بلند (با فاصله و IR) را نبُرد.
 */
export function shebaPasteText(event: ClipboardEvent): string | null {
  const input = event.target as HTMLInputElement | null;
  if (input?.readOnly) return null;
  event.preventDefault();
  return event.clipboardData?.getData('text') ?? '';
}

/**
 * نتیجهٔ چک شبای ذخیره‌شده در فرم: خالی یا پوشیدهٔ سرور (دارای *) null می‌دهد
 * (چیزی برای چک نیست)، وگرنه نتیجهٔ validateSheba.
 */
export function storedShebaValidation(value?: string | null): ShebaValidationResult | null {
  if (!value || !value.trim() || value.includes('*')) return null;
  return validateSheba(value);
}

/**
 * پاکسازی و نرمال‌سازی شماره شبا و افزودن قطعی پیشوند IR به ابتدای ۲۴ رقم
 */
export function cleanShebaInput(input: string): string {
  if (!input) return '';
  const digits = extractShebaDigits(input);
  if (!digits) return '';
  return 'IR' + digits;
}

/**
 * فرمت‌بندی ۲۴ رقم عددی به صورت بلوک‌های خوانا (مثلاً: 12 0170 0000 0010 1111 1110 01)
 */
export function formatShebaDigitsDisplay(digits: string): string {
  if (!digits) return '';
  const cleanDigits = digits.replace(/\D/g, '');
  if (cleanDigits.length <= 2) return cleanDigits;
  
  const parts: string[] = [cleanDigits.substring(0, 2)];
  for (let i = 2; i < cleanDigits.length; i += 4) {
    parts.push(cleanDigits.substring(i, i + 4));
  }
  return parts.join(' ');
}

/**
 * فرمت‌بندی نمایشی ۲۶ کاراکتری شبا به صورت بلوک‌های ۴ کاراکتری خوانا
 */
export function formatShebaDisplay(rawSheba: string): string {
  const clean = cleanShebaInput(rawSheba);
  if (!clean || clean.length < 2) return '';
  const digits = clean.substring(2);
  return 'IR ' + formatShebaDigitsDisplay(digits);
}

/**
 * استخراج بانک بر اساس کد ۳ رقمی استاندارد شبا (کاراکترهای ۵ تا ۷ شبا یا ارقام ۳ تا ۵ بدون IR)
 */
export function getBankFromSheba(input: string): IranianBankInfo | null {
  const digits = extractShebaDigits(input);
  if (digits.length < 5) return null;
  // دو رقم اول ارقام کنترلی هستند، ۳ رقم بعدی (اندیس ۲ تا ۵) کد بانک هستند
  const bankCode = digits.substring(2, 5);
  return IRANIAN_BANKS.find(b => b.code === bankCode) || null;
}

/**
 * اعتبارسنجی کامل ریاضی شماره شبا بر مبنای ISO 7064 Mod 97-10
 */
export function validateSheba(input: string): ShebaValidationResult {
  if (!input || !input.trim()) {
    return {
      isValid: false,
      rawSheba: '',
      shebaDigitsOnly: '',
      accountNumber: '',
      formattedDigits: '',
      formattedSheba: '',
      bank: null,
      errorMessage: null
    };
  }

  const digits = extractShebaDigits(input);
  const rawSheba = digits ? 'IR' + digits : '';
  const bank = getBankFromSheba(digits);
  const formattedDigits = formatShebaDigitsDisplay(digits);
  const formattedSheba = formatShebaDisplay(rawSheba);
  const accountNumber = extractAccountNumberFromSheba(digits);

  if (digits.length === 0) {
    return {
      isValid: false,
      rawSheba: '',
      shebaDigitsOnly: '',
      accountNumber: '',
      formattedDigits: '',
      formattedSheba: '',
      bank: null,
      errorMessage: 'شماره شبا شامل هیچ رقمی نیست.'
    };
  }

  if (digits.length < 24) {
    return {
      isValid: false,
      rawSheba,
      shebaDigitsOnly: digits,
      accountNumber,
      formattedDigits,
      formattedSheba,
      bank,
      errorMessage: `طول ارقام شبا ناقص است (${digits.length} از ۲۴ رقم).`
    };
  }

  // الگوریتم رسمی ISO 7064 Mod 97-10
  // ساختار: ۲ رقم اول Check Digits، ۲۲ رقم بعدی شماره حساب
  // چرخش: ۲۲ رقم آخر + 1827 + ۲ رقم اول
  const checkDigits = digits.substring(0, 2);
  if (checkDigits === '00' || checkDigits === '01' || checkDigits === '99') {
    return {
      isValid: false,
      rawSheba,
      shebaDigitsOnly: digits,
      accountNumber,
      formattedDigits,
      formattedSheba,
      bank,
      errorMessage: 'ارقام کنترلی شبا نامعتبر است.'
    };
  }

  // گارد سخت‌گیر: رد شماره حساب‌های تماماً صفر در شماره شبا
  if (!accountNumber || /^0+$/.test(accountNumber)) {
    return {
      isValid: false,
      rawSheba,
      shebaDigitsOnly: digits,
      accountNumber: '',
      formattedDigits,
      formattedSheba,
      bank,
      errorMessage: 'شماره حساب مندرج در شبا نامعتبر (صفر) است.'
    };
  }

  const bban = digits.substring(2); // ۲۲ رقم حساب
  const numericString = bban + '1827' + checkDigits;

  try {
    const remainder = BigInt(numericString) % 97n;
    if (remainder === 1n) {
      return {
        isValid: true,
        rawSheba,
        shebaDigitsOnly: digits,
        accountNumber,
        formattedDigits,
        formattedSheba,
        bank,
        errorMessage: null
      };
    } else {
      return {
        isValid: false,
        rawSheba,
        shebaDigitsOnly: digits,
        accountNumber,
        formattedDigits,
        formattedSheba,
        bank,
        errorMessage: 'کد کنترلی شبا معتبر نیست (خطای محاسباتی Mod 97).'
      };
    }
  } catch {
    return {
      isValid: false,
      rawSheba,
      shebaDigitsOnly: digits,
      accountNumber,
      formattedDigits,
      formattedSheba,
      bank,
      errorMessage: 'خطا در ارزیابی ساختار شبا.'
    };
  }
}

export interface BankFieldIssue {
  code: 'card_invalid' | 'card_bank_unknown' | 'card_sheba_bank' | 'chosen_bank' | 'account_sheba';
  level: 'block' | 'warn';
  message: string;
}

export interface BankFieldsValue {
  card_number?: string | null;
  sheba_number?: string | null;
  bank_name?: string | null;
  account_number?: string | null;
}

/**
 * استخراج فقط ارقام شماره کارت پس از تبدیل ارقام فارسی/عربی (حداکثر ۱۶ رقم)
 */
export function cleanCardInput(input: string): string {
  if (!input) return '';
  const normalized = normalizeDigits(input);
  return normalized.replace(/\D/g, '').substring(0, 16);
}

/**
 * بررسی صحت شماره کارت ۱۶ رقمی با الگوریتم استاندارد Luhn (Mod 10)
 */
export function luhnValid(digits: string): boolean {
  if (!digits) return false;
  const clean = normalizeDigits(digits).replace(/[\s-]/g, '');
  if (!/^\d{16}$/.test(clean)) return false;

  let sum = 0;
  for (let i = 0; i < 16; i++) {
    let n = Number(clean[i]);
    if (i % 2 === 0) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

/**
 * تشخیص بانک صادرکنندهٔ کارت از روی پیش‌شمارهٔ ۶ رقمی (BIN)
 */
export function getBankFromCard(input: string): IranianBankInfo | null {
  const digits = cleanCardInput(input);
  if (digits.length < 6) return null;
  const bin = digits.substring(0, 6);
  return IRANIAN_BANKS.find(b => b.binCodes?.includes(bin)) || null;
}

/**
 * نمایش خوانای شماره کارت در گروه‌های ۴ رقمی از چپ به راست
 */
export function formatCardDisplay(digits: string): string {
  const clean = cleanCardInput(digits);
  if (!clean) return '';
  const parts: string[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    parts.push(clean.substring(i, i + 4));
  }
  return parts.join(' ');
}

function normalizeCardComparable(value?: string | null): string {
  if (!value) return '';
  return normalizeDigits(value).replace(/[\s-]/g, '');
}

/**
 * بررسی رایگان و فوری ناسازگاری‌ها و خطاهای فیلدهای بانکی (کارت، شبا، بانک، حساب)
 */
export function bankFieldIssues(current: BankFieldsValue, initial?: BankFieldsValue): BankFieldIssue[] {
  const issues: BankFieldIssue[] = [];
  const isMaskedField = (v?: string | null): boolean => !!v && v.includes('*');

  const cardMasked = isFieldMaskedOrEmpty(current.card_number);
  const rawCardNorm = isMaskedField(current.card_number) ? '' : normalizeCardComparable(current.card_number);
  const cardEntered = !isMaskedField(current.card_number) && rawCardNorm.length > 0 && !cardMasked;
  const cardValid = cardEntered && /^\d{16}$/.test(rawCardNorm) && luhnValid(rawCardNorm);

  if (cardEntered && !cardValid) {
    const initialCardUnchanged =
      !!initial &&
      !isMaskedField(initial.card_number) &&
      normalizeCardComparable(initial.card_number) === rawCardNorm;
    issues.push({
      code: 'card_invalid',
      level: initialCardUnchanged ? 'warn' : 'block',
      message: MISMATCH_CARD_INVALID
    });
  }

  const cardBank = cardValid ? getBankFromCard(rawCardNorm) : null;
  if (cardValid && !cardBank) {
    issues.push({
      code: 'card_bank_unknown',
      level: 'warn',
      message: 'بانک این کارت شناخته نشد'
    });
  }

  const shebaMasked = isMaskedField(current.sheba_number);
  const shebaVal = shebaMasked ? null : storedShebaValidation(current.sheba_number);
  const shebaValid = !!(shebaVal && shebaVal.isValid);
  const shebaBank = shebaValid ? (shebaVal!.bank || getBankFromSheba(shebaVal!.rawSheba)) : null;

  if (cardValid && shebaValid && cardBank && shebaBank && cardBank.code !== shebaBank.code) {
    issues.push({
      code: 'card_sheba_bank',
      level: 'warn',
      message: MISMATCH_CARD_SHEBA_BANK
    });
  }

  const chosenBank =
    current.bank_name && !isMaskedField(current.bank_name)
      ? getBankByName(current.bank_name)
      : null;

  if (
    chosenBank &&
    ((cardValid && cardBank && chosenBank.code !== cardBank.code) ||
      (shebaValid && shebaBank && chosenBank.code !== shebaBank.code))
  ) {
    issues.push({
      code: 'chosen_bank',
      level: 'warn',
      message: MISMATCH_CHOSEN_BANK
    });
  }

  const acc = (current.account_number || '').trim();
  const accMasked = isMaskedField(acc);
  const bankNotMasked = !!current.bank_name && !isMaskedField(current.bank_name);
  if (acc && !accMasked && shebaValid && bankNotMasked) {
    const generated = generateShebaFromAccount(current.bank_name, acc);
    if (generated && cleanShebaInput(generated) !== cleanShebaInput(shebaVal!.rawSheba)) {
      issues.push({
        code: 'account_sheba',
        level: 'warn',
        message: MISMATCH_ACCOUNT_SHEBA
      });
    }
  }

  return issues;
}

function isFieldMaskedOrEmpty(v?: string | null): boolean {
  return !v || !v.trim() || v.includes('*');
}
