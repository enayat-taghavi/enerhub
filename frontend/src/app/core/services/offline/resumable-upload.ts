import { environment } from '../../../../environments/environment';
import { getModuleRegistry } from '../../modules/module-registry.service';
import { newQueueOpId, OfflineDatabase, QueueFileEntry } from '../offline-db';
import { isServerUnreachable } from '../server-reachability';
import { resolveServerUrl } from '../../platform/server-origin';

/**
 * بارگذاری ادامه‌پذیر فایل‌های صف (طرح آفلاین‌محور، گام ۵-ب). فایل بزرگ‌تر از ۱ مگابایت پیش از کار اصلی تکه‌تکه
 * به انبار موقت سرور (`/api/uploads/`) می‌رود و کار اصلی به‌جای فایل `<فیلد>_upload_id` می‌فرستد؛ پس قطعی وسط
 * بارگذاری از همان‌جا ادامه می‌یابد، نه از اول.
 *
 * قاعدهٔ داده: این کد هرگز blob فایل را پاک نمی‌کند؛ فقط sha256، uploadId و uploadedBytes را روی ردیف queueFiles
 * می‌نویسد. فایل همچنان فقط با پذیرش کار اصلی (2xx) یا لغو صریح کاربر حذف می‌شود.
 *
 * فقط نشانی‌هایی که سرور برایشان `<فیلد>_upload_id` را می‌پذیرد به این مسیر می‌روند (وگرنه سرور فیلد ناشناخته را
 * نادیده می‌گیرد و کار بی‌فایل ثبت می‌شود): پیوست عمومی هسته در این‌جا، بقیه را ماژول‌ها با
 * `offlineSync.stagedUploadUrlPatterns` اعلام می‌کنند.
 */

/** فایل بزرگ‌تر از این تکه‌ای فرستاده می‌شود */
export const RESUMABLE_MIN_BYTES = 1024 * 1024;
/** اندازهٔ هر تکه */
export const RESUMABLE_CHUNK_BYTES = 512 * 1024;
export const UPLOAD_ID_SUFFIX = '_upload_id';

export interface StagedUploadUrlPattern {
  /** عبارت منظم روی مسیر نشانی (بی query) */
  urlRegex: string;
  /** فیلدهای فایلی که سرور به‌جایشان `<فیلد>_upload_id` می‌پذیرد */
  fields: string[];
}

const TASK_UPLOAD_FIELDS = [
  'voice',
  'file_0',
  'file_1',
  'file_2',
  'file_3',
  'file_4',
  'file_5',
  'file_6',
  'file_7',
  'file_8',
  'file_9',
];

/** پیوست عمومی هسته (POST /api/attachments/ با فیلد file)، پیوست‌های کارها و بایگانی مدارک */
const CORE_STAGED_UPLOAD_PATTERNS: StagedUploadUrlPattern[] = [
  { urlRegex: '/attachments/$', fields: ['file'] },
  { urlRegex: '/api/tasks/$', fields: TASK_UPLOAD_FIELDS },
  { urlRegex: '/api/tasks/[0-9]+/assignments/[0-9]+/action/$', fields: TASK_UPLOAD_FIELDS },
  { urlRegex: '/api/archive/documents/([0-9]+/)*$', fields: ['file'] },
];

const WRITE_METHODS = ['POST', 'PUT', 'PATCH'];

/** فیلدهای فایلی که این کار می‌تواند تکه‌ای بفرستد (بی‌تطبیق ⇒ هیچ؛ مسیر سادهٔ گام ۴ می‌ماند) */
export function stagedUploadFieldsFor(method: string, url: string): string[] {
  if (!WRITE_METHODS.includes((method || '').toUpperCase())) return [];
  const path = (url || '').split('?')[0].split('#')[0];
  let patterns: StagedUploadUrlPattern[] = [];
  try {
    for (const mod of getModuleRegistry().getAllModules()) {
      patterns = patterns.concat(mod.extensions?.offlineSync?.stagedUploadUrlPatterns || []);
    }
  } catch {
    // خطای رجیستری: فقط الگوی هسته
  }
  for (const p of [...patterns, ...CORE_STAGED_UPLOAD_PATTERNS]) {
    try {
      if (new RegExp(p.urlRegex).test(path)) return p.fields;
    } catch {
      /* الگوی نادرست ماژول نادیده گرفته می‌شود */
    }
  }
  return [];
}

