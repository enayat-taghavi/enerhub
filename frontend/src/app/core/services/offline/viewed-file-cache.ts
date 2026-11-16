/**
 * کش فایل‌های دیده‌شده در Cache Storage تا پیوستی که کاربر یک بار باز کرده آفلاین هم خوانده شود (طرح ۳.۸).
 * - یک سازنده برای همهٔ کش‌های فایل (صدای چت، بندانگشتی چت، فایل کامل پیوست‌ها)؛ کد تکراری نداریم.
 * - کلید شامل شناسهٔ کاربر است تا کاربر دیگرِ همان دستگاه هرگز آن را نخواند.
 * - این فقط رونوشت فایل سرور است و هرگز تنها نسخه نیست (فایل‌های صف ارسال در IndexedDB می‌مانند،
 *   نه اینجا)؛ پس کنار گذاشتن ردیف به خاطر سقف تعداد، سقف حجم یا عمر مجاز است و داده‌ای گم نمی‌شود.
 * - کنار گذاشتن فقط هنگام ذخیرهٔ ردیف تازه رخ می‌دهد؛ خواندن هرگز چیزی پاک نمی‌کند.
 * - بدون `caches` (jsdom، مرورگر قدیمی) هیچ کاری نمی‌کند.
 */
/**
 * Cache Storage names holding copies of files the user has seen (chat voice, chat thumbnails, viewed files).
 * A hard cache reset keeps them: they are the user's offline reading, not app code.
 */
export const USER_FILE_CACHE_NAMES: readonly string[] = ['viewed-files-v1', 'chat-audio-v1', 'chat-thumbs-v1'];

export interface ViewedFileCacheConfig {
  /** نام Cache Storage */
  cacheName: string;
  /** پیشوند کلید ساختگی، مثل `/__chat-audio__` */
  keyPrefix: string;
  /** کلید فهرست ترتیب ورود در localStorage */
  indexKey: string;
  /** سقف تعداد ردیف */
  maxEntries: number;
  /** سقف جمع حجم (بایت)؛ نبودن = بی‌سقف */
  maxBytes?: number;
  /** عمر بیشینه (میلی‌ثانیه) از آخرین ذخیره؛ نبودن = بی‌سقف */
  maxAgeMs?: number;
  /** نوع پیش‌فرض محتوا وقتی Blob نوع ندارد */
  defaultType: string;
}

export interface ViewedFileCache {
  put(userId: number | string | null | undefined, fileId: string, blob: Blob): Promise<void>;
  get(userId: number | string | null | undefined, fileId: string): Promise<Blob | null>;
  has(userId: number | string | null | undefined, fileId: string): Promise<boolean>;
}

interface IndexEntry { k: string; t: number; s?: number }

function cacheApi(): CacheStorage | null {
  try {
    return typeof caches !== 'undefined' && caches ? caches : null;
  } catch {
    return null;
  }
}

function validUser(userId: number | string | null | undefined): userId is number | string {
  return userId !== null && userId !== undefined && String(userId) !== '';
}

export function createViewedFileCache(cfg: ViewedFileCacheConfig): ViewedFileCache {
  const cacheKey = (userId: number | string, fileId: string): string =>
    `${cfg.keyPrefix}/${encodeURIComponent(String(userId))}/${encodeURIComponent(fileId)}`;

  const readIndex = (): IndexEntry[] => {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(cfg.indexKey) : null;
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((e) => e && typeof e.k === 'string') : [];
    } catch {
      return [];
    }
  };

  const writeIndex = (index: IndexEntry[]): void => {
    try {
      localStorage.setItem(cfg.indexKey, JSON.stringify(index));
    } catch { /* فهرست اختیاری است */ }
  };

  const match = async (userId: number | string | null | undefined, fileId: string): Promise<Response | null> => {
    const store = cacheApi();
    if (!store || !validUser(userId) || !fileId) return null;
    try {
      const cache = await store.open(cfg.cacheName);
      return (await cache.match(cacheKey(userId, fileId))) || null;
    } catch {
      return null;
    }
  };

  // ذخیره‌ها پشت سر هم اجرا می‌شوند تا دو ذخیرهٔ هم‌زمان فهرست همدیگر را بازنویسی نکنند
  let putChain: Promise<void> = Promise.resolve();

  const putNow = async (userId: number | string | null | undefined, fileId: string, blob: Blob): Promise<void> => {
    const store = cacheApi();
    if (!store || !validUser(userId) || !fileId || !blob) return;
    const size = Number(blob.size) || 0;
    if (cfg.maxBytes !== undefined && size > cfg.maxBytes) return;
    try {
      const cache = await store.open(cfg.cacheName);
      const key = cacheKey(userId, fileId);
      await cache.put(key, new Response(blob, { headers: { 'Content-Type': blob.type || cfg.defaultType } }));
      const now = Date.now();
      const index = readIndex().filter((e) => e.k !== key);
      index.push({ k: key, t: now, s: size });
      const evict = async (entry: IndexEntry | undefined) => {
        if (entry) await cache.delete(entry.k);
      };
      if (cfg.maxAgeMs !== undefined) {
        while (index.length > 1 && now - index[0].t > cfg.maxAgeMs) await evict(index.shift());
      }
      while (index.length > cfg.maxEntries) await evict(index.shift());
      if (cfg.maxBytes !== undefined) {
        let total = index.reduce((sum, e) => sum + (Number(e.s) || 0), 0);
        while (index.length > 1 && total > cfg.maxBytes) {
          const oldest = index.shift();
          total -= Number(oldest?.s) || 0;
          await evict(oldest);
        }
      }
      writeIndex(index);
    } catch { /* کش اختیاری است؛ شکست در ذخیره هرگز نمایش را خراب نمی‌کند */ }
  };

  return {
    put(userId, fileId, blob) {
      const run = putChain.then(() => putNow(userId, fileId, blob));
      putChain = run.catch(() => undefined);
      return run;
    },

    async get(userId, fileId) {
      const hit = await match(userId, fileId);
      if (!hit) return null;
      try {
        return await hit.blob();
      } catch {
        return null;
      }
    },

    async has(userId, fileId) {
      return Boolean(await match(userId, fileId));
    },
  };
}

/** فایل کامل پیوست‌هایی که کاربر باز یا دانلود کرده: ۳۰ روز، تا ۲۰۰ مگابایت و ۵۰۰ فایل */
export const VIEWED_FILE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const VIEWED_FILE_MAX_BYTES = 200 * 1024 * 1024;
export const VIEWED_FILE_MAX_ENTRIES = 500;

export const viewedFiles: ViewedFileCache = createViewedFileCache({
  cacheName: 'viewed-files-v1',
  keyPrefix: '/__viewed-file__',
  indexKey: 'viewed_file_cache_index_v1',
  maxEntries: VIEWED_FILE_MAX_ENTRIES,
  maxBytes: VIEWED_FILE_MAX_BYTES,
  maxAgeMs: VIEWED_FILE_MAX_AGE_MS,
  defaultType: 'application/octet-stream',
});
