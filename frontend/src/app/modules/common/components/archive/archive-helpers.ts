import { isServerUnreachable } from '../../../../core/services/server-reachability';
import { findSimilarTypes } from '../../../../core/models/company-archive.helpers';
import { ArchiveDocumentType, ArchiveExpiryStatus } from '../../../../core/models/company-archive.model';

/** کلاس‌های رنگی نشان وضعیت انقضا (مشترک بین فهرست و صفحهٔ جزئیات). */
export function expiryChipClass(status: ArchiveExpiryStatus | null | undefined): string {
  switch (status) {
    case 'expired':
      return 'bg-rose-50 text-rose-700 border-rose-200';
    case 'expiring_soon':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'valid':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'permanent':
    default:
      return 'bg-surface-muted text-fg-muted border-line';
  }
}

/** نوع‌های مشابه (نخست دقیقاً همنام) برای چیپ‌های هشدار تکراری هنگام ساخت نوع تازه. */
export function similarTypeChips(types: ArchiveDocumentType[], title: string): ArchiveDocumentType[] {
  const matches = findSimilarTypes(types, title);
  return matches.exact ? [matches.exact, ...matches.similar] : matches.similar;
}

/** پیام خطای قابل‌نمایش از پاسخ API. */
export function extractApiErrorMessage(err: any, fallback: string): string {
  const body = err?.error;
  if (typeof body === 'string' && body.trim()) return body.trim();
  if (body && typeof body === 'object') {
    for (const key of ['detail', 'error', 'message']) {
      if (typeof body[key] === 'string' && body[key].trim()) return body[key].trim();
    }
    for (const value of Object.values(body)) {
      if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim()) {
        return value[0].trim();
      }
      if (typeof value === 'string' && value.trim()) {
        return value.trim();
      }
    }
  }
  if (typeof err?.message === 'string' && err.message.trim()) return err.message.trim();
  return fallback;
}

/** پیام خطای بارگذاری: اگر سرور در دسترس نیست (مثل خطاهای ۵۲۰ تا ۵۳۰ تونل) پیام اتصال، وگرنه پیام API. */
export function archiveLoadErrorMessage(err: any, fallback: string): string {
  if (typeof err?.status === 'number' && isServerUnreachable(err.status)) {
    return 'سرور در دسترس نیست؛ اتصال را بررسی کنید و دوباره تلاش کنید.';
  }
  return extractApiErrorMessage(err, fallback);
}
