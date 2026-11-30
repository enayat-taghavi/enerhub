// @vitest-environment jsdom
import '@angular/compiler';
import { SectionToggleService } from '../../../../core/services/section-toggle.service';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Injector, runInInjectionContext, signal } from '@angular/core';
import { of, Subject } from 'rxjs';
import { Layout } from './layout';
import { AuthService } from '../../../../core/auth/auth.service';
import { AuthStore } from '../../../../core/stores/auth.store';
import { StateService } from '../../../../core/services/state.service';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { Router, NavigationEnd } from '@angular/router';
import { ScopeDirectoryService } from '../../../../core/http/scope-directory.service';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { ConfigApiService } from '../../../../core/api/config-api.service';
import { AccountsHttpService } from '../../../../core/http/accounts-http.service';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';
import { CommunicationService } from '../../../../core/services/communication.service';
import { WebSocketService } from '../../../../core/http/websocket.service';
import { AppPersonaService } from '../../../../core/services/app-persona.service';
import { ModuleRegistryService } from '../../../../core/modules/module-registry.service';
import { ActiveCompanyService } from '../../../../core/services/active-company.service';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { SwUpdate } from '@angular/service-worker';
import { PwaUpdateService } from '../../../../core/services/pwa-update.service';
import { By } from '@angular/platform-browser';
import { BRANDING } from '../../../../core/branding';
import { APP_VERSION } from '../../../../core/platform/app-version';
import { formatVersionFa } from '../../../../core/platform/release-notes';
/** نمونهٔ منوی اصلی (پوسته نباید از ماژول ایمپورت کند؛ نگهبان ۵۷) */
const SAMPLE_PRIMARY_NAV_ITEMS = [
  { id: 'sample-a', label: 'نمونهٔ نخست با نام کامل', shortLabel: 'نخست', icon: 'box' },
  { id: 'sample-b', label: 'نمونهٔ دوم با نام کامل', shortLabel: 'دوم', icon: 'box' },
  { id: 'sample-c', label: 'نمونهٔ سوم با نام کامل', shortLabel: 'سوم', icon: 'box' },
  { id: 'sample-d', label: 'نمونهٔ چهارم با نام کامل', shortLabel: 'چهارم', icon: 'box' },
];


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

