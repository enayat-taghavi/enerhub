import { IconName } from '../../shared/icons/icon-registry';
import { STATUS_ICONS } from '../../shared/icons/semantic-icons';

/** فرهنگ آیکون معنایی ماژول بهینه‌سازی مصرف گاز (نام خام رجیستری فقط همین‌جا) */
export const ENERGY_ICONS = {
  enroll: 'user-plus',
  requests: 'list',
  karvar: 'link',
  subscriber: 'user',
  password: 'key',
  simulator: 'shield',
  targetImport: 'upload',
  targets: 'users',
  coverage: 'bar-chart-2',
  consumption: 'activity',
} as const satisfies Record<string, IconName>;

/** آیکون وضعیت ثبت مشترک هدف */
export const TARGET_REGISTRATION_ICONS = {
  all: STATUS_ICONS.all,
  covered: STATUS_ICONS.approved,
  pending: STATUS_ICONS.pending,
  none: 'circle',
} as const satisfies Record<string, IconName>;

/** آیکون هر وضعیت درخواست ثبت، از فرهنگ وضعیت‌های هسته */
export const ENROLLMENT_STATUS_ICONS = {
  all: STATUS_ICONS.all,
  pending: STATUS_ICONS.pending,
  verified: STATUS_ICONS.approved,
  expired: STATUS_ICONS.error,
  voided: STATUS_ICONS.rejected,
} as const satisfies Record<string, IconName>;
