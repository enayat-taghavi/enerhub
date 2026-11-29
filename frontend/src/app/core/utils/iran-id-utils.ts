import { normalizeDigits } from './date-utils';

/**
 * چک‌های مشترک کد ملی و شماره همراه (هم‌تراز backend/core/common/validators.py).
 * هر صفحه همین‌ها را صدا می‌زند و قاعده جای دیگری تکرار نمی‌شود.
 */

export interface NationalCodeOptions {
  /** کد کوتاه‌تر از ۱۰ رقم با صفر جلو پر شود (صفر اولِ حذف‌شده در اکسل)، مثل سرور */
  padShort?: boolean;
}

export const NATIONAL_CODE_MESSAGES = {
  length: 'کد ملی باید دقیقاً ۱۰ رقم عددی باشد.',
  repeated: 'کد ملی نامعتبر است (ارقام تکراری).',
  checksum: 'ساختار کد ملی نامعتبر است (خطای رقم کنترلی).'
} as const;

export type NationalCodeProblem = keyof typeof NATIONAL_CODE_MESSAGES;

/** فقط رقم لاتین؛ با padShort کد کوتاه با صفر جلو ۱۰ رقمی می‌شود */
export function cleanNationalCode(code?: string | null, options: NationalCodeOptions = {}): string {
  const digits = normalizeDigits(code || '').replace(/\D/g, '');
  return options.padShort && digits.length > 0 && digits.length < 10 ? digits.padStart(10, '0') : digits;
}

/** مشکل کد ملی؛ null یعنی درست است یا خالی است (اجباری بودن با خود صفحه است) */
export function nationalCodeProblem(code?: string | null, options: NationalCodeOptions = {}): NationalCodeProblem | null {
  const clean = cleanNationalCode(code, options);
  if (!clean) return null;
  if (clean.length !== 10) return 'length';
  if (/^(\d)\1{9}$/.test(clean)) return 'repeated';
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(clean[i]) * (10 - i);
  const rem = sum % 11;
  const check = Number(clean[9]);
  return (rem < 2 ? check === rem : check === 11 - rem) ? null : 'checksum';
}

/** پیام خطای کد ملی یا null */
export function nationalCodeError(code?: string | null, options: NationalCodeOptions = {}): string | null {
  const problem = nationalCodeProblem(code, options);
  return problem ? NATIONAL_CODE_MESSAGES[problem] : null;
}

/** کد ملی پر و درست (خالی = نادرست) */
export function isValidNationalCode(code?: string | null, options: NationalCodeOptions = {}): boolean {
  return !!cleanNationalCode(code, options) && nationalCodeProblem(code, options) === null;
}

export const MOBILE_MESSAGE = 'شماره همراه باید ۱۱ رقم بوده و با ۰۹ شروع شود.';

/** شماره همراه به شکل 09xxxxxxxxx: رقم فارسی، فاصله و خط تیره، پیشوند +98 / 0098 / 98 / 9 */
export function normalizeIranMobile(phone?: string | null): string {
  let p = normalizeDigits(phone || '').replace(/[\s\-_()]/g, '');
  if (p.startsWith('+98')) p = '0' + p.substring(3);
  else if (p.startsWith('0098')) p = '0' + p.substring(4);
  else if (p.startsWith('98') && p.length === 12) p = '0' + p.substring(2);
  else if (p.startsWith('9') && p.length === 10) p = '0' + p;
  return p;
}

/**
 * شماره همراه ایران: ۱۱ رقم که با ۰۹ شروع شود (رقم فارسی پذیرفته، نویسهٔ غیررقمی نادیده).
 * پیشوند +98 را اینجا نمی‌پذیرد؛ صفحه‌ای که آن را قبول دارد اول normalizeIranMobile بزند و همان را ذخیره کند.
 */
export function isValidIranMobile(phone?: string | null): boolean {
  return /^09\d{9}$/.test(normalizeDigits(phone || '').replace(/\D/g, ''));
}
