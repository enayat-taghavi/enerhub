// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';

import { moduleRoute } from '../../app.routes';
import { ModuleRegistryService, getModuleRegistry } from '../modules/module-registry.service';
import { ActiveCompanyService } from '../services/active-company.service';
import { fakeModule, useFakeModules } from '../modules/testing/fake-modules';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

// canMatch مسیر ریشه‌ی هر ماژول (dynamicModuleRoutes) با دو ماژول ساختگی، مستقل از ماژول‌های نصب‌شده‌ی بیلد
describe('Module route canMatch (dynamicModuleRoutes)', () => {
  let registry: ModuleRegistryService;
  let activeCompanyMock: { activeCompany: any };
  let restore: () => void;

  const routes = () => Promise.resolve([]);
  const alpha = fakeModule('alpha', { routes });
  const beta = fakeModule('beta', { routes });

  const canMatchOf = (code: 'alpha' | 'beta') => {
    const route = moduleRoute(code === 'alpha' ? alpha : beta);
    expect(route.path).toBe(`app/${code}`);
    expect(route.canMatch?.length).toBeGreaterThan(0);
    return () => TestBed.runInInjectionContext(() => (route.canMatch![0] as any)({}, []));
  };

  beforeEach(() => {
    TestBed.resetTestingModule();
    restore = useFakeModules(alpha, beta);
    registry = getModuleRegistry();
    activeCompanyMock = { activeCompany: null };
    TestBed.configureTestingModule({
      providers: [
        { provide: ModuleRegistryService, useValue: registry },
        { provide: ActiveCompanyService, useValue: activeCompanyMock },
      ],
    });
  });

  afterEach(() => restore());

  it('matches every installed module route on initial boot without an active company', () => {
    expect(canMatchOf('alpha')()).toBe(true);
    expect(canMatchOf('beta')()).toBe(true);
  });

  it('does not match the route of a module that is not installed while the other module is', () => {
    registry.setInstalledModules(['beta']);
    expect(canMatchOf('alpha')()).toBe(false);
    expect(canMatchOf('beta')()).toBe(true);

    registry.setInstalledModules(['alpha']);
    expect(canMatchOf('beta')()).toBe(false);
    expect(canMatchOf('alpha')()).toBe(true);
  });

  it('rejects a module only when the active company enabled_modules leaves it out (every module, generic)', () => {
    activeCompanyMock.activeCompany = { id: 1, enabled_modules: ['alpha', 'beta'] };
    expect(canMatchOf('alpha')()).toBe(true);

    activeCompanyMock.activeCompany = { id: 2, enabled_modules: ['beta'] };
    expect(canMatchOf('alpha')()).toBe(false);
    expect(canMatchOf('beta')()).toBe(true);

    activeCompanyMock.activeCompany = { id: 3, enabled_modules: ['alpha'] };
    expect(canMatchOf('beta')()).toBe(false);

    // پاسخ قدیمی کش آفلاین بی فهرست: هیچ ماژولی بسته نمی‌شود
    activeCompanyMock.activeCompany = { id: 4 };
    expect(canMatchOf('alpha')()).toBe(true);
  });
});
