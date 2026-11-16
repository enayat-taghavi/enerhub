import Dexie, { Table } from 'dexie';
import type { SyncQueueEntry } from '../offline-db';

/**
 * دفتر «فرستاده‌شده» صندوق خروجی (طرح آفلاین‌محور، گام ۷): کارهایی که سرور پذیرفت (2xx)، برای ۷ روز.
 * پایگاه کوچک جدای خودش است تا نسخهٔ پایگاه‌های صف عوض نشود (ارتقای نسخه اتصال تب‌های قدیمی را می‌بندد).
 * این فقط گزارش است، نه دادهٔ کاربر (اصل داده روی سرور نشسته است): نوشتنش هرگز جلوی حذف ردیف صف یا ارسال را
 * نمی‌گیرد و ردیف‌های کهنه‌تر از ۷ روز هنگام نوشتن پاک می‌شوند.
 */

export const OUTBOX_SENT_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
/** سقف ردیف‌ها تا دفتر بی‌اندازه بزرگ نشود */
const MAX_ROWS = 500;

export interface OutboxSentEntry {
  id?: number;
  userId?: number;
  companyId?: string;
  appScope?: string;
  labelFa?: string;
  method: string;
  url: string;
  entityType?: string;
  fileCount?: number;
  doneAt: number;
}

class OutboxSentDatabase extends Dexie {
  sent!: Table<OutboxSentEntry, number>;

  constructor() {
    super('OfflineOutboxSentDB');
    this.version(1).stores({ sent: '++id, userId, doneAt' });
  }
}

let db: OutboxSentDatabase | null = null;

function getDb(): OutboxSentDatabase | null {
  if (typeof indexedDB === 'undefined') return null;
  if (!db) db = new OutboxSentDatabase();
  return db;
}

/** ثبت کار پذیرفته‌شده؛ هر خطا بی‌صدا (فقط گزارش است) */
export async function recordSentOp(entry: SyncQueueEntry, appScope?: string, now = Date.now()): Promise<void> {
  const d = getDb();
  if (!d) return;
  try {
    await d.sent.add({
      ...(entry.userId !== undefined ? { userId: entry.userId } : {}),
      ...(entry.companyId ? { companyId: entry.companyId } : {}),
      ...(appScope || entry.appScope ? { appScope: appScope || entry.appScope } : {}),
      ...(entry.labelFa ? { labelFa: entry.labelFa } : {}),
      method: entry.method,
      url: entry.url,
      ...(entry.entityType ? { entityType: entry.entityType } : {}),
      ...(entry.fileCount ? { fileCount: entry.fileCount } : {}),
      doneAt: now,
    });
    await d.sent.where('doneAt').below(now - OUTBOX_SENT_DAYS * DAY_MS).delete();
    const count = await d.sent.count();
    if (count > MAX_ROWS) {
      const oldest = await d.sent.orderBy('doneAt').limit(count - MAX_ROWS).primaryKeys();
      await d.sent.bulkDelete(oldest);
    }
  } catch (e) {
    console.warn('[Outbox] ثبت «فرستاده‌شده» انجام نشد', e);
  }
}

/** کارهای فرستاده‌شدهٔ ۷ روز اخیر، تازه‌ترین اول؛ با userId فقط کارهای همان کاربر */
export async function listSentOps(userId?: number | null, now = Date.now()): Promise<OutboxSentEntry[]> {
  const d = getDb();
  if (!d) return [];
  const rows = await d.sent.where('doneAt').aboveOrEqual(now - OUTBOX_SENT_DAYS * DAY_MS).toArray();
  return rows
    .filter((r) => userId == null || r.userId === undefined || r.userId === userId)
    .sort((a, b) => b.doneAt - a.doneAt);
}
