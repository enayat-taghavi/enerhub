import type { ArchiveExpiryStatus, ArchiveLevel, ArchiveLevelFilter, ArchiveTypeScope } from './company-archive.model';

/**
 * متن‌های فارسی بایگانی مدارک، یک منبع برای همهٔ صفحه‌ها و تب استودیو (طرح Documents/Company_Archive، ۴.۱۱).
 * متن کامل هر دکمه در `title` و `aria-label` می‌آید؛ برچسب دیدنی کوتاه است.
 */
export const ARCHIVE_TEXTS = {
  pageTitle: 'بایگانی',
  addDocument: 'افزودن مدرک',
  refresh: 'به‌روزرسانی',
  types: 'نوع‌ها',
  typesTitle: 'نوع‌های مدرک',
  newVersion: 'نسخهٔ تازه',
  restore: 'برگرداندن',
  remove: 'حذف',
  camera: 'دوربین',
  newType: 'نوع تازه…',
  docNumber: 'شماره',
  documentsTab: 'مدارک',
  deletedTab: 'حذف‌شده‌ها',
  supersededTab: 'نسخه‌های قبلی',
  versions: 'نسخه‌ها',
  queued: 'در صف',
  expiringSoon: 'نزدیک انقضا',
  confidential: 'محرمانه',
  onlineOnly: 'فقط در حالت برخط',
  duplicateType: (name: string) => `این نوع از قبل هست: «${name}»`,
  confirmDelete: (title: string) => `مدرک «${title}» به حذف‌شده‌ها می‌رود و قابل برگرداندن است.`,
} as const;

/** برچسب سطح مدرک و دکمه‌های فیلتر سطح */
export const ARCHIVE_LEVEL_LABELS: Record<ArchiveLevelFilter, string> = {
  company: 'شرکت',
  project: 'پروژه',
  section: 'بخش',
  all: 'همه',
};

/** ترتیب دکمه‌های فیلتر سطح */
export const ARCHIVE_LEVEL_FILTERS: readonly ArchiveLevelFilter[] = ['company', 'project', 'section', 'all'];

/** برچسب سطح نوع تازهٔ کاربر (سه گزینه؛ پروژه و بخش یک گزینه‌اند) */
export const ARCHIVE_TYPE_SCOPE_LABELS: Record<ArchiveTypeScope, string> = {
  company: 'شرکت',
  project: 'پروژه و بخش',
  all: 'همه',
};

/** برچسب وضعیت انقضا */
export const ARCHIVE_EXPIRY_LABELS: Record<ArchiveExpiryStatus, string> = {
  permanent: 'دائمی',
  valid: 'معتبر',
  expiring_soon: 'نزدیک انقضا',
  expired: 'منقضی',
};

/** نام سطح یک مدرک برای ستون «سطح»: «شرکت»، نام پروژه، یا «نام پروژه / نام بخش» */
export function archiveLevelText(doc: { level: ArchiveLevel; project_name: string | null; section_name: string | null }): string {
  if (doc.level === 'section') return [doc.project_name, doc.section_name].filter(Boolean).join(' / ') || ARCHIVE_LEVEL_LABELS.section;
  if (doc.level === 'project') return doc.project_name || ARCHIVE_LEVEL_LABELS.project;
  return ARCHIVE_LEVEL_LABELS.company;
}
