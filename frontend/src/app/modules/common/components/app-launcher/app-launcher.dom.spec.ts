import { ActiveCompanyService } from '../../../../core/services/active-company.service';
import { signal } from '@angular/core';
// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Injector, runInInjectionContext } from '@angular/core';
import { of } from 'rxjs';
import { AppLauncherComponent } from './app-launcher';
import { AuthService } from '../../../../core/auth/auth.service';
import { AppPersonaService } from '../../../../core/services/app-persona.service';
import { AuthStore } from '../../../../core/stores/auth.store';
import { ModuleRegistryService } from '../../../../core/modules/module-registry.service';
import { ConfigApiService } from '../../../../core/api/config-api.service';
import { CommunicationService } from '../../../../core/services/communication.service';
import { Router } from '@angular/router';
import { fakeModule } from '../../../../core/modules/testing/fake-modules';
import { BRANDING } from '../../../../core/branding';

function createStorageMock() {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, val: string) => { store[key] = String(val); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
    get length() { return Object.keys(store).length; },
    key: (i: number) => Object.keys(store)[i] || null,
  };
}

(globalThis as any).localStorage = createStorageMock();

// دو ماژول ساختگی با کاشی غنی تا آزمون به ماژول واقعی نصب‌شده در بیلد وابسته نباشد.
// alpha: عنوان کارت جدا (cardTitleFa)؛ beta: کلید اپ متفاوت از کد و نام مستعار (مثل ماژول‌هایی که با نام دیگری در allowed_apps می‌آیند).
// رفتار کاشی‌های ماژول‌های واقعی انبار و مالی در cross-module-specs/app-launcher.characterization.spec.ts ثبت است.
const ALPHA = fakeModule('alpha', {
  extensions: {
    launcherTile: { themeColor: 'indigo', tags: [], appKey: 'alpha', enterLabelFa: 'ورود به آلفا', cardTitleFa: 'کارت غنی آلفا' }
  }
});
const BETA = fakeModule('beta', {
  aliases: ['beta_app', 'beta_legacy'],
  extensions: {
    launcherTile: { themeColor: 'emerald', tags: [], appKey: 'beta_app', enterLabelFa: 'ورود به بتا' }
  }
});

