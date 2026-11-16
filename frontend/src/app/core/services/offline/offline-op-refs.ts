import { OfflineDatabase, SyncQueueEntry, newQueueOpId } from '../offline-db';

/**
 * وابستگی کارهای صف (طرح آفلاین‌محور، گام ۳)
 *
 * کار ساختی که آفلاین در صف رفته به صفحه یک شناسهٔ موقت منفی می‌دهد (‎-id‎ ردیف صف). کار بعدی که همان
 * شناسهٔ موقت را در مسیر یا بدنه دارد هنگام ثبت در صف به نشانهٔ {{op:<opId>.id}} تبدیل می‌شود و
 * dependsOn می‌گیرد. هنگام ارسال، نشانه‌ها از نتیجهٔ کار ساخت (جدول opResults) پر می‌شوند.
 *
 * قاعدهٔ داده: هیچ کاری بی‌صدا حذف نمی‌شود. کاری که پیش‌نیازش هنوز در صف است در نوبت می‌ماند؛
 * کاری که پیش‌نیازش به‌طور قطعی رد شده (در صندوق خطاها) با پیام روشن به صندوق خطاها می‌رود؛ کاری که پیش‌نیازش
 * پیدا نمی‌شود در صف می‌ماند و فقط پیام «پیش‌نیاز پیدا نشد» می‌گیرد (بی‌پاسخ سرور هیچ ردیفی از صف بیرون نمی‌رود).
 */

export const PREREQ_REJECTED_MESSAGE_FA = 'کار پیش‌نیاز رد شد؛ این کار فرستاده نشد';
export const PREREQ_MISSING_MESSAGE_FA = 'کار پیش‌نیاز پیدا نشد؛ این کار در صف ماند';
export const PREREQ_WAIT_MESSAGE_FA = 'منتظر کار پیش‌نیاز';
/** کد وضعیت ردیف صندوق خطا برای کاری که به‌خاطر پیش‌نیاز فرستاده نشد (Failed Dependency؛ تصمیم محلی، نه پاسخ سرور) */
export const PREREQ_FAILED_STATUS = 424;

const PLACEHOLDER_RE = /\{\{op:([^{}.]+)\.id\}\}/g;
const WHOLE_PLACEHOLDER_RE = /^\{\{op:([^{}.]+)\.id\}\}$/;
const NEGATIVE_INT_RE = /^-\d+$/;
/** فقط فیلدهای شناسه (id، *_id، *_ids، *Id، *Ids)؛ عدد منفی در فیلد دیگر (مثل مقدار یا مبلغ) دست نمی‌خورد */
const ID_KEY_RE = /(^id$|_ids?$|Ids?$)/;

export type RefValue = number | string;

export function opPlaceholder(opId: string): string {
  return `{{op:${opId}.id}}`;
}

/** برگ مسیر یا بدنه: مقدار جایگزین را برمی‌گرداند (همان مقدار یعنی بدون تغییر) */
type RefLeaf = (value: unknown, key: string | null, inUrl: boolean) => unknown;

/**
 * پیمایش عمیق یگانهٔ مسیر (بخش‌های path، بدون querystring) و بدنهٔ یک کار صف. ورودی را هرگز تغییر نمی‌دهد؛
 * فقط اگر برگی عوض شد نسخهٔ تازه می‌سازد. آرایه کلید پدرش را نگه می‌دارد (مثل item_ids).
 */
export function walkRequestRefs(url: string, body: unknown, leaf: RefLeaf): { url: string; body: unknown; changed: boolean } {
  let changed = false;
  const visit = (v: unknown, key: string | null): unknown => {
    if (Array.isArray(v)) return v.map((x) => visit(x, key));
    if (v && typeof v === 'object') {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) return v;
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as object)) out[k] = visit((v as Record<string, unknown>)[k], k);
      return out;
    }
    const r = leaf(v, key, false);
    if (r !== v) changed = true;
    return r;
  };
  const src = url || '';
  const q = src.indexOf('?');
  const path = q >= 0 ? src.slice(0, q) : src;
  const query = q >= 0 ? src.slice(q) : '';
  const newPath = path
    .split('/')
    .map((seg) => {
      const r = leaf(seg, null, true);
      if (r !== seg) changed = true;
      return String(r);
    })
    .join('/');
  const newBody = body === null || body === undefined ? body : visit(body, null);
  return changed ? { url: newPath + query, body: newBody, changed } : { url, body, changed };
}

