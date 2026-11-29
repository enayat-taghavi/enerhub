import { CanDeactivateFn } from '@angular/router';
import { CompaniesManagementComponent } from './companies';

/**
 * پیش از خروج از استودیوی شرکت پیش‌نویس (با لوگوی انتخاب‌شده) روی دستگاه نوشته می‌شود.
 * فقط اگر لوگو روی دستگاه جا نشد، پیش از خروج پرسیده می‌شود.
 */
export const companiesLeaveGuard: CanDeactivateFn<CompaniesManagementComponent> = (component) =>
  component ? component.confirmLeave() : true;
