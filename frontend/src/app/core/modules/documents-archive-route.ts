import { inject } from '@angular/core';
import { Router, UrlTree } from '@angular/router';
import { ARCHIVE_PERMISSION_SECTION } from '../models/company-archive.helpers';
import { ActiveCompanyService } from '../services/active-company.service';

/** تب «مدارک» استودیوی شرکت (هسته)؛ بایگانی مدارک ماژول‌ها بخش مشارکتی همین تب است */
export const COMPANY_DOCUMENTS_TAB = 'documents';

/** تب «پروژه‌ها و بخش‌ها» استودیوی شرکت (هسته) و بخش مجوز همان تب */
export const COMPANY_PROJECTS_TAB = 'projects';

/** صفحهٔ «بایگانی» در پوستهٔ شرکت‌ها (مسیر هسته) */
export const ARCHIVE_URL = '/app/archive';

/**
 * نشانی یک تب استودیو. حالت محدود (/app/companies) است؛ CompaniesManageGuard مدیر کل را
 * با همان شناسه و query به حالت کامل (/app/operations/companies) می‌فرستد. بی شرکت: فهرست شرکت‌ها.
 */
export function companyStudioTabUrlTree(router: Router, companyId: number | null | undefined, tab: string): UrlTree {
  return companyId
    ? router.createUrlTree(['/app/companies', companyId], { queryParams: { tab } })
    : router.createUrlTree(['/app/companies']);
}

export function companyDocumentsUrlTree(router: Router, companyId: number | null | undefined): UrlTree {
  return companyStudioTabUrlTree(router, companyId, COMPANY_DOCUMENTS_TAB);
}

/** نشانی صفحهٔ «بایگانی» با شرکت انتخاب‌شده (`?company=`)؛ بی شرکت، صفحه شرکت فعال را برمی‌گزیند */
export function archiveUrlTree(router: Router, companyId: number | null | undefined): UrlTree {
  return router.createUrlTree([ARCHIVE_URL], companyId ? { queryParams: { company: companyId } } : {});
}

/**
 * هدایت نشانی‌های قدیمی بایگانی اسناد شرکت: به صفحهٔ «بایگانی» (شرکت فعال یا نخستین شرکتی که بایگانی‌اش خوانده می‌شود)؛
 * اگر کاربر بایگانی هیچ شرکتی را نمی‌خواند، به تب مدارک استودیو
 * (شرکت مقصد: companyDocumentsTargetId؛ مثلاً دارندهٔ فقط «مدارک پایه»).
 */
export function redirectToCompanyDocuments(): UrlTree {
  const companies = inject(ActiveCompanyService, { optional: true });
  const router = inject(Router);
  const archiveTarget = companies?.companySectionTargetId(ARCHIVE_PERMISSION_SECTION);
  if (archiveTarget) {
    return archiveUrlTree(router, archiveTarget);
  }
  return companyDocumentsUrlTree(router, companies?.companyDocumentsTargetId());
}

/** هدایت صفحهٔ سراسری قدیمی «پروژه‌ها و بخش‌ها» به تب همین نام در استودیوی شرکت فعال (یا نخستین شرکت قابل خواندن) */
export function redirectToCompanyProjects(): UrlTree {
  const companies = inject(ActiveCompanyService, { optional: true });
  return companyStudioTabUrlTree(inject(Router), companies?.companySectionTargetId(COMPANY_PROJECTS_TAB), COMPANY_PROJECTS_TAB);
}
