/**
 * نمایش عدد با رقم فارسی (تنها جای این کار در برنامه؛ کپی محلی نسازید).
 * پیش‌فرض با جداکنندهٔ هزارگان، مثل `toLocaleString('fa-IR')`.
 *
 *   faNumber(1234)                          → «۱٬۲۳۴»
 *   faNumber(7, { useGrouping: false })     → «۷»
 *   faNumber(null) / faNumber('abc')        → ''  (بدون عدد، رشتهٔ ورودی یا خالی)
 *
 * در قالب‌ها: `{{ n | faNumber }}` (pipe در shared/pipes/fa-number.pipe.ts).
 */
const formatters = new Map<string, Intl.NumberFormat>();

function formatter(options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = options ? JSON.stringify(options) : '';
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat('fa-IR', options);
    formatters.set(key, f);
  }
  return f;
}

export function faNumber(value: number | string | null | undefined, options?: Intl.NumberFormatOptions): string {
  if (value === null || value === undefined || value === '') return '';
  const n = typeof value === 'number' ? value : Number(value);
  if (isNaN(n)) return String(value);
  return formatter(options).format(n);
}