describe('AppLauncherComponent DOM & Modular Layout Tests', () => {
  let component: AppLauncherComponent;
  let registry: ModuleRegistryService;

  let mockAuth: any;
  let mockPersona: any;
  let mockConfigApi: any;
  let mockRouter: any;
  let mockStore: any;
  let injector: Injector;

  beforeEach(() => {
    mockAuth = {
      userName: () => 'کاربر آزمون',
      user: () => ({ username: 'admin', allowed_apps: ['alpha', 'beta_app'] }),
      userRoleTitles: () => ['مدیر سیستم'],
      logout: vi.fn()
    };

    mockPersona = {
      isSuperuser: () => false,
      canAccessApp: vi.fn().mockReturnValue(true),
      hasOperationsAccess: () => false,
      switchApp: vi.fn()
    };

    mockConfigApi = {
      getPublicConfig: () => of({ installed_modules: ['alpha', 'beta'] })
    };

    mockRouter = {
      navigate: vi.fn()
    };

    mockStore = {
      setWarehouseContext: vi.fn()
    };

    registry = new ModuleRegistryService();
    registry.registerModule(ALPHA);
    registry.registerModule(BETA);

    injector = Injector.create({
      providers: [
        { provide: AuthService, useValue: mockAuth },
        { provide: AppPersonaService, useValue: mockPersona },
        { provide: ConfigApiService, useValue: mockConfigApi },
        { provide: Router, useValue: mockRouter },
        { provide: AuthStore, useValue: mockStore },
        { provide: ModuleRegistryService, useValue: registry },
        { provide: ActiveCompanyService, useValue: { manageableCompanies: signal([]), loadManageableCompanies: () => of([]) } },
        { provide: CommunicationService, useValue: { isChatAvailable: () => false, chatReturnUrl: signal(null) } }
      ]
    });

    runInInjectionContext(injector, () => {
      component = new AppLauncherComponent();
    });
  });

  afterEach(() => {
    try {
      localStorage.removeItem('wh_installed_modules');
    } catch {}
    vi.restoreAllMocks();
  });

  it('the launcher title is the system name from BRANDING, not fixed text', () => {
    expect(component.branding.systemName).toBe(BRANDING.systemName);
  });

  it('حالت ۱: هر دو ماژول فعال — نمایش هر دو کارت غنی و ساختار دو ستونی', () => {
    registry.setInstalledModules(['alpha', 'beta']);

    expect(component.richCards().some(c => c.code === 'alpha')).toBe(true);
    expect(component.richCards().some(c => c.code === 'beta')).toBe(true);
    expect(component.richCards().find(c => c.code === 'alpha')?.title).toBe('کارت غنی آلفا');
    expect(component.richCards().find(c => c.code === 'beta')?.title).toBe(BETA.titleFa);
    expect(component.isSingleAppMode).toBe(false);
    expect(component.visibleCardsCount).toBe(2);
    expect(component.gridContainerClass).toContain('md:grid-cols-2');

    const cards = component.appCards();
    expect(cards.some(c => c.code === 'alpha')).toBe(true);
    expect(cards.some(c => c.code === 'beta_app')).toBe(true);
    expect(cards.find(c => c.code === 'alpha')?.title).toBe(ALPHA.titleFa);
    expect(cards.find(c => c.code === 'beta_app')?.title).toBe(BETA.titleFa);
  });

  it('حالت ۲: فقط ماژول اول فعال — نمایش حالت تک‌ماژول و عدم نمایش ماژول دوم', () => {
    registry.setInstalledModules(['alpha']);

    expect(component.richCards().some(c => c.code === 'alpha')).toBe(true);
    expect(component.richCards().some(c => c.code === 'beta')).toBe(false);
    expect(component.isSingleAppMode).toBe(true);
    expect(component.visibleCardsCount).toBe(1);
    expect(component.gridContainerClass).toBe('max-w-xl mx-auto');

    const cards = component.appCards();
    expect(cards.some(c => c.code === 'alpha')).toBe(true);
    expect(cards.some(c => c.code === 'beta_app')).toBe(false);
  });

  it('حالت ۳: فقط ماژول دوم فعال — نمایش کارت آن و پنهان شدن کارت ماژول اول', () => {
    registry.setInstalledModules(['beta']);

    expect(component.richCards().some(c => c.code === 'alpha')).toBe(false);
    expect(component.richCards().some(c => c.code === 'beta')).toBe(true);
    expect(component.isSingleAppMode).toBe(true);
    expect(component.visibleCardsCount).toBe(1);
    expect(component.gridContainerClass).toBe('max-w-xl mx-auto');

    const cards = component.appCards();
    expect(cards.some(c => c.code === 'alpha')).toBe(false);
    expect(cards.some(c => c.code === 'beta_app')).toBe(true);
  });

  it('سوپریوزر با allowed_apps بدون operations (ماژول دوم با نام مستعار) — کارت عملیات شمرده می‌شود (سه ستون)', () => {
    mockAuth.user = () => ({ username: 'root', allowed_apps: ['alpha', 'beta_legacy'] });
    mockPersona.isSuperuser = () => true;
    mockPersona.hasOperationsAccess = () => true;
    registry.setInstalledModules(['alpha', 'beta']);

    expect(component.appCards().some(c => c.code === 'operations')).toBe(true);
    expect(component.appCards().some(c => c.code === 'beta_app')).toBe(true);
    expect(component.visibleCardsCount).toBe(3);
    expect(component.gridContainerClass).toContain('lg:grid-cols-3');
  });

  it('سوپریوزر در نسخهٔ تک‌ماژول — دو کارت (ماژول و عملیات) و نه حالت تک‌ماژول', () => {
    mockAuth.user = () => ({ username: 'root', allowed_apps: ['alpha'] });
    mockPersona.isSuperuser = () => true;
    mockPersona.hasOperationsAccess = () => true;
    registry.setInstalledModules(['alpha']);

    expect(component.visibleCardsCount).toBe(2);
    expect(component.isSingleAppMode).toBe(false);
  });

  it('ورود به برنامه سوئیچ به persona مناسب و خروج از بافت انبار انجام می‌دهد', () => {
    registry.setInstalledModules(['alpha', 'beta']);
    component.enterApp('alpha');
    expect(mockStore.setWarehouseContext).toHaveBeenCalledWith(false);
    expect(mockPersona.switchApp).toHaveBeenCalledWith('alpha');
  });

  it('ماژول ساختگی سوم sample — کاشی ماژول sample رندر می‌شود و تعداد کاشی‌ها با visibleCardsCount برابر است', () => {
    mockAuth.user = () => ({ username: 'admin', allowed_apps: ['alpha', 'beta_app', 'sample'] });
    const SAMPLE_MODULE: any = {
      code: 'sample',
      titleFa: 'ماژول نمونه',
      titleShortFa: 'نمونه',
      descriptionFa: 'ماژول نمونه جهت آزمون توسعه‌پذیری',
      icon: 'box',
      routePrefix: '/app/sample',
      defaultRoute: '/app/sample/overview',
      scopeKind: 'operations',
      permissionMarkers: ['view_sample'],
      roles: ['sample_user'],
      extensions: {
        launcherTile: {
          themeColor: 'amber',
          tags: ['نمونه', 'آزمایشی'],
          appKey: 'sample'
        }
      }
    };
    registry.registerModule(SAMPLE_MODULE);
    registry.setInstalledModules(['alpha', 'beta', 'sample']);

    const extras = component.extraCards();
    expect(extras.length).toBe(1);
    expect(extras[0].code).toBe('sample');
    expect(extras[0].title).toBe('ماژول نمونه');
    expect(extras[0].routePrefix).toBe('/app/sample');
    expect(extras[0].themeColor).toBe('amber');

    // ۲ کاشی غنی (alpha و beta) + ۱ کاشی عمومی ماژول نمونه = ۳
    expect(component.visibleCardsCount).toBe(3);
    expect(component.isSingleAppMode).toBe(false);

    component.enterApp('sample');
    expect(mockPersona.switchApp).toHaveBeenCalledWith('sample');
  });
});
