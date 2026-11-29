/**
 * UUID نسخه ۴ تصادفی.
 *
 * `crypto.randomUUID` فقط در بستر امن (https/localhost) وجود دارد و سرور توسعه
 * روی IP محلی http است؛ بدون این جایگزین، آن محیط می‌شکست.
 */
export function randomUuid(): string {
  const c: any = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c?.getRandomValues) {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  // نسخه ۴ و variant مطابق RFC 4122 — سرور با uuid.UUID اعتبارسنجی می‌کند
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const DEVICE_ID_KEY = 'wh_device_id';
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
let cachedDeviceId: string | null = null;

/**
 * شناسهٔ پنهان و ماندگار همین مرورگر/برنامه برای هشدارهای امنیتی ورود (`accounts/login_alerts.py`).
 * با خروج از حساب پاک نمی‌شود؛ پاک کردن دادهٔ مرورگر آن را «دستگاه تازه» می‌کند.
 */
export function getDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId;
  let id = '';
  try {
    id = localStorage.getItem(DEVICE_ID_KEY) || '';
  } catch {}
  if (!DEVICE_ID_RE.test(id)) {
    id = randomUuid();
    try {
      localStorage.setItem(DEVICE_ID_KEY, id);
    } catch {}
  }
  cachedDeviceId = id;
  return id;
}

/** فقط برای تست */
export function resetDeviceIdCacheForTest(): void {
  cachedDeviceId = null;
}
