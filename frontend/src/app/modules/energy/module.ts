import { WhFrontendModule } from '../../core/modules/module-contract';
import { ENERGY_SYSTEM_NAV_ITEMS, ENERGY_CONTEXT_NAV_ITEMS } from './nav-items';

/**
 * مانیفست رسمی و مستقل ماژول بهینه‌سازی مصرف گاز (Front-End Module Manifest)
 */
export const MODULE: WhFrontendModule = {
  code: 'energy',
  aliases: [],
  titleFa: 'بهینه‌سازی مصرف گاز',
  titleShortFa: 'بهینه‌سازی مصرف گاز',
  descriptionFa: 'ماژول بهینه‌سازی مصرف گاز مبتنی بر معماری ماژولار پلتفرم.',
  icon: 'box',
  routePrefix: '/app/energy',
  defaultRoute: '/app/energy/requests',
  scopeKind: 'energy',
  permissionMarkers: [
    'view_sys_energy'
  ],
  roles: ['operator', 'supervisor', 'manager'],
  routes: () => import('./energy.routes').then(m => m.ENERGY_ROUTES),
  entityIcons: {},
  extensions: {
    launcherTile: {
      themeColor: 'indigo',
      tags: ['بهینه‌سازی مصرف گاز'],
      appKey: 'energy'
    },
    layoutNav: {
      appTitleFa: 'بهینه‌سازی مصرف گاز',
      primaryItems: ENERGY_SYSTEM_NAV_ITEMS,
      contextItems: ENERGY_CONTEXT_NAV_ITEMS,
      showWarehouseSwitcher: false,
      defaultExitRoute: '/app/energy'
    },
    operations: {
      quickLink: { title: 'بهینه‌سازی مصرف گاز', route: '/app/energy' }
    }
    // فهرست مجوزها، دسته‌ها، نام کوتاه و بستهٔ نقش‌ها از اعلام بک‌اند (module.py، قالب ۲.۲) با API می‌آید؛
    // permissionGroup، shortPermissionNames و rolePresets اینجا تعریف نمی‌شود (نگهبان ۵۷ می‌سنجد).
  }
};
