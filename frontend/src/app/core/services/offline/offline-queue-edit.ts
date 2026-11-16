import { firstValueFrom, Observable } from 'rxjs';
import { getAllOfflineDbs, OfflineDatabase, SyncQueueEntry } from '../offline-db';
import { QUEUE_LOCK_NAME } from './offline-sync.models';

/**
 * درجا تازه کردن بدنهٔ ردیفی از صف که هنوز هیچ‌وقت فرستاده نشده (ویرایش کار آفلاینِ هنوز نرسیده به سرور).
 *
 * فقط وقتی امن است که نسخهٔ کهنه نتواند به سرور برسد و پذیرفته شود:
 * - مرورگر آفلاین است (اجراکننده در آفلاین چیزی نمی‌فرستد)؛
 * - قفل صف هسته (`QUEUE_LOCK_NAME`، میان زبانه‌ها) آزاد است و همین زبانه هم در حال ارسال نیست؛
 * - ردیف `pending` است، بی `lastError` و بی تلاش قبلی (ردیفی که شاید رسیده و پاسخش گم شده هرگز عوض نمی‌شود).
 * هر شرط که نباشد false برمی‌گردد و هیچ چیز عوض نمی‌شود؛ فراخوان داده را نزد کاربر نگه می‌دارد یا ردیف تازه می‌سازد.
 */
export interface QueueEditDeps {
  isBrowserOnline: boolean;
  isSyncing$: Observable<boolean>;
  /** پیش‌فرض: همهٔ دیتابیس‌های آفلاین */
  dbs?: Array<OfflineDatabase | null>;
}

export async function editUnsentQueueEntry(
  deps: QueueEditDeps,
  pick: (rows: SyncQueueEntry[]) => SyncQueueEntry | undefined,
  nextBody: (row: SyncQueueEntry) => unknown,
): Promise<boolean> {
  if (deps.isBrowserOnline) return false;
  const locks = typeof navigator !== 'undefined' ? (navigator as any).locks : undefined;
  if (!locks || typeof locks.request !== 'function') return false;
  try {
    return await locks.request(QUEUE_LOCK_NAME, { ifAvailable: true },
      async (lock: unknown) => (lock ? editLocked(deps, pick, nextBody) : false));
  } catch (e) {
    console.warn('[OfflineSync] درجا تازه کردن ردیف صف ممکن نشد (چیزی عوض نشد):', e);
    return false;
  }
}

async function editLocked(
  deps: QueueEditDeps,
  pick: (rows: SyncQueueEntry[]) => SyncQueueEntry | undefined,
  nextBody: (row: SyncQueueEntry) => unknown,
): Promise<boolean> {
  if (await firstValueFrom(deps.isSyncing$)) return false;
  const dbs = (deps.dbs ?? getAllOfflineDbs()).filter((d): d is OfflineDatabase => !!d);
  for (const db of [...new Set(dbs)]) {
    const done = await db.transaction('rw', db.syncQueue, async () => {
      const row = pick(await db.syncQueue.toArray());
      if (!row) return null;
      if (!row.id || row.status !== 'pending' || row.lastError || row.retryCount) return false;
      await db.syncQueue.update(row.id, { body: nextBody(row) });
      return true;
    });
    if (done !== null) return done;
  }
  return false;
}
