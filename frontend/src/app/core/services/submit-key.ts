import { isServerUnreachable } from './server-reachability';
import { newQueueOpId } from './offline-db';

/** نام سرتیتر کلید یکتای درخواست (سرور: core/idempotency/middleware.py) */
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

/** سرتیتر کلید یکتا برای ApiService؛ بی کلید چیزی فرستاده نمی‌شود */
export function idempotencyHeaders(key?: string | null): Record<string, string> | undefined {
  return key ? { [IDEMPOTENCY_HEADER]: key } : undefined;
}

function fileSignature(value: Blob): string {
  const file = value as File;
  return `file:${file.name ?? ''}:${value.size}:${file.lastModified ?? ''}`;
}

/** نشانی یکتای بدنه برای سنجش «همان درخواست»؛ فایل با نام، اندازه و زمان تغییرش */
function payloadFingerprint(payload: unknown): string {
  if (typeof FormData !== 'undefined' && payload instanceof FormData) {
    const parts: string[] = [];
    payload.forEach((value, key) => {
      parts.push(`${key}=${typeof value === 'string' ? value : fileSignature(value)}`);
    });
    return parts.join('\u0001');
  }
  try {
    return JSON.stringify(payload ?? null, (_k, v) =>
      (typeof Blob !== 'undefined' && v instanceof Blob) ? fileSignature(v) : v);
  } catch {
    return String(Math.random());
  }
}

/**
 * کلید یکتای یک ثبت از فرم (دستور پرداخت، شارژ تنخواه، پرداخت). اگر پاسخ سرور در راه گم شود و کاربر همان ثبت را
 * دوباره بزند، همان کلید فرستاده می‌شود و سرور همان پاسخ قبلی را برمی‌گرداند، نه سند دوم.
 * - بدنهٔ دیگر = کلید تازه (کاربر فرم را عوض کرده است)؛
 * - هر پاسخ سرور (موفق یا خطا) کلید را تازه می‌کند؛ فقط «سرور در دسترس نیست» همان کلید را نگه می‌دارد.
 */
export class SubmitKey {
  private key = newQueueOpId();
  private fingerprint: string | null = null;

  /** کلید همین بدنه؛ بدنهٔ عوض‌شده کلید تازه می‌گیرد */
  for(payload: unknown): string {
    const fp = payloadFingerprint(payload);
    if (this.fingerprint !== null && this.fingerprint !== fp) this.key = newQueueOpId();
    this.fingerprint = fp;
    return this.key;
  }

  /** پس از پاسخ: موفق یا خطای سرور ⇒ کلید تازه؛ قطع ارتباط ⇒ همان کلید برای تلاش دوباره */
  settle(err?: unknown): void {
    const status = (err as { status?: unknown } | undefined)?.status;
    if (err !== undefined && typeof status === 'number' && isServerUnreachable(status)) return;
    this.key = newQueueOpId();
    this.fingerprint = null;
  }
}
