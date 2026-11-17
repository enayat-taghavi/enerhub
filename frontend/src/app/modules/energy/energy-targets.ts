import { TargetRegistration } from './api/energy-api.service';

/** برچسب و رنگ وضعیت ثبت مشترک هدف؛ برای فهرست، صفحه‌ی مشترک و داشبورد (یک جا) */
export const REGISTRATION_LABELS: Record<TargetRegistration, string> = {
  covered: 'تحت پوشش',
  pending: 'درخواست در جریان',
  none: 'ثبت‌نشده',
};

export const REGISTRATION_COLORS: Record<TargetRegistration, 'emerald' | 'amber' | 'slate'> = {
  covered: 'emerald',
  pending: 'amber',
  none: 'slate',
};

export const MONTH_NAMES = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'] as const;

/** درصد با یک رقم اعشار و رقم فارسی؛ بی‌مخرج «—» */
export function faPercent(value: number | null | undefined): string {
  return value === null || value === undefined
    ? '—'
    : `${new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 1 }).format(value)}٪`;
}