/**
 * فایل‌هایی از کار که تکه‌ای می‌روند: بزرگ‌تر از ۱ مگابایت، فیلدشان پذیرفته و فقط یک فایل در آن فیلد
 * (دو فایل در یک فیلد با یک `<فیلد>_upload_id` جا نمی‌شوند و مثل قبل چندبخشی می‌روند).
 */
export function pickResumableFiles(files: QueueFileEntry[], fields: string[]): QueueFileEntry[] {
  if (!fields.length) return [];
  const perField = new Map<string, number>();
  for (const f of files) perField.set(f.field, (perField.get(f.field) || 0) + 1);
  return files.filter(
    (f) => f.id !== undefined && fields.includes(f.field) && perField.get(f.field) === 1 && f.size > RESUMABLE_MIN_BYTES
  );
}

export type UploadOutcome =
  | { kind: 'done'; uploadId: string }
  /** سرور در دسترس نیست (قطعی، 5xx، ۵۲۰–۵۳۰): همه چیز می‌ماند و بعداً ادامه */
  | { kind: 'retry'; unreachable: boolean; message: string }
  | { kind: 'auth' }
  /** رد صریح سرور (4xx): کار اصلی هم با همین پیام رد می‌شود؛ فایل نگه داشته می‌شود */
  | { kind: 'rejected'; status: number; body: any };

export interface UploadDeps<R = QueueFileEntry> {
  fetchFn?: typeof fetch;
  sha256Fn?: (blob: Blob) => Promise<string>;
  /** پس از هر تکهٔ پذیرفته (برای نمایش پیشرفت) */
  onProgress?: (row: R, uploadedBytes: number) => void;
}

/** هر فایلی که موتور بتواند تکه‌تکه ببرد (ردیف صف عمومی، فایل صندوق خروجی چت، …) */
export type ResumableFileRow = Pick<QueueFileEntry, 'blob' | 'name' | 'sha256' | 'uploadedBytes' | 'uploadId'>;

/** ماندگار کردن پیشرفت همان فایل در انبار خودش، پیش از درخواست بعدی */
export type ResumablePersist = (changes: Partial<Pick<QueueFileEntry, 'sha256' | 'uploadedBytes' | 'uploadId'>>) => Promise<unknown>;

