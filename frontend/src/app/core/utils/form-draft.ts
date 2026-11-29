import { signal } from '@angular/core';
import Dexie, { type Table } from 'dexie';

/**
 * پیش‌نویس فرمِ ثبت‌نشده روی همین دستگاه.
 * کاربر وسط فرم به صفحهٔ دیگر می‌رود یا صفحه بسته می‌شود → با برگشت، نوشته‌ها سر جایشان است.
 * برای همین صفحه‌ای که پیش‌نویس دارد پیش از خروج چیزی نمی‌پرسد.
 * کلید = کاربر + نام فرم + شناسهٔ رکورد ('new' برای ثبت تازه).
 * پاک می‌شود: ثبت موفق (finish)، «پاک کن» (discard)، خروج از حساب (clearAllFormDrafts).
 * مقدارهای ساده در localStorage؛ فایل‌های پیوستِ هنوز نفرستاده (attachments) در IndexedDB.
 */
export interface FormDraftOptions<T> {
  /** نام فرم، مثلاً 'expense-invoice' */
  form: string;
  /** شناسهٔ رکورد ویرایشی؛ خالی = فرم ثبت تازه */
  recordId?: () => string | number | null | undefined;
  userId: () => number | string | null | undefined;
  /** مقدار فعلی فرم (فقط داده‌های ساده) */
  snapshot: () => T;
  /** نشاندن مقدار پیش‌نویس روی فرم */
  apply: (value: T) => void;
  /** نسخهٔ رکورد (مثلاً updated_at)؛ اگر رکورد بعد از پیش‌نویس تغییر کرده باشد stale روشن می‌شود */
  version?: () => string | null | undefined;
  /** برگرداندن فرم به حالت اول پس از «پاک کن»؛ در پایانش دوباره start() صدا زده شود */
  reset?: () => void;
  /** فایل‌های انتخاب‌شده‌ای که هنوز به سرور نرسیده‌اند؛ با پیش‌نویس روی دستگاه می‌مانند */
  attachments?: DraftAttachmentsOptions;
}

/** یک فایل انتخاب‌شده در پیش‌نویس (Blob خام در IndexedDB) */
export interface DraftAttachment {
  /** شناسهٔ پایدار همین فایل در فرم */
  id: string;
  name: string;
  type: string;
  blob: Blob;
  /** دادهٔ سادهٔ همراه فایل (نوع سند، توضیح و ...) */
  meta?: unknown;
}

export interface DraftAttachmentsOptions {
  /** فایل‌های فعلی فرم که هنوز فرستاده نشده‌اند */
  snapshot: () => DraftAttachment[];
  /** نشاندن فایل‌های پیش‌نویس روی فرم (پس از apply مقدارها) */
  apply: (items: DraftAttachment[]) => void;
}

interface StoredDraft<T> {
  v: T;
  at: number;
  ver?: string | null;
}

interface StoredFiles {
  key: string;
  items: DraftAttachment[];
  at: number;
}

const PREFIX = 'wh_form_draft:';
const FILES_DB = 'wh_form_draft_files';

class DraftFilesDb extends Dexie {
  files!: Table<StoredFiles, string>;
  constructor() {
    super(FILES_DB);
    this.version(1).stores({ files: 'key' });
  }
}

let filesDb: DraftFilesDb | null = null;
/** همهٔ نوشتن/پاک‌کردن‌های فایل پیش‌نویس پشت هم (پاک‌سازی خروج از حساب پس از نوشتن‌های در جریان) */
let filesChain: Promise<unknown> = Promise.resolve();
function queueFiles<R>(op: () => Promise<R>): Promise<R> {
  const next = filesChain.then(op, op);
  filesChain = next.catch(() => undefined);
  return next;
}
function draftFilesDb(): DraftFilesDb | null {
  if (typeof indexedDB === 'undefined') return null;
  if (!filesDb) {
    try {
      filesDb = new DraftFilesDb();
    } catch {
      return null;
    }
  }
  return filesDb;
}

function draftKey(userId: unknown, form: string, recordId: unknown): string | null {
  if (userId === null || userId === undefined || userId === '') return null;
  const rid = recordId === null || recordId === undefined || recordId === '' ? 'new' : String(recordId);
  return `${PREFIX}${userId}:${form}:${rid}`;
}

function store(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function filesSignature(items: readonly DraftAttachment[]): string {
  return items.map(i => `${i.id}\u0001${i.name}\u0001${i.blob?.size ?? 0}\u0001${JSON.stringify(i.meta ?? null)}`).join('\u0002');
}

/** پیش‌نویس‌های فرم‌های باز همین حالا (برای شمردن پیش از خروج از حساب) */
const liveDrafts = new Set<FormDraft<unknown>>();

/**
 * شمار پیش‌نویس‌های ذخیره‌نشدهٔ این کاربر روی همین دستگاه (مقدارها و فایل‌ها)؛
 * پیش از شمردن، فرم‌های باز آخرین تغییرشان را می‌نویسند.
 */
export async function countFormDrafts(userId: number | string | null | undefined): Promise<number> {
  if (userId === null || userId === undefined || userId === '') return 0;
  liveDrafts.forEach(d => d.saveNow());
  const prefix = `${PREFIX}${userId}:`;
  const keys = new Set<string>();
  const s = store();
  if (s) {
    try {
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        if (k && k.startsWith(prefix)) keys.add(k);
      }
    } catch {}
  }
  const db = draftFilesDb();
  if (db) {
    try {
      const fileKeys = await queueFiles(() => db.files.where('key').startsWith(prefix).primaryKeys());
      fileKeys.forEach(k => keys.add(String(k)));
    } catch {}
  }
  return keys.size;
}

