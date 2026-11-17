import { ModuleNavItem } from '../../core/modules/module-contract';
import { ENERGY_ICONS } from './energy-icons';

export const ENERGY_SYSTEM_NAV_ITEMS: ModuleNavItem[] = [
  { id: 'requests', label: 'درخواست‌ها', icon: ENERGY_ICONS.requests, permission: 'view_energy_requests', module: 'energy' },
  { id: 'enroll', label: 'ثبت اشتراک', icon: ENERGY_ICONS.enroll, permission: 'register_energy_subscription', module: 'energy' },
  { id: 'targets', label: 'مشترکین هدف', icon: ENERGY_ICONS.targets, permission: 'view_energy_targets', module: 'energy' },
  { id: 'coverage', label: 'پوشش مشترکین', icon: ENERGY_ICONS.coverage, permission: 'view_energy_targets', module: 'energy' },
  { id: 'target-import', label: 'ورود فهرست هدف', icon: ENERGY_ICONS.targetImport, permission: 'import_energy_targets', module: 'energy' },
  { id: 'karvar', label: 'اتصال کاروران', icon: ENERGY_ICONS.karvar, permission: 'manage_energy_settings', module: 'energy' },
];

export const ENERGY_CONTEXT_NAV_ITEMS: ModuleNavItem[] = ENERGY_SYSTEM_NAV_ITEMS;