describe('Layout Modular Extension Points & Shell Behavior Tests', () => {
  let component: Layout;
  let mockRegistry: any;
  let mockRouter: any;
  let mockStore: any;
  let mockPersona: any;
  let mockAuth: any;
  let mockActiveCompany: any;

  beforeEach(() => {
    mockRouter = {
      url: '/app/warehouse/items',
      navigate: vi.fn(),
      navigateByUrl: vi.fn(),
      createUrlTree: vi.fn(() => ({})),
      serializeUrl: vi.fn(() => '/app/companies'),
      events: new Subject<any>()
    };

    mockStore = {
      currentTab: vi.fn().mockReturnValue('dashboard'),
      activeWarehouseId: vi.fn().mockReturnValue('1'),
      setCurrentTab: vi.fn(),
      isWarehouseContext: vi.fn().mockReturnValue(true),
      setWarehouseContext: vi.fn(),
      setIsSwitchingWarehouse: vi.fn(),
      sanitizeActiveWarehouse: vi.fn(),
      closeSidebar: vi.fn(),
      openSidebar: vi.fn()
    };

    mockPersona = {
      activeApp: vi.fn().mockReturnValue('warehouse'),
      // پوستهٔ شرکت‌ها هنگام هر NavigationEnd عنوان را با accessibleApps می‌سازد؛ کاربر پیش‌فرض برنامهٔ انبار دارد
      accessibleApps: vi.fn().mockReturnValue(['warehouse']),
      isSuperuser: vi.fn().mockReturnValue(false),
      hasOperationsAccess: vi.fn().mockReturnValue(false)
    };

    mockRegistry = {
      isModuleInstalled: vi.fn().mockReturnValue(true),
      getSpec: vi.fn().mockImplementation((code: string) => {
        if (code === 'warehouse') return { code: 'warehouse', routePrefix: '/app/warehouse' };
        if (code === 'accounting' || code === 'personnel') return { code: 'accounting', routePrefix: '/app/finance' };
        if (code === 'operations') return { code: 'operations', routePrefix: '/app/operations' };
        return undefined;
      }),
      getInstalledModules: vi.fn().mockImplementation(() => [
        {
          code: 'accounting',
          routePrefix: '/app/finance',
          extensions: {
            layoutNav: {
              showWarehouseSwitcher: false,
              defaultExitRoute: '/app/finance',
              roleMenus: []
            }
          }
        },
        {
          code: 'warehouse',
          routePrefix: '/app/warehouse',
          extensions: {
            layoutNav: {
              showWarehouseSwitcher: true,
              defaultExitRoute: '/app/warehouse/projects',
              primaryItems: [
                { id: 'dashboard', label: 'داشبورد', icon: 'grid', permission: 'view_wh_dashboard' }
              ],
              contextItems: [
                { id: 'items', label: 'کالاها', icon: 'package', permission: 'view_wh_dashboard' }
              ]
            }
          }
        }
      ]),
      getExtensions: vi.fn().mockImplementation((extKey: string) => {
        if (extKey === 'layoutNav') {
          // همان ترتیب واقعی INSTALLED_MODULES (الفبایی: accounting پیش از warehouse)
          return [
            {
              moduleCode: 'accounting',
              extension: {
                showWarehouseSwitcher: false,
                defaultExitRoute: '/app/finance',
                hasCompanyDocumentsArchive: true,
                extraRouteTabs: ['companies', 'company-documents', 'documents']
              }
            },
            {
              moduleCode: 'warehouse',
              extension: {
                showWarehouseSwitcher: true,
                defaultExitRoute: '/app/warehouse/projects',
                primaryItems: [
                  { id: 'dashboard', label: 'داشبورد', icon: 'grid', permission: 'view_wh_dashboard' }
                ],
                contextItems: [
                  { id: 'items', label: 'کالاها', icon: 'package', permission: 'view_wh_dashboard' }
                ]
              }
            }
          ];
        }
        return [];
      })
    };

    mockAuth = {
      user: () => ({ id: 1, username: 'admin' }),
      userPermissions: () => ['admin_all', 'manage_warehouse', 'view_reports'],
      userRoleTitles: () => ['مدیر سیستم']
    };

    const mockState: any = {
      appState: { projects: [], activeWarehouseId: '1' }
    };

    const mockWhService: any = {
      getAll: vi.fn().mockReturnValue(of([]))
    };

    const mockCdr: any = {
      detectChanges: vi.fn(),
      markForCheck: vi.fn()
    };

    const mockComm: any = {
      isChatDrawerOpen: vi.fn().mockReturnValue(false),
      hasActiveConversation: vi.fn().mockReturnValue(false),
      isChatAvailable: vi.fn().mockReturnValue(true),
      totalUnreadCount: vi.fn().mockReturnValue(0),
      hasNewIncomingPulse: vi.fn().mockReturnValue(false),
      activeConversation$: { value: null }
    };

    const mockWs: any = {
      notifications$: new Subject<any>()
    };

    mockActiveCompany = {
      manageableCompanies: signal<any[]>([]),
      activeCompany: vi.fn().mockReturnValue({ id: 1, name: 'شرکت اصلی', enabled_modules: ['warehouse', 'accounting'] })
    };

    const injector = Injector.create({
      providers: [
        { provide: SectionToggleService, useValue: { isEnabled: () => true, applyConfig: () => {}, declared: () => [] } },
        { provide: AuthService, useValue: mockAuth },
        { provide: AuthStore, useValue: mockStore },
        { provide: StateService, useValue: mockState },
        { provide: ConfirmDialogService, useValue: { open: vi.fn() } },
        { provide: Router, useValue: mockRouter },
        { provide: ScopeDirectoryService, useValue: mockWhService },
        { provide: ToastService, useValue: { show: vi.fn() } },
        { provide: ConfigApiService, useValue: { getPublicConfig: () => of({}) } },
        { provide: AccountsHttpService, useValue: {} },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, canGoForward: () => false } },
        { provide: CommunicationService, useValue: mockComm },
        { provide: WebSocketService, useValue: mockWs },
        { provide: AppPersonaService, useValue: mockPersona },
        { provide: ModuleRegistryService, useValue: mockRegistry },
        { provide: ActiveCompanyService, useValue: mockActiveCompany },
        { provide: PwaUpdateService, useValue: { updateDownloading: signal(false) } }
      ]
    });

    runInInjectionContext(injector, () => {
      component = new Layout(
        mockAuth,
        mockStore,
        mockState,
        { open: vi.fn() } as any,
        mockRouter,
        mockWhService,
        mockCdr,
        { show: vi.fn() } as any,
        { getPublicConfig: () => of({}) } as any,
        {} as any,
        { canGoBack: () => false, canGoForward: () => false } as any
      );
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('حالت ۱: هر دو ماژول فعال — سوییچر انبار فعال و برچسب دیپ‌سینک «انبار» است', () => {
    expect(component.hasWarehouseSwitcher).toBe(true);
    expect(component.deepSyncScopeLabel).toBe('انبار');
    expect(component.primaryNavItems().length).toBeGreaterThan(0);
  });

  it('حالت ۱: هر دو ماژول فعال — خروج از بافت انبار به پروژه‌های انبار می‌رود، نه مالی', () => {
    component.exitWarehouseMode();
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/warehouse/projects']);
  });

  it('حالت ۲: فقط ماژول انبار فعال — خروج از بافت انبار به مسیر اختصاصی انبار ریدایرکت می‌کند', () => {
    mockRegistry.getExtensions.mockImplementation((extKey: string) => {
      if (extKey === 'layoutNav') {
        return [
          {
            moduleCode: 'warehouse',
            extension: {
              showWarehouseSwitcher: true,
              defaultExitRoute: '/app/warehouse/projects'
            }
          }
        ];
      }
      return [];
    });

    expect(component.hasWarehouseSwitcher).toBe(true);
    expect(component.deepSyncScopeLabel).toBe('انبار');

    component.exitWarehouseMode();
    expect(mockStore.setWarehouseContext).toHaveBeenCalledWith(false);
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/warehouse/projects']);
  });

  it('حالت ۳: فقط ماژول مالی فعال — سوییچر انبار مخفی، برچسب دیپ‌سینک «پروژه / کارگاه» و خروج به /app/finance', () => {
    mockRegistry.getExtensions.mockImplementation((extKey: string) => {
      if (extKey === 'layoutNav') {
        return [
          {
            moduleCode: 'accounting',
            extension: {
              showWarehouseSwitcher: false,
              defaultExitRoute: '/app/finance'
            }
          }
        ];
      }
      return [];
    });

    expect(component.hasWarehouseSwitcher).toBe(false);
    expect(component.deepSyncScopeLabel).toBe('پروژه / کارگاه');
    expect(component.primaryNavItems()).toEqual([]);

    component.exitWarehouseMode();
    expect(mockStore.setWarehouseContext).toHaveBeenCalledWith(false);
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/finance']);
  });

  it('مسیرهای امروز انبار و مالی (از جمله audit و health در هر persona) عوض نمی‌شوند', () => {
    // مسیرهای عمومی انبار
    component.switchTab('dashboard');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/warehouse/dashboard']);

    component.switchTab('items');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/warehouse/items']);

    // مسیرهای مالی و ریدایرکت شرکت‌ها
    component.switchTab('companies');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/finance/companies']);

    component.switchTab('company-documents');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/finance/company-documents']);

    // شناسه مشترک audit در پرسونای انبار
    mockPersona.activeApp.mockReturnValue('warehouse');
    component.switchTab('audit');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/warehouse/audit']);

    // شناسه مشترک audit در پرسونای مالی
    mockPersona.activeApp.mockReturnValue('personnel');
    component.switchTab('audit');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/finance/audit']);

    // شناسه مشترک health در پرسونای انبار
    mockPersona.activeApp.mockReturnValue('warehouse');
    component.switchTab('health');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/warehouse/health']);

    // شناسه مشترک health در پرسونای مالی
    mockPersona.activeApp.mockReturnValue('personnel');
    component.switchTab('health');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/finance/health']);
  });

  it('ماژول ساختگی سوم sample با routePrefix برابر /app/sample — آیتم سایدبار به مسیر ماژول می‌رود', () => {
    const SAMPLE_MODULE: any = {
      code: 'sample',
      titleFa: 'ماژول نمونه',
      routePrefix: '/app/sample',
      extensions: {
        layoutNav: {
          primaryItems: [
            { id: 'sample-overview', label: 'نمای کلی نمونه', icon: 'box', permission: 'view_sample' },
            { id: 'custom-path', label: 'مسیر اختصاصی', icon: 'box', permission: 'view_sample', route: '/app/sample/custom-page' }
          ],
          showWarehouseSwitcher: false,
          defaultExitRoute: '/app/sample'
        }
      }
    };

    mockRegistry.getInstalledModules.mockReturnValue([
      {
        code: 'warehouse',
        routePrefix: '/app/warehouse',
        extensions: {
          layoutNav: { showWarehouseSwitcher: true, defaultExitRoute: '/app/warehouse/projects' }
        }
      },
      SAMPLE_MODULE
    ]);

    mockRegistry.getExtensions.mockImplementation((extKey: string) => {
      if (extKey === 'layoutNav') {
        return [
          {
            moduleCode: 'sample',
            module: SAMPLE_MODULE,
            extension: SAMPLE_MODULE.extensions.layoutNav
          }
        ];
      }
      return [];
    });

    // خارج از بافت انبار: بخش «سامانه‌های دیگر» فعال می‌شود
    mockStore.isWarehouseContext.mockReturnValue(false);

    const sections = component.otherModuleNavSections();
    expect(sections.length).toBe(1);
    expect(sections[0].module.code).toBe('sample');
    expect(sections[0].items.length).toBe(2);
    expect(component.otherModuleTotalItemsCount).toBe(2);

    // ناوبری بر اساس prefix و id
    component.switchTab('sample-overview');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/sample/sample-overview']);

    // ناوبری با فیلد اختیاری route
    component.switchTab('custom-path');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/sample/custom-page']);
  });

  it('ماژول sample که در ترتیب الفبایی پیش از warehouse است، منوی اصلی و بافت انبار را نمی‌گیرد و شناسهٔ هم‌نامش به مسیر خودش می‌رود', () => {
    const SAMPLE_NAV = {
      showWarehouseSwitcher: false,
      primaryItems: [{ id: 'dashboard', label: 'داشبورد نمونه', icon: 'box', permission: 'view_sample' }],
      contextItems: [{ id: 'dashboard', label: 'داشبورد نمونه', icon: 'box', permission: 'view_sample' }]
    };
    const WAREHOUSE_NAV = {
      showWarehouseSwitcher: true,
      defaultExitRoute: '/app/warehouse/projects',
      primaryItems: [{ id: 'dashboard', label: 'داشبورد', icon: 'grid', permission: 'view_wh_dashboard' }],
      contextItems: [{ id: 'items', label: 'کالاها', icon: 'package', permission: 'view_wh_dashboard' }]
    };
    mockRegistry.getExtensions.mockImplementation((extKey: string) => extKey === 'layoutNav'
      ? [
          { moduleCode: 'accounting', extension: { showWarehouseSwitcher: false, defaultExitRoute: '/app/finance' } },
          { moduleCode: 'sample', extension: SAMPLE_NAV },
          { moduleCode: 'warehouse', extension: WAREHOUSE_NAV }
        ]
      : []);
    mockRegistry.getSpec.mockImplementation((code: string) => {
      if (code === 'sample') return { code: 'sample', titleFa: 'ماژول نمونه', routePrefix: '/app/sample' };
      if (code === 'warehouse') return { code: 'warehouse', routePrefix: '/app/warehouse' };
      return undefined;
    });

    expect((component as any).systemNavItems).toBe(WAREHOUSE_NAV.primaryItems);
    expect((component as any).warehouseNavItems).toBe(WAREHOUSE_NAV.contextItems);

    component.openModuleNavItem('sample', SAMPLE_NAV.primaryItems[0] as any);
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/sample/dashboard']);
  });

  it('otherModuleNavSections از anyPermissions پشتیبانی می‌کند و isModuleNavItemActive هم‌زمان آیتم ریشه و زیرمسیر را روشن نمی‌کند', () => {
    const SAMPLE_MODULE: any = {
      code: 'sample',
      titleFa: 'ماژول نمونه',
      routePrefix: '/app/sample',
      extensions: {
        layoutNav: {
          showWarehouseSwitcher: false,
          defaultExitRoute: '/app/sample',
          contextItems: [
            { id: 'sample-root', label: 'خانه', icon: 'box', permission: 'view_sample', anyPermissions: ['view_sample', 'perm_sample_all'], route: '/app/sample' },
            { id: 'sample-admin', label: 'مدیریت', icon: 'settings', permission: 'perm_sample_admin', anyPermissions: ['perm_sample_admin', 'perm_sample_all'], route: '/app/sample/admin' },
          ],
        },
      },
    };
    mockRegistry.getExtensions.mockImplementation((extKey: string) => (
      extKey === 'layoutNav' ? [{ moduleCode: 'sample', module: SAMPLE_MODULE, extension: SAMPLE_MODULE.extensions.layoutNav }] : []
    ));
    mockStore.isWarehouseContext.mockReturnValue(false);
    mockAuth.userPermissions = () => ['perm_sample_all'];

    const sections = component.otherModuleNavSections();
    expect(sections.length).toBe(1);
    expect(sections[0].items.map(i => i.id)).toEqual(['sample-root', 'sample-admin']);

    mockRouter.url = '/app/sample/admin';
    expect(component.isModuleNavItemActive('sample', sections[0].items[0])).toBe(false);
    expect(component.isModuleNavItemActive('sample', sections[0].items[1])).toBe(true);

    mockRouter.url = '/app/sample/42';
    expect(component.isModuleNavItemActive('sample', sections[0].items[0])).toBe(true);
    expect(component.isModuleNavItemActive('sample', sections[0].items[1])).toBe(false);
  });

  describe('پوستهٔ «شرکت‌ها» (حالت محدود استودیو زیر همان هدر برنامه‌ها)', () => {
    const enterCompaniesShell = () => {
      (component as any).shellRoute = { snapshot: { data: { shell: 'companies' } } };
    };

    it('کاربر بی‌برنامه فقط منوی شرکت‌ها؛ کاربر دارای برنامه منوی برنامهٔ خودش را نگه می‌دارد', () => {
      expect(component.isCompaniesShell).toBe(false);
      expect(component.showRoleSwitcher).toBe(true);
      enterCompaniesShell();
      expect(component.isCompaniesShell).toBe(true);
      // کاربر بی‌برنامه: فقط منوی شرکت‌ها
      mockPersona.accessibleApps = () => [];
      expect(component.isCompaniesOnlyShell).toBe(true);
      expect(component.appTitle).toBe('شرکت‌ها');
      expect(component.hasWarehouseSwitcher).toBe(false);
      expect(component.showRoleSwitcher).toBe(false);
      // کاربر دارای برنامه: منوی برنامهٔ خودش می‌ماند
      mockPersona.accessibleApps = () => ['warehouse'];
      expect(component.isCompaniesOnlyShell).toBe(false);
      expect(component.appTitle).not.toBe('شرکت‌ها');
      expect(component.hasWarehouseSwitcher).toBe(true);
      expect(component.showRoleSwitcher).toBe(true);
      expect(component.primaryNavItems().length).toBeGreaterThan(0);
    });

    it('پیوند «شرکت‌ها» به فهرست حالت محدود می‌رود', () => {
      enterCompaniesShell();
      component.openCompaniesList();
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/companies']);
    });

    it('در پوستهٔ شرکت‌ها نوار پایین فقط «شرکت‌ها» دارد و همیشه فعال است (مدارک تب همان استودیوست)', () => {
      enterCompaniesShell();
      const go = (url: string) => mockRouter.events.next(new NavigationEnd(1, url, url));
      for (const url of ['/app/companies', '/app/companies/7?tab=documents', '/app/companies/7?tab=projects']) {
        go(url);
        expect(component.mobileBottomNavItems().map(i => [i.id, i.active])).toEqual([['__companies', true]]);
      }
    });
  });

  describe('گروه «عمومی» (layoutNav.generalItems همهٔ ماژول‌ها، زیر «شرکت‌ها»)', () => {
    const ARCHIVE = { id: 'archive', label: 'بایگانی', icon: 'book', permission: '', route: '/app/archive', showInCompaniesShell: true, visibleWhen: () => true };
    const PETTY = { id: 'employee-petty-cash', label: 'تن‌خواه من', icon: 'wallet', permission: '', visibleWhen: () => true };
    const HIDDEN = { id: 'hidden', label: 'پنهان', icon: 'box', permission: '', visibleWhen: () => false };
    const go = (url: string) => mockRouter.events.next(new NavigationEnd(1, url, url));

    beforeEach(() => {
      mockStore.isWarehouseContext.mockReturnValue(false);
      // اپ فعال بی سوییچر انبار (در اپ دارای سوییچر انبار گروه پنهان است، مثل منوی شخصی)
      mockPersona.activeApp.mockReturnValue('accounting');
      mockRegistry.getExtensions.mockImplementation((extKey: string) => (
        extKey === 'layoutNav'
          ? [{ moduleCode: 'accounting', module: { code: 'accounting', routePrefix: '/app/finance' }, extension: { generalItems: [ARCHIVE, PETTY, HIDDEN] } }]
          : []
      ));
    });

    it('آیتم‌های دیدنی همهٔ ماژول‌ها با نشانی مستقیم یا پیشوند ماژول باز می‌شوند و اول نوار پایین می‌آیند', () => {
      expect(component.generalNavItems().map(e => e.item.id)).toEqual(['archive', 'employee-petty-cash']);
      expect(component.showGeneralGroup).toBe(true);
      const [archive, petty] = component.generalNavItems();
      component.openGeneralItem(archive);
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/archive']);
      component.openGeneralItem(petty);
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/finance/employee-petty-cash']);

      go('/app/archive/12');
      expect(component.isGeneralItemActive(archive)).toBe(true);
      expect(component.isGeneralItemActive(petty)).toBe(false);
      const bottom = component.mobileBottomNavItems();
      expect(bottom.slice(0, 2).map(i => [i.id, i.active])).toEqual([
        ['__general:accounting:archive', true], ['__general:accounting:employee-petty-cash', false]
      ]);
      component.onMobileBottomNavItem('__general:accounting:employee-petty-cash');
      expect(mockRouter.navigate).toHaveBeenLastCalledWith(['/app/finance/employee-petty-cash']);
    });

    it('صفحهٔ «بایگانی» در پوستهٔ شرکت‌ها: «شرکت‌ها» فعال نیست؛ کاربر بی‌برنامه فقط آیتم‌های showInCompaniesShell را می‌بیند', () => {
      (component as any).shellRoute = { snapshot: { data: { shell: 'companies', shellPage: 'archive' } } };
      mockPersona.accessibleApps = () => [];
      expect(component.isArchiveShellPage).toBe(true);
      expect(component.generalNavItems().map(e => e.item.id)).toEqual(['archive']);
      go('/app/archive?company=7');
      expect(component.currentTitle).toBe('بایگانی');
      expect(component.mobileBottomNavItems().map(i => [i.id, i.active])).toEqual([
        ['__companies', false], ['__general:accounting:archive', true]
      ]);
    });

    it('در بافت انبار پنهان است', () => {
      mockStore.isWarehouseContext.mockReturnValue(true);
      expect(component.generalNavItems()).toEqual([]);
    });

    it('آیتم هستهٔ «بایگانی» با خواندن docs_archive بدون ماژول هم دیده می‌شود و به /app/archive می‌رود', () => {
      mockRegistry.getExtensions.mockReturnValue([]);
      mockActiveCompany.manageableCompanies.set([{ id: 7, section_levels: { docs_archive: 'read' } }]);
      (component as any).shellRoute = { snapshot: { data: { shell: 'companies', shellPage: 'archive' } } };
      mockPersona.accessibleApps = () => [];

      const items = component.generalNavItems();
      expect(items.map(e => [e.moduleCode, e.item.id, e.item.icon, e.item.route])).toEqual([
        ['core', 'archive', 'book', '/app/archive']
      ]);
      component.openGeneralItem(items[0]);
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/archive']);
    });
  });

  describe('پیوند یگانهٔ «شرکت‌ها» بیرون از پوستهٔ شرکت‌ها', () => {
    beforeEach(() => {
      mockStore.isWarehouseContext.mockReturnValue(false);
      mockActiveCompany.manageableCompanies.set([{ id: 7, section_levels: { founding_docs: 'read' } }]);
    });

    it('کاربر دارای بخش شرکتی آن را در سایدبار و در انتهای نوار پایین می‌بیند (فعال نیست)', () => {
      expect(component.showCompaniesLink).toBe(true);
      const last = component.mobileBottomNavItems().at(-1);
      expect(last?.id).toBe('__companies');
      expect(last?.active).toBe(false);
    });

    it('بی شرکت قابل مدیریت، در بافت انبار، یا برای دارندهٔ مرکز عملیات پنهان است', () => {
      mockActiveCompany.manageableCompanies.set([]);
      expect(component.showCompaniesLink).toBe(false);
      mockActiveCompany.manageableCompanies.set([{ id: 7 }]);
      mockStore.isWarehouseContext.mockReturnValue(true);
      expect(component.showCompaniesLink).toBe(false);
      mockStore.isWarehouseContext.mockReturnValue(false);
      mockPersona.hasOperationsAccess.mockReturnValue(true);
      expect(component.showCompaniesLink).toBe(false);
      expect(component.mobileBottomNavItems().some(i => i.id === '__companies')).toBe(false);
    });
  });

  describe('Mobile navigation phase 4 (brand bar, bottom nav, header declutter)', () => {
    let fixture: ComponentFixture<Layout>;

    beforeEach(async () => {
      await TestBed.configureTestingModule({
        imports: [Layout],
        providers: [
          provideRouter([]),
          provideHttpClient(),
          provideHttpClientTesting(),
          { provide: SwUpdate, useValue: { isEnabled: false } }
        ]
      }).compileComponents();

      fixture = TestBed.createComponent(Layout);
      fixture.detectChanges();
    });

    it('sidebar subtitle comes from the app version and BRANDING, not fixed text', () => {
      const el = fixture.nativeElement.querySelector('[data-testid="sidebar-subtitle"]') as HTMLElement;
      const expected = [`نسخهٔ ${formatVersionFa(APP_VERSION)}`, BRANDING.organizationName].filter(Boolean).join(' · ');
      expect(el?.textContent?.trim()).toBe(expected);
    });

    it('the template renders app-mobile-brand-bar and app-mobile-bottom-nav', () => {
      const brandBar = fixture.nativeElement.querySelector('app-mobile-brand-bar');
      const bottomNav = fixture.nativeElement.querySelector('app-mobile-bottom-nav');
      expect(brandBar).not.toBeNull();
      expect(bottomNav).not.toBeNull();
    });

    it('no header button has title="نمایش منو"', () => {
      const menuBtn = fixture.nativeElement.querySelector('button[title="نمایش منو"]');
      expect(menuBtn).toBeNull();
    });

    it('for the warehouse system menu, mobileBottomNavItems() labels equal the source shortLabel values of the first visible items and title equals the full label', () => {
      mockStore.isWarehouseContext.mockReturnValue(false);
      mockRegistry.getExtensions.mockImplementation((extKey: string) => {
        if (extKey === 'layoutNav') {
          return [
            {
              moduleCode: 'warehouse',
              extension: {
                showWarehouseSwitcher: true,
                defaultExitRoute: '/app/warehouse/projects',
                primaryItems: SAMPLE_PRIMARY_NAV_ITEMS
              }
            }
          ];
        }
        return [];
      });

      const items = component.mobileBottomNavItems();
      expect(items.length).toBeGreaterThanOrEqual(3);
      const visibleSources = SAMPLE_PRIMARY_NAV_ITEMS.slice(0, 3);
      for (let i = 0; i < 3; i++) {
        expect(items[i].id).toBe(visibleSources[i].id);
        expect(items[i].label).toBe(visibleSources[i].shortLabel);
        expect(items[i].title).toBe(visibleSources[i].label);
      }
    });

    it('onMobileBottomNavItem(id) with a menu id calls switchTab with that id', () => {
      const switchTabSpy = vi.spyOn(component, 'switchTab');
      component.onMobileBottomNavItem('dashboard');
      expect(switchTabSpy).toHaveBeenCalledWith('dashboard');
    });

    it('clicking the mobile menu button in the header second row calls toggleSidebar', () => {
      const btn = fixture.nativeElement.querySelector('[data-testid="mobile-header-menu"]') as HTMLButtonElement;
      expect(btn).not.toBeNull();
      const spy = vi.spyOn(fixture.componentInstance, 'toggleSidebar');
      btn.click();
      expect(spy).toHaveBeenCalled();
    });

    it('for the warehouse system menu, mobileBottomNavItems().length is greater than 3 when the visible menu has more than 3 items', () => {
      mockStore.isWarehouseContext.mockReturnValue(false);
      mockRegistry.getExtensions.mockImplementation((extKey: string) => {
        if (extKey === 'layoutNav') {
          return [
            {
              moduleCode: 'warehouse',
              extension: {
                showWarehouseSwitcher: true,
                defaultExitRoute: '/app/warehouse/projects',
                primaryItems: SAMPLE_PRIMARY_NAV_ITEMS
              }
            }
          ];
        }
        return [];
      });

      const items = component.mobileBottomNavItems();
      expect(items.length).toBeGreaterThan(3);
    });

    it('سایدبار دکمه «کار من» را دارد و کلیک آن به /app/tasks می‌رود بدون تکرار در نوار پایین موبایل', () => {
      const btn = fixture.nativeElement.querySelector('[data-testid="sidebar-my-tasks"]') as HTMLButtonElement;
      expect(btn).not.toBeNull();
      expect(btn.textContent).toContain('کار من');

      const router = TestBed.inject(Router);
      const routerSpy = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
      btn.click();
      expect(routerSpy).toHaveBeenCalledWith('/app/tasks');

      const bottomIds = fixture.componentInstance.mobileBottomNavItems().map(i => i.id);
      expect(bottomIds).not.toContain('my-tasks');
    });
  });
});