/** خروج از حساب: همهٔ پیش‌نویس‌های این دستگاه پاک می‌شود */
export function clearAllFormDrafts(): void {
  const s = store();
  if (s) {
    try {
      const keys: string[] = [];
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        if (k && k.startsWith(PREFIX)) keys.push(k);
      }
      keys.forEach(k => s.removeItem(k));
    } catch {}
  }
  const db = draftFilesDb();
  if (db) void queueFiles(() => db.files.clear()).catch(() => {});
}

export class FormDraft<T> {
  /** پیش‌نویس قبلی روی فرم نشست */
  readonly restored = signal(false);
  /** رکورد بعد از پیش‌نویس روی سرور تغییر کرده */
  readonly stale = signal(false);
  /** زمان ذخیرهٔ پیش‌نویسِ برگشته */
  readonly savedAt = signal<number | null>(null);
  /** فایل‌های پیوست روی این دستگاه جا نشدند (حافظه پر یا IndexedDB در دسترس نیست) */
  readonly attachmentsSaveFailed = signal(false);

  private started = false;
  private finished = false;
  /** فقط پس از دست زدن کاربر ذخیره می‌شود؛ بارگذاری‌های پس‌زمینه پیش‌نویس نمی‌سازند */
  private dirty = false;
  private baseline: string | null = null;
  private key: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** نسل start(): خواندن فایل‌های کهنه پس از start/discard تازه نادیده گرفته می‌شود */
  private generation = 0;
  /** امضای فایل‌هایی که آخرین بار روی دستگاه نوشته شد ('' = هیچ) */
  private savedFilesSig = '';
  private filesWrite: Promise<boolean> = Promise.resolve(true);
  /** آخرین نوشتن مقدارها در localStorage ممکن نشد (حافظه پر / در دسترس نیست) */
  private jsonSaveFailed = false;
  private readonly onPageHide = () => this.saveNow();

