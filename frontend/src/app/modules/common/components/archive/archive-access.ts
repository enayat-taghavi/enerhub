import type { ActiveCompanyService } from '../../../../core/services/active-company.service';
import type { Company } from '../../../../core/models/company.model';
import { ARCHIVE_PERMISSION_SECTION } from '../../../../core/models/company-archive.helpers';

/** بخش مجوز مدارک محرمانه (personnel/company_access.py) */
export const ARCHIVE_CONFIDENTIAL_SECTION = 'docs_confidential';

type Level = 'none' | 'read' | 'write';

/**
 * سطح کاربر در بایگانی یک شرکت از `section_levels` فهرست شرکت‌های قابل مدیریت (طرح بایگانی، ۴.۳).
 * مدیر کل همه‌جا «نوشتن» دارد. سرور همهٔ این‌ها را دوباره می‌سنجد؛ این فقط برای پنهان کردن دکمه‌هاست.
 */
export function archiveSectionLevel(companies: ActiveCompanyService, companyId: number | null | undefined, section = ARCHIVE_PERMISSION_SECTION): Level {
  if (companies.isSuperuser) return 'write';
  if (!companyId) return 'none';
  const company = companies.manageableCompanies().find(c => c.id === companyId);
  return (company?.section_levels?.[section] as Level | undefined) ?? 'none';
}

/** شرکت‌هایی که کاربر بایگانی‌شان را می‌خواند (فهرست انتخاب شرکت صفحهٔ بایگانی) */
export function archiveReadableCompanies(companies: ActiveCompanyService): Company[] {
  const list = companies.manageableCompanies();
  if (companies.isSuperuser) return list;
  return list.filter(c => (c.section_levels?.[ARCHIVE_PERMISSION_SECTION] ?? 'none') !== 'none');
}

/**
 * شرکت صفحهٔ بایگانی: شناسهٔ `?company=` اگر خواندنی است، وگرنه شرکت فعال اگر خواندنی است، وگرنه نخستین شرکت خواندنی.
 * مدیر کل هر شناسه‌ای را می‌پذیرد.
 */
export function resolveArchiveCompanyId(companies: ActiveCompanyService, requested: number | null): number | null {
  const readable = archiveReadableCompanies(companies);
  if (requested && (companies.isSuperuser || readable.some(c => c.id === requested))) return requested;
  const active = companies.activeCompanyId;
  if (active && (companies.isSuperuser || readable.some(c => c.id === active))) return active;
  return readable[0]?.id ?? null;
}
