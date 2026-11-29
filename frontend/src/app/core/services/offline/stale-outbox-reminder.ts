import { OfflineDatabase, getAllOfflineDbs } from '../offline-db';
import { faNumber } from '../../utils/fa-number';

/**
 * یادآوری کار ماندهٔ صندوق خروجی (طرح ۳.۱۰ اندروید، گام ۱۲): اگر کاری بیش از ۶ ساعت در صف مانده باشد
 * کاربر یک بار باخبر می‌شود. فقط خواندن است؛ هیچ ردیفی از صف تغییر نمی‌کند یا پاک نمی‌شود.
 * هر کار فقط یک بار یادآوری می‌شود (شناسه‌های یادآوری‌شده در localStorage).
 */
export const STALE_OUTBOX_MS = 6 * 60 * 60 * 1000;
const REMINDED_KEY = 'stale_outbox_reminded_v1';

function readReminded(): string[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(REMINDED_KEY) : null;
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeReminded(ids: string[]): void {
  try {
    localStorage.setItem(REMINDED_KEY, JSON.stringify(ids));
  } catch { /* اختیاری */ }
}

/** شناسهٔ کارهای صف همین کاربر که از `STALE_OUTBOX_MS` قدیمی‌ترند */
export async function findStaleOutboxIds(
  userId: number | null | undefined,
  now = Date.now(),
  dbs: OfflineDatabase[] = getAllOfflineDbs(),
): Promise<string[]> {
  const ids: string[] = [];
  for (const db of dbs) {
    try {
      const rows = await db.syncQueue.where('createdAt').below(now - STALE_OUTBOX_MS).toArray();
      for (const r of rows) {
        if (r.id === undefined) continue;
        if (userId != null && r.userId != null && r.userId !== userId) continue;
        ids.push(`${db.name}:${r.id}`);
      }
    } catch { /* پایگاه باز نشد: یادآوری اختیاری است */ }
  }
  return ids;
}

/**
 * اگر کار ماندهٔ تازه‌ای (که هنوز یادآوری نشده) هست، `notify(تعداد کل کارهای مانده)` یک بار صدا زده می‌شود.
 * شناسه‌هایی که دیگر در صف نیستند از فهرست یادآوری‌شده بیرون می‌روند. خروجی: تعداد کارهای تازه.
 */
export async function remindStaleOutbox(
  notify: (count: number) => void,
  options: { userId?: number | null; now?: number; dbs?: OfflineDatabase[] } = {},
): Promise<number> {
  const ids = await findStaleOutboxIds(options.userId, options.now ?? Date.now(), options.dbs);
  const reminded = new Set(readReminded());
  const fresh = ids.filter((id) => !reminded.has(id));
  writeReminded(ids);
  if (fresh.length > 0) {
    try {
      notify(ids.length);
    } catch { /* اعلان اختیاری است */ }
  }
  return fresh.length;
}

/**
 * یادآوری محلی: اگر صفحه پنهان است و اجازهٔ اعلان داده شده، اعلان سیستم از راه Service Worker؛
 * وگرنه پیام درون برنامه. افزونهٔ بومی اعلان محلی نصب نیست (تصمیم گام ۱۲).
 */
export async function showStaleOutboxReminder(count: number, inApp: (message: string) => void): Promise<void> {
  const fa = faNumber(count);
  const message = `${fa} کار ارسال‌نشده بیش از ۶ ساعت مانده است؛ صندوق خروجی را ببینید`;
  try {
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const granted = typeof Notification !== 'undefined' && Notification.permission === 'granted';
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (hidden && granted && sw) {
      const reg = await sw.getRegistration();
      if (reg) {
        await reg.showNotification('کار ارسال‌نشده', { body: message, tag: 'stale-outbox' });
        return;
      }
    }
  } catch { /* به پیام درون برنامه برمی‌گردد */ }
  inApp(message);
}
