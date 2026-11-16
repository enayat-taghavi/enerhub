import { PLATFORM_ENTITY_ICONS } from '../../shared/icons/semantic-icons';
import { ModuleNavItem } from '../../core/modules/module-contract';

export const ENERGY_SYSTEM_NAV_ITEMS: ModuleNavItem[] = [
  { id: 'sample', label: 'بهینه‌سازی مصرف گاز', icon: PLATFORM_ENTITY_ICONS.dashboard, permission: 'view_sys_energy', module: 'energy' },
];

export const ENERGY_CONTEXT_NAV_ITEMS: ModuleNavItem[] = [
  { id: 'sample', label: 'صفحه نمونه', icon: PLATFORM_ENTITY_ICONS.dashboard, permission: 'view_sys_energy', module: 'energy' },
];