  constructor(private readonly opts: FormDraftOptions<T>) {
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this.onPageHide);
    liveDrafts.add(this as FormDraft<unknown>);
  }

  /**
   * پس از آماده شدن فرم (پیش‌فرض‌ها نشسته / رکورد خوانده شده) صدا زده شود.
   * اگر پیش‌نویسی هست روی فرم می‌نشیند و true برمی‌گرداند.
   * فایل‌های پیش‌نویس کمی بعد (از IndexedDB) می‌نشینند و restored را روشن می‌کنند.
   */
  start(): boolean {
    this.clearTimer();
    const gen = ++this.generation;
    this.key = draftKey(this.opts.userId(), this.opts.form, this.opts.recordId?.());
    this.baseline = this.serialize();
    this.started = true;
    this.finished = false;
    this.dirty = false;
    this.savedFilesSig = '';
    this.attachmentsSaveFailed.set(false);
    this.restoreFiles(gen);
    const saved = this.read();
    if (!saved) {
      this.restored.set(false);
      this.stale.set(false);
      this.savedAt.set(null);
      return false;
    }
    if (JSON.stringify(saved.v) === this.baseline) {
      this.remove();
      return false;
    }
    try {
      this.opts.apply(saved.v);
    } catch {
      return false;
    }
    const ver = this.opts.version?.() ?? null;
    this.stale.set(!!saved.ver && !!ver && saved.ver !== ver);
    this.savedAt.set(saved.at);
    this.restored.set(true);
    this.dirty = true;
    return true;
  }

  /** پس از هر تغییر (input/change روی فرم)؛ ذخیره با کمی تأخیر */
  touch(): void {
    if (!this.started || this.finished) return;
    this.dirty = true;
    this.clearTimer();
    this.timer = setTimeout(() => this.saveNow(), 500);
    // فایل تازه همان دم نوشته می‌شود تا بستن زبانه درست پس از انتخاب آن را نبرد (فقط وقتی فایل‌ها عوض شده‌اند)
    if (this.opts.attachments && draftKey(this.opts.userId(), this.opts.form, this.opts.recordId?.()) === this.key) this.saveFiles();
  }

  saveNow(): void {
    this.clearTimer();
    if (!this.started || this.finished || !this.dirty || !this.key) return;
    // پس از خروج از حساب کاربر نیست: هیچ ذخیره‌ای
    if (draftKey(this.opts.userId(), this.opts.form, this.opts.recordId?.()) !== this.key) return;
    this.saveFiles();
    const json = this.serialize();
    if (json === null) return;
    if (json === this.baseline) {
      this.remove();
      this.jsonSaveFailed = false;
      return;
    }
    const s = store();
    if (!s) {
      this.jsonSaveFailed = true;
      return;
    }
    const rec: StoredDraft<T> = { v: JSON.parse(json), at: Date.now(), ver: this.opts.version?.() ?? null };
    try {
      s.setItem(this.key, JSON.stringify(rec));
      this.jsonSaveFailed = false;
    } catch {
      // حافظه پر: پیش‌نویس ذخیره نمی‌شود و flush() این را می‌گوید
      this.jsonSaveFailed = true;
    }
  }

  /**
   * پیش از خروج از صفحه: همه‌چیز (فایل‌ها هم) روی دستگاه نوشته می‌شود.
   * false یعنی فایلی جا نشد و با خروج از دست می‌رود؛ فقط آن‌وقت صفحه باید بپرسد.
   */
  async flush(): Promise<boolean> {
    this.saveNow();
    const ok = await this.filesWrite;
    return ok && !this.attachmentsSaveFailed() && !this.jsonSaveFailed;
  }

  /** ثبت موفق: پیش‌نویس پاک و ذخیره متوقف می‌شود */
  finish(): void {
    this.clearTimer();
    this.finished = true;
    this.generation++;
    this.remove();
    this.removeFiles();
    this.restored.set(false);
    this.stale.set(false);
    this.attachmentsSaveFailed.set(false);
  }

  /** «پاک کن»: پیش‌نویس پاک و فرم به حالت اول برمی‌گردد */
  discard(): void {
    this.clearTimer();
    this.generation++;
    this.remove();
    this.removeFiles();
    this.restored.set(false);
    this.stale.set(false);
    this.savedAt.set(null);
    this.attachmentsSaveFailed.set(false);
    this.started = false;
    this.opts.reset?.();
  }

  /** در ngOnDestroy صفحه: آخرین تغییرها ذخیره می‌شود */
  destroy(): void {
    this.saveNow();
    this.clearTimer();
    liveDrafts.delete(this as FormDraft<unknown>);
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', this.onPageHide);
  }

  private serialize(): string | null {
    try {
      return JSON.stringify(this.opts.snapshot() ?? null);
    } catch {
      return null;
    }
  }

  private read(): StoredDraft<T> | null {
    const s = store();
    if (!s || !this.key) return null;
    try {
      const raw = s.getItem(this.key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && 'v' in parsed ? (parsed as StoredDraft<T>) : null;
    } catch {
      return null;
    }
  }

  private remove(): void {
    if (!this.key) return;
    try {
      store()?.removeItem(this.key);
    } catch {}
  }

  /** فایل‌های پیش‌نویس همین کلید روی فرم می‌نشینند (اگر هنوز همین نسل است) */
  private restoreFiles(gen: number): void {
    const att = this.opts.attachments;
    const db = att ? draftFilesDb() : null;
    const key = this.key;
    if (!att || !db || !key) return;
    // پس از نوشتن/پاک کردن‌های در جریان (مثلاً «پاک کن» درست پیش از start تازه) خوانده می‌شود
    queueFiles(() => db.files.get(key)).then(rec => {
      if (gen !== this.generation || this.finished || !rec?.items?.length) return;
      try {
        att.apply(rec.items);
      } catch {
        return;
      }
      this.savedFilesSig = filesSignature(rec.items);
      if (!this.restored()) this.savedAt.set(rec.at);
      this.restored.set(true);
      this.dirty = true;
    }).catch(() => {});
  }

  /** فایل‌ها فقط وقتی عوض شده‌اند دوباره نوشته می‌شوند */
  private saveFiles(): void {
    const att = this.opts.attachments;
    const key = this.key;
    if (!att || !key) return;
    let items: DraftAttachment[];
    try {
      items = (att.snapshot() ?? []).filter(i => i && i.blob instanceof Blob);
    } catch {
      return;
    }
    const sig = filesSignature(items);
    if (sig === this.savedFilesSig) return;
    const db = draftFilesDb();
    if (!db) {
      this.attachmentsSaveFailed.set(items.length > 0);
      return;
    }
    const gen = this.generation;
    const rec: StoredFiles = {
      key,
      at: Date.now(),
      items: items.map(i => ({ id: i.id, name: i.name, type: i.type, blob: i.blob, meta: i.meta ?? null })),
    };
    const write = queueFiles(() =>
      (items.length ? db.files.put(rec) : db.files.delete(key)).then(
        () => {
          if (gen === this.generation) {
            this.savedFilesSig = sig;
            this.attachmentsSaveFailed.set(false);
          }
          return true;
        },
        () => {
          if (gen === this.generation) this.attachmentsSaveFailed.set(items.length > 0);
          return items.length === 0;
        },
      ),
    );
    this.filesWrite = write;
  }

  private removeFiles(): void {
    const key = this.key;
    this.savedFilesSig = '';
    if (!this.opts.attachments || !key) return;
    const db = draftFilesDb();
    if (!db) return;
    this.filesWrite = queueFiles(() => db.files.delete(key).then(() => true, () => true));
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
