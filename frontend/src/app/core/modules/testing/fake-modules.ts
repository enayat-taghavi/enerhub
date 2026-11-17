import { WhFrontendModule, getModuleRegistry } from '../module-registry.service';

/**
 * ماژول ساختگی برای آزمون‌های هسته: آزمونی که منطق هسته را می‌سنجد نباید به ماژول واقعی (انبار، مالی، ...) وابسته باشد.
 * فقط در فایل‌های spec استفاده شود؛ هیچ کد برنامه‌ای این فایل را ایمپورت نمی‌کند.
 */
export function fakeModule(code: string, overrides: Partial<WhFrontendModule> = {}): WhFrontendModule {
  const slug = code.replace(/_/g, '-');
  return {
    code,
    titleFa: `ماژول آزمایشی ${code}`,
    titleShortFa: code,
    descriptionFa: 'ماژول ساختگی آزمون',
    icon: '🧪',
    routePrefix: `/app/${slug}`,
    defaultRoute: `/app/${slug}/dashboard`,
    scopeKind: code,
    permissionMarkers: [],
    roles: [],
    ...overrides,
  };
}

/**
 * ماژول ساختگیِ صاحب یک قلمرو آفلاین با پیشوندهای مسیر داده‌شده (extension «offlineSync»).
 * برای دو قلمرو قفل‌شدهٔ هسته (`warehouse` و `finance`) هم کار می‌کند؛ کد ماژول عمداً با نام قلمرو فرق دارد
 * تا آزمون به نام ماژول واقعی تکیه نکند.
 */
export function fakeScopeModule(scope: string, routePrefixes: string[], overrides: Partial<WhFrontendModule> = {}): WhFrontendModule {
  const { extensions, ...rest } = overrides;
  return fakeModule(`${scope}_owner`, {
    scopeKind: scope,
    routePrefix: routePrefixes[0] ?? `/app/${scope}`,
    defaultRoute: `${routePrefixes[0] ?? `/app/${scope}`}/dashboard`,
    ...rest,
    extensions: {
      offlineSync: {
        scopeKind: scope,
        dbName: `WarehouseOfflineDB_${scope}`,
        scopeAliases: [],
        queueUrlPatterns: [],
        activePathPatterns: routePrefixes,
        appRoutePrefixes: routePrefixes,
      },
      ...extensions,
    },
  });
}

/**
 * رجیستری را فقط با ماژول‌های ساختگی داده‌شده (به‌اضافهٔ پوستهٔ عملیات) پر می‌کند تا نتیجه در هر بیلد
 * (همهٔ ماژول‌ها یا تک‌ماژول) یکی باشد. تابع برگشتی حالت پیشین رجیستری را برمی‌گرداند (در afterEach صدا زده شود).
 */
export function useFakeModules(...modules: WhFrontendModule[]): () => void {
  const registry = getModuleRegistry();
  const internal = registry as unknown as { modules: WhFrontendModule[] };
  const originalModules = [...internal.modules];
  const originalInstalled = registry.getInstalledCodes();
  internal.modules = [...modules, ...originalModules.filter(m => m.code === 'operations')];
  registry.setInstalledModules(modules.map(m => m.code));
  return () => {
    internal.modules = originalModules;
    registry.setInstalledModules(originalInstalled);
  };
}