/** شناسهٔ موقت منفی در این برگ (بخش مسیر یا فیلد شناسهٔ بدنه)؛ وگرنه undefined */
function tempIdAt(value: unknown, key: string | null, inUrl: boolean): number | undefined {
  if (inUrl) return typeof value === 'string' && NEGATIVE_INT_RE.test(value) ? Number(value) : undefined;
  if (!key || !ID_KEY_RE.test(key)) return undefined;
  if (typeof value === 'number' && Number.isInteger(value) && value < 0) return value;
  if (typeof value === 'string' && NEGATIVE_INT_RE.test(value)) return Number(value);
  return undefined;
}

export function collectTempIds(url: string, body: unknown): number[] {
  const found = new Set<number>();
  walkRequestRefs(url, body, (v, k, inUrl) => {
    const t = tempIdAt(v, k, inUrl);
    if (t !== undefined) found.add(t);
    return v;
  });
  return [...found];
}

/** جایگزینی شناسه‌های موقت با نشانه یا شناسهٔ سروری (شناسهٔ موقت بی‌جایگزین دست نمی‌خورد) */
export function replaceTempIds(url: string, body: unknown, map: Map<number, RefValue>) {
  return walkRequestRefs(url, body, (v, k, inUrl) => {
    const t = tempIdAt(v, k, inUrl);
    if (t === undefined || !map.has(t)) return v;
    const r = map.get(t)!;
    return typeof v === 'string' ? String(r) : r;
  });
}

export function collectPlaceholderOpIds(url: string, body: unknown): string[] {
  const found = new Set<string>();
  walkRequestRefs(url, body, (v) => {
    if (typeof v === 'string') for (const m of v.matchAll(PLACEHOLDER_RE)) found.add(m[1]);
    return v;
  });
  return [...found];
}

/** پر کردن نشانه‌ها؛ نشانه‌ای که کل مقدار است با خود شناسه (عدد) جایگزین می‌شود */
export function fillPlaceholders(url: string, body: unknown, results: Map<string, RefValue>) {
  return walkRequestRefs(url, body, (v) => {
    if (typeof v !== 'string' || !v.includes('{{op:')) return v;
    const whole = WHOLE_PLACEHOLDER_RE.exec(v);
    if (whole && results.has(whole[1])) return results.get(whole[1]);
    return v.replace(PLACEHOLDER_RE, (all, op: string) => (results.has(op) ? String(results.get(op)) : all));
  });
}

/**
 * شناسهٔ موقتی که صفحه برای این کار ساخت دیده است (همان قاعدهٔ offline.interceptor):
 * فقط POST بی‌شناسه در بدنه؛ tempId صریح ردیف، وگرنه ‎-id‎.
 */
export function createRowTempId(row: SyncQueueEntry): number | undefined {
  if ((row.method || '').toUpperCase() !== 'POST') return undefined;
  if (row.body && typeof row.body === 'object' && (row.body as any).id) return undefined;
  if (typeof row.tempId === 'number') return row.tempId;
  return row.id ? -row.id : undefined;
}

/** شناسهٔ ساخته‌شده از پاسخ JSON سرور (عدد یا رشتهٔ غیرخالی) */
export function extractCreatedId(json: unknown): RefValue | undefined {
  const id = json && typeof json === 'object' ? (json as any).id : undefined;
  if (typeof id === 'number' && Number.isFinite(id)) return id;
  if (typeof id === 'string' && id) return id;
  return undefined;
}

/**
 * هنگام ثبت در صف: شناسهٔ موقتِ کار ساختی که هنوز در صف است ⇒ نشانه + dependsOn؛
 * کار ساختی که پیش‌تر پذیرفته شده ⇒ همان شناسهٔ سروری. شناسهٔ ناشناخته دست نمی‌خورد (هنگام ارسال دوباره سنجیده می‌شود).
 */
