/**
 * حافظهٔ فرم روی همین دستگاه: آخرین انتخاب‌ها و متن‌های اخیر کاربر برای پیشنهاد.
 * هر کاربر و هر دامنه (مثلاً شرکت) کلید جدا دارد، چون فهرست سرفصل و بخش هر شرکت فرق دارد.
 * فقط ترجیح کاربر است، نه داده: خواندن خراب یا پر بودن حافظه هیچ خطایی بالا نمی‌آورد.
 */
export interface FormMemoryScope {
  /** نام فرم، مثلاً 'petty-expense' */
  form: string;
  userId: number | null | undefined;
  /** دامنهٔ اختیاری، مثلاً شناسهٔ شرکت */
  scope?: string | number | null;
}

/** یک متن اخیر و دادهٔ همراهش (مثلاً سرفصلی که با آن ثبت شد) */
export interface RecentText {
  text: string;
  meta?: Record<string, unknown>;
}

interface FormMemoryRecord {
  choices?: Record<string, unknown>;
  recent?: Record<string, RecentText[]>;
}

const PREFIX = 'wh_form_memory:';
export const RECENT_TEXT_LIMIT = 30;

function storageKey(s: FormMemoryScope): string | null {
  if (s.userId == null) return null;
  return `${PREFIX}${s.form}:${s.userId}:${s.scope ?? '-'}`;
}

function read(s: FormMemoryScope): FormMemoryRecord {
  const key = storageKey(s);
  if (!key || typeof localStorage === 'undefined') return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function write(s: FormMemoryScope, rec: FormMemoryRecord): void {
  const key = storageKey(s);
  if (!key || typeof localStorage === 'undefined') return;
  try { localStorage.setItem(key, JSON.stringify(rec)); } catch { /* حافظه پر یا بسته: ترجیح ذخیره نمی‌شود */ }
}

/** آخرین انتخاب‌های ذخیره‌شده */
export function readFormChoices(s: FormMemoryScope): Record<string, unknown> {
  const c = read(s).choices;
  return c && typeof c === 'object' ? c : {};
}

/** انتخاب‌ها را روی ذخیرهٔ قبلی می‌نویسد (null یعنی «بدون انتخاب» و همان ذخیره می‌شود) */
export function writeFormChoices(s: FormMemoryScope, values: Record<string, unknown>): void {
  const rec = read(s);
  rec.choices = { ...(rec.choices || {}), ...values };
  write(s, rec);
}

/** متن‌های اخیر یک فیلد، تازه‌ترین اول */
export function readRecentTexts(s: FormMemoryScope, field: string): RecentText[] {
  const list = read(s).recent?.[field];
  return Array.isArray(list) ? list.filter(r => r && typeof r.text === 'string' && r.text.trim()) : [];
}

/** متن را بالای فهرست می‌گذارد؛ تکراری برداشته می‌شود و فهرست به RECENT_TEXT_LIMIT محدود است */
export function rememberRecentText(s: FormMemoryScope, field: string, text: string, meta?: Record<string, unknown>): void {
  const t = (text || '').trim();
  if (!t) return;
  const rec = read(s);
  const prev = Array.isArray(rec.recent?.[field]) ? rec.recent![field] : [];
  const entry: RecentText = meta ? { text: t, meta } : { text: t };
  rec.recent = { ...(rec.recent || {}), [field]: [entry, ...prev.filter(r => r?.text?.trim() !== t)].slice(0, RECENT_TEXT_LIMIT) };
  write(s, rec);
}
