import { normalizeDigits } from '../../../../../core/utils/date-utils';
/** گزینه‌های آمادهٔ زمان یادآوری پیام (چ۵)؛ تابع خالص تا آزمون‌پذیر باشد. */
export interface ReminderPreset {
  key: 'plus20m' | 'plus1h' | 'today18' | 'tomorrow8';
  label: string;
  at: Date;
}

export function reminderPresets(now: Date): ReminderPreset[] {
  const list: ReminderPreset[] = [
    { key: 'plus20m', label: '۲۰ دقیقه بعد', at: new Date(now.getTime() + 20 * 60_000) },
    { key: 'plus1h', label: '۱ ساعت بعد', at: new Date(now.getTime() + 60 * 60_000) },
  ];
  const today18 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 18, 0, 0, 0);
  if (today18.getTime() > now.getTime()) {
    list.push({ key: 'today18', label: 'امروز ساعت ۱۸', at: today18 });
  }
  list.push({
    key: 'tomorrow8',
    label: 'فردا ساعت ۸',
    at: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 8, 0, 0, 0),
  });
  return list;
}

/**
 * تاریخ میلادی انتخاب‌شده در تقویم شمسی (رقم لاتین یا فارسی) + ساعت `HH:mm`؛ نامعتبر ⇒ null.
 * مشترک میان پنجرهٔ یادآوری و فرم ساخت کار.
 */
export function pickedDateTime(gregorian: string | null | undefined, time: string | null | undefined): Date | null {
  const g = normalizeDigits(gregorian || '');
  const m = g.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  const t = (time || '').match(/^(\d{1,2}):(\d{2})/);
  if (!m || !t) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(t[1]), Number(t[2]), 0, 0);
  return isNaN(d.getTime()) ? null : d;
}