export async function linkTempIdsForEnqueue(
  db: OfflineDatabase,
  url: string,
  body: unknown
): Promise<{ url: string; body: unknown; dependsOn?: string[] }> {
  const temps = collectTempIds(url, body);
  if (temps.length === 0) return { url, body };
  const map = new Map<number, RefValue>();
  const deps = new Set<string>();
  for (const t of temps) {
    try {
      const row = await db.syncQueue.get(-t);
      if (row && row.opId && createRowTempId(row) === t) {
        map.set(t, opPlaceholder(row.opId));
        deps.add(row.opId);
        continue;
      }
      const done = await db.opResults.where('tempId').equals(t).first();
      if (done) map.set(t, done.serverId);
    } catch (e) {
      console.warn('[OfflineSync] ⚠️ پیوند شناسهٔ موقت هنگام ثبت در صف ممکن نشد؛ هنگام ارسال دوباره سنجیده می‌شود', e);
    }
  }
  if (map.size === 0) return { url, body };
  const r = replaceTempIds(url, body, map);
  return deps.size > 0 ? { url: r.url, body: r.body, dependsOn: [...deps] } : { url: r.url, body: r.body };
}

/** وضعیت کارهای یک دیتابیس در یک دور ارسال */
export interface QueueRoundRefs {
  /** ردیف‌های pending/failed خوانده‌شدهٔ همین دور */
  rows: SyncQueueEntry[];
  /** شناسهٔ ردیف‌هایی که در این اجرا فرستاده یا رد شدند */
  finished: Set<number>;
  /** opId → شناسهٔ سروری (در حافظه؛ نسخهٔ ماندگار در opResults) */
  results: Map<string, RefValue>;
  /** opId کارهایی که در این اجرا رد شدند */
  rejectedOps: Set<string>;
}

export function newQueueRoundRefs(): QueueRoundRefs {
  return { rows: [], finished: new Set(), results: new Map(), rejectedOps: new Set() };
}

/** آیا ردیف دیگری از همین دور (هنوز تمام‌نشده) به نتیجهٔ این کار ساخت نیاز دارد؟ (با نشانه یا شناسهٔ موقت خام) */
export function hasWaitingDependents(ctx: QueueRoundRefs, creator: SyncQueueEntry, opId: string, tempId: number): boolean {
  return ctx.rows.some(
    (r) =>
      r !== creator &&
      !(r.id && ctx.finished.has(r.id)) &&
      (collectPlaceholderOpIds(r.url, r.body).some((op) => op === opId || !!creator.aliasOpIds?.includes(op)) ||
        collectTempIds(r.url, r.body).includes(tempId))
  );
}

/** wait: ردیف در صف و در نوبت می‌ماند؛ messageFa (اگر باشد) به‌عنوان lastError دیدنی ثبت می‌شود. */
export type RefPrepResult =
  | { kind: 'ready' }
  | { kind: 'wait'; messageFa?: string }
  | { kind: 'blocked'; messageFa: string };

async function prereqState(
  db: OfflineDatabase,
  ctx: QueueRoundRefs,
  opId: string
): Promise<'wait' | 'rejected' | 'missing' | 'done'> {
  if (ctx.rejectedOps.has(opId)) return 'rejected';
  if (ctx.rows.some((r) => (r.opId === opId || r.aliasOpIds?.includes(opId)) && !(r.id && ctx.finished.has(r.id)))) {
    return 'wait';
  }
  if (await db.syncQueue.filter((r) => r.opId === opId || !!r.aliasOpIds?.includes(opId)).first()) return 'wait';
  if (await db.syncErrors.filter((e) => e.opId === opId).first()) return 'rejected';
  // مسابقه با تب/دور دیگر: ممکن است همین حالا پذیرفته و نتیجه‌اش ثبت شده باشد
  const stored = await db.opResults.get(opId);
  if (stored) {
    ctx.results.set(opId, stored.serverId);
    return 'done';
  }
  return 'missing';
}

