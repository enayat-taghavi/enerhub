import { getAllOfflineDbs, OfflineDatabase, QueueFileEntry, SyncQueueEntry } from '../offline-db';
import { CompressionOptions, DOCUMENT_PHOTO, ImageCompressorService } from '../image-compressor.service';

/**
 * فایل آفلاین، مسیر ساده (طرح آفلاین‌محور، گام ۴): FormData آفلاین باز می‌شود — فیلدهای متنی بدنهٔ ردیف صف و
 * هر فایل یک ردیف queueFiles — و در ارسال دوباره با همان ترتیب از نو ساخته می‌شود.
 * قاعدهٔ داده: فایل فقط با پذیرش صریح سرور (2xx، همراه حذف ردیف) یا لغو صریح کاربر حذف می‌شود.
 */

/** فایلی که هنوز در صف ذخیره نشده */
export interface QueueFileInput {
  field: string;
  order: number;
  name: string;
  type: string;
  blob: Blob;
}

/** جای کافی روی دستگاه نیست؛ هیچ چیزی از کار ذخیره نشده است */
export class OfflineStorageFullError extends Error {
  constructor() {
    super('جای کافی روی دستگاه برای نگه داشتن فایل نیست. چند فایل را حذف کنید یا پس از اتصال بفرستید.');
    this.name = 'OfflineStorageFullError';
  }
}

/** پیام فارسی نبود جا (برای پاسخ خطای رهگیر) */
export const OFFLINE_STORAGE_FULL_MESSAGE = new OfflineStorageFullError().message;

/** فاصلهٔ ایمنی جا: فایل‌ها به‌علاوهٔ ۱۰٪ و ۵ مگابایت برای باقی برنامه */
const SPACE_MARGIN_RATIO = 1.1;
const SPACE_RESERVE_BYTES = 5 * 1024 * 1024;

/** عکس بزرگ‌تر از این پیش از ذخیره فشرده می‌شود */
const COMPRESS_MIN_BYTES = 200 * 1024;
const COMPRESSIBLE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

function isFileLike(v: unknown): v is Blob {
  return typeof Blob !== 'undefined' && v instanceof Blob;
}

/**
 * بازکردن FormData: فیلد متنی تکراری ⇒ آرایه (در ساخت دوباره هر عضو جدا append می‌شود)، هر فایل یک ورودی جدا.
 */
export function unpackFormData(form: FormData): { fields: Record<string, any>; files: QueueFileInput[] } {
  const fields: Record<string, any> = {};
  const files: QueueFileInput[] = [];
  let order = 0;
  form.forEach((value, key) => {
    if (isFileLike(value)) {
      const name = (value as File).name || 'file';
      files.push({ field: key, order: order++, name, type: value.type || 'application/octet-stream', blob: value });
      return;
    }
    if (key in fields) {
      fields[key] = Array.isArray(fields[key]) ? [...fields[key], value] : [fields[key], value];
    } else {
      fields[key] = value;
    }
  });
  return { fields, files };
}

/** ساخت دوبارهٔ FormData از بدنهٔ متنی ردیف و فایل‌های ذخیره‌شده (به ترتیب order) */
export function rebuildFormData(body: any, files: Pick<QueueFileEntry, 'field' | 'order' | 'name' | 'blob'>[]): FormData {
  const form = new FormData();
  if (body && typeof body === 'object') {
    for (const [key, value] of Object.entries(body)) {
      if (value === undefined || value === null) continue;
      const values = Array.isArray(value) ? value : [value];
      for (const v of values) {
        form.append(key, typeof v === 'object' ? JSON.stringify(v) : String(v));
      }
    }
  }
  for (const f of [...files].sort((a, b) => a.order - b.order)) {
    form.append(f.field, f.blob, f.name);
  }
  return form;
}

/**
 * فشرده‌سازی عکس‌های بزرگ پیش از ذخیره یا ارسال (پیش‌فرض اندازهٔ رسید و فاکتور، WebP که همهٔ مسیرهای پیوست سرور
 * می‌پذیرند). شکست یا بزرگ‌تر شدن ⇒ همان فایل اصلی می‌ماند (تنها نسخهٔ عکس کاربر است).
 */
