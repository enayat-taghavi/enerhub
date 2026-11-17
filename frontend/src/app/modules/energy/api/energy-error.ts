import { HttpErrorResponse } from '@angular/common/http';
import { isServerUnreachable } from '../../../core/services/server-reachability';

/**
 * خطای خوانده‌شده از پاسخ سرور، برای پنل کارکنان و پرتال مشترکین.
 * قالب‌ها: `{error, message, remaining_attempts?, retry_after?, request?}` (کاروران و ثبت)،
 * `{code, detail, attempts_left?, retry_after?}` (ورود پرتال) و خطای اعتبارسنجی DRF.
 */
export interface EnergyError<R = unknown> {
  /** کد خطای کاروران یا ما (مثلاً `WRONG_OTP`)؛ خطای شبکه `OFFLINE`؛ سقف درخواست بی‌کد `THROTTLED` */
  code: string;
  message: string;
  /** تلاش‌های باقی‌مانده (`remaining_attempts` یا `attempts_left`) */
  remainingAttempts?: number;
  /** ثانیه تا تلاش بعد (بدنه‌ی پاسخ یا سرآیند Retry-After) */
  retryAfter?: number;
  request?: R;
  /** پیام هر فیلد (خطای اعتبارسنجی) */
  fields: Record<string, string>;
}

const OFFLINE_MESSAGE = 'سرور در دسترس نیست؛ پس از برقراری اتصال دوباره تلاش کنید.';
const THROTTLED_MESSAGE = 'درخواست‌ها بیش از اندازه شد؛ کمی بعد دوباره تلاش کنید.';
const KNOWN_KEYS = ['error', 'message', 'detail', 'code', 'remaining_attempts', 'attempts_left', 'retry_after', 'request'];

function firstText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length) return firstText(value[0]);
  return '';
}

function seconds(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : undefined;
}

/** خواندن یکسان خطای پاسخ سرور برای همه‌ی صفحه‌های ماژول (پنل و پرتال) */
export function readEnergyError<R = unknown>(err: unknown, fallback = 'انجام کار ناموفق بود؛ دوباره تلاش کنید.'): EnergyError<R> {
  const http = err instanceof HttpErrorResponse ? err : null;
  if (!http) return { code: 'UNKNOWN', message: fallback, fields: {} };
  const body = (http.error && typeof http.error === 'object' && !Array.isArray(http.error))
    ? http.error as Record<string, unknown> : {};
  const code = firstText(body['error']) || firstText(body['code']);
  // پاسخ ۵۰۳ خود ما (مثلاً PORTAL_CLOSED) کد دارد؛ بی‌کد یعنی به سرور نرسیدیم (کلادفلر، تونل، شبکه)
  if (isServerUnreachable(http.status) && !code) return { code: 'OFFLINE', message: OFFLINE_MESSAGE, fields: {} };
  const retryAfter = seconds(body['retry_after']) ?? seconds(http.headers?.get('Retry-After'));
  // سقف درخواست DRF پیام انگلیسی و بی‌کد دارد
  if (http.status === 429 && !code) return { code: 'THROTTLED', message: THROTTLED_MESSAGE, retryAfter, fields: {} };
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(body)) {
    if (KNOWN_KEYS.includes(key)) continue;
    const text = firstText(value);
    if (text) fields[key] = text;
  }
  const message = firstText(body['message']) || firstText(body['detail']) || Object.values(fields)[0] || fallback;
  const attempts = body['remaining_attempts'] ?? body['attempts_left'];
  return {
    code: code || `HTTP_${http.status}`,
    message,
    remainingAttempts: typeof attempts === 'number' ? attempts : undefined,
    retryAfter,
    request: body['request'] && typeof body['request'] === 'object' ? body['request'] as R : undefined,
    fields,
  };
}