/** پیام‌های «انتظار» خود صف؛ این‌ها نشانهٔ تلاش ارسال نیستند. */
function isWaitMessage(msg?: string): boolean {
  return msg === PREREQ_WAIT_MESSAGE_FA || msg === PREREQ_MISSING_MESSAGE_FA;
}

/**
 * پیش از ارسال یک کار: شناسه‌های موقت خام (ردیف قدیمی) را به نشانه، و نشانه‌ها را به شناسهٔ سروری تبدیل می‌کند
 * و نسخهٔ نهایی را پیش از ارسال در صف ذخیره می‌کند. ردیفی که نشانه دارد هرگز فرستاده نشده؛ ردیفی که شناسهٔ خامش
 * عوض شد و پیش‌تر تلاش شده بود opId تازه می‌گیرد (کلید قبلی با بدنهٔ دیگر روی سرور ۴۰۹ می‌گرفت).
 */
export async function prepareEntryRefs(entry: SyncQueueEntry, db: OfflineDatabase, ctx: QueueRoundRefs): Promise<RefPrepResult> {
  let url = entry.url;
  let body: unknown = entry.body;
  let rawRewritten = false;
  try {
    const temps = collectTempIds(url, body);
    if (temps.length > 0) {
      const map = new Map<number, RefValue>();
      for (const t of temps) {
        const creator = ctx.rows.find((r) => r !== entry && createRowTempId(r) === t);
        if (creator) {
          if (!creator.opId) return { kind: 'wait' };
          map.set(t, opPlaceholder(creator.opId));
          continue;
        }
        const done = await db.opResults.where('tempId').equals(t).first();
        if (done) map.set(t, opPlaceholder(done.opId));
      }
      if (map.size > 0) {
        const r = replaceTempIds(url, body, map);
        url = r.url;
        body = r.body;
        rawRewritten = true;
      }
    }

    const ops = collectPlaceholderOpIds(url, body);
    if (ops.length === 0 && !rawRewritten) return { kind: 'ready' };

    let waiting = false;
    let missing = false;
    for (const op of ops) {
      if (ctx.results.has(op)) continue;
      const stored = await db.opResults.get(op);
      if (stored) {
        ctx.results.set(op, stored.serverId);
        continue;
      }
      const state = await prereqState(db, ctx, op);
      if (state === 'done') continue;
      if (state === 'rejected') return { kind: 'blocked', messageFa: PREREQ_REJECTED_MESSAGE_FA };
      if (state === 'missing') missing = true;
      else waiting = true;
    }
    // پیش‌نیاز ناپیدا (لغو شده، یا پذیرفته بی‌شناسهٔ قابل خواندن): بی‌پاسخ سرور بیرون نمی‌رود، با پیام دیدنی می‌ماند
    if (missing) return { kind: 'wait', messageFa: PREREQ_MISSING_MESSAGE_FA };
    if (waiting) return { kind: 'wait', messageFa: PREREQ_WAIT_MESSAGE_FA };

    const filled = fillPlaceholders(url, body, ctx.results);
    const changes: Partial<SyncQueueEntry> = { url: filled.url, body: filled.body };
    const attemptedBefore =
      (entry.retryCount || 0) > 0 || entry.status === 'failed' || (!!entry.lastError && !isWaitMessage(entry.lastError));
    if (rawRewritten && attemptedBefore) {
      // کلید تازه برای بدنهٔ تازه؛ کلید قبلی نام مستعار می‌ماند تا وابسته‌هایی که به آن اشاره دارند پر شوند
      changes.opId = newQueueOpId();
      if (entry.opId) changes.aliasOpIds = [...(entry.aliasOpIds || []), entry.opId];
    }
    if (entry.id) await db.syncQueue.update(entry.id, changes);
    Object.assign(entry, changes);
    return { kind: 'ready' };
  } catch (e) {
    console.warn(`[OfflineSync] ⚠️ آماده‌سازی پیش‌نیاز کار ${entry.id} ممکن نشد؛ در صف ماند`, e);
    return { kind: 'wait' };
  }
}