export async function compressQueueFiles(
  files: QueueFileInput[],
  compressor: Pick<ImageCompressorService, 'compressImage'> = new ImageCompressorService(),
  types: readonly string[] = COMPRESSIBLE_TYPES,
  options: CompressionOptions = DOCUMENT_PHOTO
): Promise<QueueFileInput[]> {
  const out: QueueFileInput[] = [];
  for (const f of files) {
    if (!types.includes(f.type) || f.blob.size < COMPRESS_MIN_BYTES) {
      out.push(f);
      continue;
    }
    try {
      const source = f.blob instanceof File ? f.blob : new File([f.blob], f.name, { type: f.type });
      const result = await compressor.compressImage(source, options);
      try {
        if (result.previewUrl) URL.revokeObjectURL(result.previewUrl);
      } catch {
        /* jsdom */
      }
      if (result.file.size > 0 && result.file.size < f.blob.size) {
        out.push({ ...f, name: result.file.name, type: result.file.type || options.mimeType || 'image/webp', blob: result.file });
        continue;
      }
    } catch {
      /* فایل اصلی نگه داشته می‌شود */
    }
    out.push(f);
  }
  return out;
}

let persistRequested = false;

/**
 * بررسی جا پیش از ذخیره؛ بار نخست ماندگاری حافظه هم درخواست می‌شود. نبود API ⇒ اجازه (خطای واقعی جا را خود
 * تراکنش Dexie برمی‌گرداند و چیزی نیمه‌کاره ذخیره نمی‌شود).
 */
export async function ensureQueueSpace(totalBytes: number): Promise<void> {
  const storage: StorageManager | undefined = typeof navigator !== 'undefined' ? (navigator as any).storage : undefined;
  if (!storage) return;
  if (!persistRequested && typeof storage.persist === 'function') {
    persistRequested = true;
    try {
      await storage.persist();
    } catch {
      /* اختیاری */
    }
  }
  if (typeof storage.estimate !== 'function') return;
  let estimate: StorageEstimate;
  try {
    estimate = await storage.estimate();
  } catch {
    return;
  }
  if (typeof estimate.quota !== 'number' || typeof estimate.usage !== 'number') return;
  const free = estimate.quota - estimate.usage;
  if (free < totalBytes * SPACE_MARGIN_RATIO + SPACE_RESERVE_BYTES) {
    throw new OfflineStorageFullError();
  }
}

/** خطای پر بودن جای IndexedDB هنگام نوشتن */
export function isQuotaError(e: any): boolean {
  const name = e?.name || e?.inner?.name || '';
  return name === 'QuotaExceededError' || name === 'OfflineStorageFullError';
}

/** آماده‌سازی ردیف‌های queueFiles یک کار (هنوز ذخیره نشده) */
export function toQueueFileRows(
  files: QueueFileInput[],
  filesKey: string,
  meta: { userId?: number; companyId?: string }
): QueueFileEntry[] {
  const createdAt = Date.now();
  return files.map((f) => ({
    filesKey,
    ...(meta.userId !== undefined ? { userId: meta.userId } : {}),
    ...(meta.companyId ? { companyId: meta.companyId } : {}),
    field: f.field,
    order: f.order,
    name: f.name,
    type: f.type,
    size: f.blob.size,
    blob: f.blob,
    status: 'pending' as const,
    createdAt,
  }));
}

/**
 * فایل‌های کار برای ارسال؛ null ⇒ کار فایل‌دار است و همهٔ فایل‌هایش پیدا نشد (کار فرستاده نمی‌شود و در صف می‌ماند).
 */
export async function loadEntryFiles(db: OfflineDatabase, entry: SyncQueueEntry): Promise<QueueFileEntry[] | null> {
  if (!entry.filesKey) return entry.fileCount ? null : [];
  const rows = await db.queueFiles.where('filesKey').equals(entry.filesKey).toArray();
  if (rows.length < (entry.fileCount ?? 0)) return null;
  return rows.sort((a, b) => a.order - b.order);
}

/**
 * فایل‌های در صفِ کار یک موجودیت با sync_id (پیش‌نمایش محلی رسید ردیف «در صف»، گام ۶). فقط خواندن؛ هیچ چیز را دست نمی‌زند.
 */
export async function findQueuedFilesBySyncId(syncId: string | null | undefined, dbs?: OfflineDatabase[]): Promise<QueueFileEntry[]> {
  if (!syncId) return [];
  const targets = dbs ?? getAllOfflineDbs();
  const found: QueueFileEntry[] = [];
  for (const db of targets) {
    const entries = await db.syncQueue.where('entitySyncId').equals(syncId).toArray();
    for (const entry of entries) {
      if (!entry.filesKey) continue;
      const rows = await db.queueFiles.where('filesKey').equals(entry.filesKey).toArray();
      found.push(...rows.sort((a, b) => a.order - b.order));
    }
  }
  return found;
}