export async function blobSha256(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function uploadsUrl(uploadId?: string): string {
  return resolveServerUrl(`${environment.apiUrl}/uploads/${uploadId ? `${uploadId}/` : ''}`);
}

async function readJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function failureOf(res: Response, body: any): UploadOutcome {
  if (res.status === 401) return { kind: 'auth' };
  if (isServerUnreachable(res.status)) return { kind: 'retry', unreachable: true, message: `سرور در دسترس نیست (${res.status})` };
  if (res.status >= 500 || res.status === 408 || res.status === 429) {
    return { kind: 'retry', unreachable: false, message: `خطای موقت سرور در بارگذاری فایل (${res.status})` };
  }
  return { kind: 'rejected', status: res.status, body };
}

/**
 * یک فایل صف را تا کامل شدن در انبار موقت سرور می‌برد. headers: سرتیترهای کار (توکن، X-Company-ID همان کار) بی
 * Content-Type و بی Idempotency-Key (تکه‌ها با offset خودشان تکرارپذیرند).
 */
export async function uploadQueueFile(
  db: OfflineDatabase,
  row: QueueFileEntry,
  headers: Record<string, string>,
  deps: UploadDeps = {}
): Promise<UploadOutcome> {
  return uploadResumableFile(row, (changes) => db.queueFiles.update(row.id!, changes), headers, deps);
}

/**
 * همان موتور برای فایلی بیرون از جدول صف (گام ۱۱: فایل صندوق خروجی چت). `persist` پیشرفت را در انبار همان فایل
 * نگه می‌دارد تا پس از بستن برنامه از همان‌جا ادامه یابد.
 */
export async function uploadResumableFile<R extends ResumableFileRow>(
  row: R,
  persist: ResumablePersist,
  headers: Record<string, string>,
  deps: UploadDeps<R> = {}
): Promise<UploadOutcome> {
  const fetchFn = deps.fetchFn || ((...a: Parameters<typeof fetch>) => fetch(...a));
  const size = row.blob.size;
  // چکیده و شناسه پیش از نخستین درخواست ماندگار می‌شوند تا پس از بستن برنامه همان بارگذاری ادامه یابد
  if (!row.sha256 || !row.uploadId) {
    row.sha256 = row.sha256 || (await (deps.sha256Fn || blobSha256)(row.blob));
    row.uploadId = row.uploadId || newQueueOpId();
    row.uploadedBytes = 0;
    await persist({ sha256: row.sha256, uploadId: row.uploadId, uploadedBytes: 0 });
  }
  const baseHeaders: Record<string, string> = { ...headers };
  delete baseHeaders['Content-Type'];
  delete baseHeaders['Idempotency-Key'];

  const create = async (): Promise<{ offset: number; done: boolean } | UploadOutcome> => {
    const res = await fetchFn(uploadsUrl(), {
      method: 'POST',
      headers: { ...baseHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ upload_id: row.uploadId, name: row.name, size, sha256: row.sha256 }),
    });
    const body = await readJson(res);
    if (!res.ok) return failureOf(res, body);
    const status = body?.status;
    return { offset: Number(body?.received_bytes) || 0, done: status === 'complete' || status === 'taken' };
  };

  const persistOffset = async (offset: number) => {
    row.uploadedBytes = offset;
    await persist({ uploadedBytes: offset });
    deps.onProgress?.(row, offset);
  };

  let state = await create();
  if ('kind' in state) return state;
  if (state.done) {
    await persistOffset(size);
    return { kind: 'done', uploadId: row.uploadId! };
  }
  let offset = state.offset;
  await persistOffset(offset);
  let shaRestarts = 0;
  let recreated = false;
  // سقف دور برای جلوگیری از حلقهٔ بی‌پایان با پاسخ ناجور سرور
  let rounds = Math.ceil(size / RESUMABLE_CHUNK_BYTES) * 3 + 6;

  while (offset < size) {
    if (rounds-- <= 0) return { kind: 'retry', unreachable: false, message: 'بارگذاری فایل پیش نرفت — دوباره تلاش می‌شود' };
    const end = Math.min(offset + RESUMABLE_CHUNK_BYTES, size);
    const res = await fetchFn(uploadsUrl(row.uploadId), {
      method: 'PATCH',
      headers: {
        ...baseHeaders,
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${offset}-${end - 1}/${size}`,
      },
      body: row.blob.slice(offset, end),
    });
    const body = await readJson(res);
    if (res.ok) {
      offset = Number(body?.received_bytes) || 0;
      await persistOffset(offset);
      if (body?.status === 'complete' || body?.status === 'taken') break;
      continue;
    }
    if (res.status === 416 && typeof body?.received_bytes === 'number') {
      offset = body.received_bytes;
      await persistOffset(offset);
      continue;
    }
    if (res.status === 409 && body?.code === 'sha256_mismatch') {
      // سرور فایل را از اول می‌خواهد؛ بار دوم یعنی فایل محلی با چکیده‌اش نمی‌خواند ⇒ رد صریح
      if (shaRestarts++ >= 1) return { kind: 'rejected', status: 409, body };
      offset = 0;
      await persistOffset(0);
      continue;
    }
    if (res.status === 404 && !recreated) {
      // پاک‌شده در سرور (۳۰ روز) یا ناپیدا: همان شناسه از نو ساخته می‌شود (فایل محلی کامل است)
      recreated = true;
      state = await create();
      if ('kind' in state) return state;
      offset = state.done ? size : state.offset;
      await persistOffset(offset);
      continue;
    }
    return failureOf(res, body);
  }
  return { kind: 'done', uploadId: row.uploadId! };
}

/**
 * سرور بارگذاری را پیدا نکرد یا کامل ندید (کار اصلی ۴۰۰ با این کدها): بارگذاری از نو، نه رد کار.
 */
export function isStagedUploadMissing(body: any): boolean {
  // خطای اعتبارسنجی DRF ممکن است کد را در فهرست بپیچد
  const code = Array.isArray(body?.code) ? body.code[0] : body?.code;
  return code === 'upload_not_found' || code === 'upload_incomplete';
}

/** پاک کردن شناسهٔ بارگذاری ردیف‌ها تا دور بعد از نو ساخته شود (blob دست نمی‌خورد) */
export async function resetStagedUploads(db: OfflineDatabase, rows: QueueFileEntry[]): Promise<void> {
  for (const r of rows) {
    if (r.id === undefined) continue;
    await db.queueFiles.update(r.id, { uploadId: undefined, uploadedBytes: 0 });
  }
}
