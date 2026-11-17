import { CanDeactivateFn } from '@angular/router';

/** صفحه‌ای از ماژول که پیش از ترک، تغییر ذخیره‌نشده را با پنجره‌ی تأیید مشترک می‌پرسد */
export interface EnergyLeaveAware {
  confirmLeave(): Promise<boolean> | boolean;
}

export const energyLeaveGuard: CanDeactivateFn<EnergyLeaveAware> = (component) =>
  component ? component.confirmLeave() : true;
