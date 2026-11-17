import { faDigits, normalizeDigits } from '../../core/utils/date-utils';

/** فقط رقم لاتین: رقم فارسی و عربی تبدیل و هر نویسه‌ی دیگر (فاصله، خط تیره) حذف می‌شود */
export function digitsOnly(value: string | null | undefined): string {
  return normalizeDigits(value || '').replace(/\D/g, '');
}

/** «۱:۰۵» برای شمارش معکوس ثانیه */
export function faCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return faDigits(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
}

/** عدد با رقم فارسی */
export function faNumber(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : new Intl.NumberFormat('fa-IR').format(value);
}

/** موبایل ایران: 09xxxxxxxxx با پیشوندهای +98، 0098 یا 98 */
export function isIranMobile(value: string): boolean {
  return /^(?:\+98|0098|98|0)?9\d{9}$/.test(value);
}

/** موبایل ایران به شکل 09xxxxxxxxx (رقم فارسی و عربی، فاصله، خط تیره و پیشوند +98 پذیرفته)؛ نادرست null */
export function toIranMobile(value: string | null | undefined): string | null {
  const text = normalizeDigits(value || '').replace(/[\s()-]/g, '');
  return isIranMobile(text) ? `0${text.slice(-10)}` : null;
}
