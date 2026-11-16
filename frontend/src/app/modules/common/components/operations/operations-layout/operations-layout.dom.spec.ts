// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Injector, runInInjectionContext } from '@angular/core';
import { of } from 'rxjs';
import { Router, ActivatedRoute } from '@angular/router';
import { OperationsLayoutComponent } from './operations-layout';
import { AuthService } from '../../../../../core/auth/auth.service';
import { AppPersonaService } from '../../../../../core/services/app-persona.service';
import { SystemHealthService } from '../../../../../core/services/system-health.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { CommunicationService } from '../../../../../core/services/communication.service';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { ModuleRegistryService } from '../../../../../core/modules/module-registry.service';
import { NO_ERRORS_SCHEMA, signal, Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MobileBrandBarComponent } from '../../../../../shared/components/mobile-bottom-nav/mobile-brand-bar.component';
import { MobileBottomNavComponent } from '../../../../../shared/components/mobile-bottom-nav/mobile-bottom-nav.component';

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { SwUpdate } from '@angular/service-worker';
import { By } from '@angular/platform-browser';


@Component({
  selector: 'app-notification-center',
  standalone: true,
  template: ''
})
class StubNotificationCenterComponent {
  isOpen = signal(false);
  unreadCount = signal(0);
  hasNewPulse = signal(false);
  toggleDropdown = vi.fn();
}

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

describe('OperationsLayoutComponent DOM & Modular Navigation Tests', () => {
  let component: OperationsLayoutComponent;
  let injector: Injector;
  let mockRegistry: any;
  let mockRouter: any;
  let mockAuth: any;
  let mockPersona: any;
  let mockHealth: any;
  let mockComm: any;
  let mockActiveCompany: any;
  let activeModuleCodes: string[];

  beforeEach(() => {
    mockRouter = {
      navigate: vi.fn(),
      url: '/app/operations/cockpit',
      events: of()
    };

    mockAuth = {
      isLoggedIn: () => true,
      userName: () => 'مدیر سامانه',
      user: () => ({ username: 'admin', is_superuser: true, roles: ['superuser'] }),
      userRoleTitles: () => ['مدیر ارشد'],
      isSuperuser: () => true,
      userPermissions: () => ['admin_all']
    };

    mockPersona = {
      isSuperuser: () => true,
      activePersonaRole: () => 'superuser',
      activeApp: () => 'operations'
    };

    mockHealth = {
      healthScore$: of(100),
      websocketHealth$: of(undefined),
      isDiagnosing$: of(false)
    };

    mockComm = {
      hasActiveConversation: () => false,
      isChatEnabled: () => false,
      isChatAvailable: () => false,
      totalUnreadCount: () => 0,
      hasNewIncomingPulse: () => false,
      isChatDrawerOpen: Object.assign(vi.fn().mockReturnValue(false), { set: vi.fn() }),
      hasNewIncomingPulseSignal: Object.assign(vi.fn().mockReturnValue(false), { set: vi.fn() }),
      activeConversation$: { value: null },
      closeActiveConversation: vi.fn(),
      markAsRead: vi.fn()
    };

    mockActiveCompany = {
      activeCompany: { id: 1, name: 'شرکت اصلی', enabled_modules: ['warehouse', 'accounting'] },
      isModuleEnabled: vi.fn().mockReturnValue(true),
      availableCompanies: [{ id: 1, name: 'شرکت اصلی' }],
      availableCompanies$: of([{ id: 1, name: 'شرکت اصلی' }]),
      loadAvailableCompanies: vi.fn().mockReturnValue(of([]))
    };

    activeModuleCodes = ['warehouse', 'accounting'];

    mockRegistry = {
      getExtensions: vi.fn().mockImplementation((point: string) => {
        if (point === 'operations') {
          const list: any[] = [];
          if (activeModuleCodes.includes('warehouse')) {
            list.push({
              moduleCode: 'warehouse',
              extension: {
                quickLink: { title: 'سامانه انبارداری', route: '/app/warehouse' },
                shellLink: { labelFa: 'انبارداری', mobileLabelFa: 'ورود به انبارداری', route: '/app/warehouse/dashboard', icon: 'package', accent: 'indigo' },
                sourceSettings: { labelFa: 'تنظیمات منبع (انبار)', route: '/app/warehouse/wh-settings' },
                syncMonitorScope: 'warehouse'
              }
            });
          }
          if (activeModuleCodes.includes('accounting')) {
            list.push({
              moduleCode: 'accounting',
              extension: {
                quickLink: { title: 'سامانه مالی و پرسنلی', route: '/app/finance' },
                shellLink: { labelFa: 'مالی', mobileLabelFa: 'ورود به سامانه مالی', route: '/app/finance', icon: 'credit-card', accent: 'emerald' },
                hasExpiringDocsWidget: true,
                syncMonitorScope: 'accounting'
              }
            });
          }
          return list;
        }
        return [];
      })
    };

    injector = Injector.create({
      providers: [
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: { snapshot: { data: {} } } },
        { provide: AuthService, useValue: mockAuth },
        { provide: AppPersonaService, useValue: mockPersona },
        { provide: SystemHealthService, useValue: mockHealth },
        { provide: NavigationHistoryService, useValue: { getRecentBreadcrumbs: () => [], canGoBack: () => false, canGoForward: () => false } },
        { provide: CommunicationService, useValue: mockComm },
        { provide: ActiveCompanyService, useValue: mockActiveCompany },
        { provide: ModuleRegistryService, useValue: mockRegistry }
      ]
    });

    runInInjectionContext(injector, () => {
      component = new OperationsLayoutComponent();
      component.ngOnInit();
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('پروفایل ۱: نصب کامل (هر دو ماژول انبار و مالی) — نمایش همزمان پیوندهای سایدبار به هر دو ماژول', () => {
    activeModuleCodes = ['warehouse', 'accounting'];
    mockActiveCompany.isModuleEnabled.mockReturnValue(true);

    expect(component.moduleShellLinks.some(l => l.code === 'warehouse')).toBe(true);
    expect(component.moduleShellLinks.some(l => l.code === 'accounting')).toBe(true);
    expect(component.hasMultipleConnectedModules).toBe(true);
    expect(component.hasAnyConnectedModule).toBe(true);

    component.goToModule(component.moduleShellLinks.find(l => l.code === 'warehouse')!.route);
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/warehouse/dashboard']);

    component.goToModule(component.moduleShellLinks.find(l => l.code === 'accounting')!.route);
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/finance']);
  });

  it('پروفایل ۲: تک‌ماژول انبارداری (بدون مالی) — نمایش انحصاری پیوند انبار و عنوان سامانه متصل', () => {
    activeModuleCodes = ['warehouse'];
    mockActiveCompany.isModuleEnabled.mockReturnValue(true);

    expect(component.moduleShellLinks.some(l => l.code === 'warehouse')).toBe(true);
    expect(component.moduleShellLinks.some(l => l.code === 'accounting')).toBe(false);
    expect(component.hasMultipleConnectedModules).toBe(false);
    expect(component.hasAnyConnectedModule).toBe(true);
  });

  it('پروفایل ۳: تک‌ماژول مالی (بدون انبار) — نمایش انحصاری پیوند مالی و حذف پیوند انبارداری', () => {
    activeModuleCodes = ['accounting'];
    mockActiveCompany.isModuleEnabled.mockImplementation((code: string) => code !== 'warehouse');

    expect(component.moduleShellLinks.some(l => l.code === 'warehouse')).toBe(false);
    expect(component.moduleShellLinks.some(l => l.code === 'accounting')).toBe(true);
    expect(component.hasMultipleConnectedModules).toBe(false);
    expect(component.hasAnyConnectedModule).toBe(true);
  });

  it('ماژولی که شرکت فعال خاموش کرده (enabled_modules) در پیوندهای پوسته دیده نمی‌شود؛ قاعده برای هر ماژول یکی است', () => {
    activeModuleCodes = ['warehouse', 'accounting'];
    mockActiveCompany.isModuleEnabled.mockImplementation((code: string) => code !== 'accounting');

    expect(component.moduleShellLinks.some(l => l.code === 'warehouse')).toBe(true);
    expect(component.moduleShellLinks.some(l => l.code === 'accounting')).toBe(false);
    expect(mockActiveCompany.isModuleEnabled).toHaveBeenCalledWith('accounting');
  });

  it('عملکرد منوی تاشو و نوار کناری در مرکز عملیات', () => {
    expect(component.isSidebarCollapsed()).toBe(false);
    component.toggleSidebar();
    expect(component.isSidebarCollapsed()).toBe(true);

    expect(component.isMobileMenuOpen()).toBe(false);
    component.toggleMobileMenu();
    expect(component.isMobileMenuOpen()).toBe(true);
    component.closeMobileMenu();
    expect(component.isMobileMenuOpen()).toBe(false);
  });

  it('ماژول ساختگی سوم sample با routePrefix برابر /app/sample — پیوند سریع در operations-layout دیده می‌شود', () => {
    activeModuleCodes = ['warehouse', 'accounting', 'sample'];
    const prevGetExtensions = mockRegistry.getExtensions;
    mockRegistry.getExtensions = vi.fn().mockImplementation((point: string) => {
      const list = prevGetExtensions(point);
      if (point === 'operations') {
        list.push({
          moduleCode: 'sample',
          extension: {
            quickLink: { title: 'ماژول نمونه', route: '/app/sample', icon: 'box' },
            syncMonitorScope: 'sample'
          }
        });
      }
      return list;
    });

    const extra = component.extraQuickLinks;
    expect(extra.length).toBe(1);
    expect(extra[0].code).toBe('sample');
    expect(extra[0].title).toBe('ماژول نمونه');
    expect(extra[0].route).toBe('/app/sample');
    expect(component.hasAnyConnectedModule).toBe(true);

    component.navigateToQuickLink('/app/sample');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/sample']);
  });

  describe('Mobile navigation phase 4 (brand bar, bottom nav, shortLabel)', () => {
    it('every entry of component.navItems has a non-empty shortLabel', () => {
      expect(component.navItems.length).toBeGreaterThan(0);
      for (const item of component.navItems) {
        expect(item.shortLabel).toBeDefined();
        expect(item.shortLabel.trim().length).toBeGreaterThan(0);
      }
    });

    it('mobileBottomNavItems()[0] has id cockpit, label فرماندهی and active true when the active route is cockpit', () => {
      component.activeRoute.set('cockpit');
      const items = component.mobileBottomNavItems();
      expect(items[0]).toEqual(expect.objectContaining({
        id: 'cockpit',
        label: 'فرماندهی',
        active: true
      }));
    });

    it('app-mobile-brand-bar and app-mobile-bottom-nav are rendered', async () => {
      TestBed.overrideComponent(OperationsLayoutComponent, {
        set: {
          imports: [CommonModule, MobileBrandBarComponent, MobileBottomNavComponent, StubNotificationCenterComponent],
          schemas: [NO_ERRORS_SCHEMA]
        }
      });

      await TestBed.configureTestingModule({
        imports: [OperationsLayoutComponent],
        providers: [
          { provide: Router, useValue: mockRouter },
          { provide: ActivatedRoute, useValue: { snapshot: { data: {} } } },
          { provide: AuthService, useValue: mockAuth },
          { provide: AppPersonaService, useValue: mockPersona },
          { provide: SystemHealthService, useValue: mockHealth },
          { provide: NavigationHistoryService, useValue: { getRecentBreadcrumbs: () => [], canGoBack: () => false, canGoForward: () => false } },
          { provide: CommunicationService, useValue: mockComm },
          { provide: ActiveCompanyService, useValue: mockActiveCompany },
          { provide: ModuleRegistryService, useValue: mockRegistry },
          provideHttpClient(),
          provideHttpClientTesting(),
          { provide: SwUpdate, useValue: { isEnabled: false } }
        ]
      }).compileComponents();

      const fixture = TestBed.createComponent(OperationsLayoutComponent);
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('app-mobile-brand-bar')).not.toBeNull();
      expect(fixture.nativeElement.querySelector('app-mobile-bottom-nav')).not.toBeNull();
    });

    it('onMobileBottomNavItem("snapshots") navigates to /app/operations/snapshots', () => {
      component.onMobileBottomNavItem('snapshots');
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/operations/snapshots']);
    });

    it('mobileBottomNavItems().length equals component.navItems.length', () => {
      expect(component.mobileBottomNavItems().length).toBe(component.navItems.length);
    });

    it('clicking the mobile menu button in the header toggles isMobileMenuOpen() from false to true', async () => {
      TestBed.overrideComponent(OperationsLayoutComponent, {
        set: {
          imports: [CommonModule, MobileBrandBarComponent, MobileBottomNavComponent, StubNotificationCenterComponent],
          schemas: [NO_ERRORS_SCHEMA]
        }
      });

      await TestBed.configureTestingModule({
        imports: [OperationsLayoutComponent],
        providers: [
          { provide: Router, useValue: mockRouter },
          { provide: ActivatedRoute, useValue: { snapshot: { data: {} } } },
          { provide: AuthService, useValue: mockAuth },
          { provide: AppPersonaService, useValue: mockPersona },
          { provide: SystemHealthService, useValue: mockHealth },
          { provide: NavigationHistoryService, useValue: { getRecentBreadcrumbs: () => [], canGoBack: () => false, canGoForward: () => false } },
          { provide: CommunicationService, useValue: mockComm },
          { provide: ActiveCompanyService, useValue: mockActiveCompany },
          { provide: ModuleRegistryService, useValue: mockRegistry },
          provideHttpClient(),
          provideHttpClientTesting(),
          { provide: SwUpdate, useValue: { isEnabled: false } }
        ]
      }).compileComponents();

      const fixture = TestBed.createComponent(OperationsLayoutComponent);
      fixture.detectChanges();

      const opComp = fixture.componentInstance;
      expect(opComp.isMobileMenuOpen()).toBe(false);

      const btn = fixture.nativeElement.querySelector('[data-testid="mobile-header-menu"]') as HTMLButtonElement;
      expect(btn).not.toBeNull();
      btn.click();
      fixture.detectChanges();

      expect(opComp.isMobileMenuOpen()).toBe(true);
    });

    it('دکمه «کار من» در سایدبار و هدر مرکز عملیات رندر می‌شود و openMyTasks به /app/my-tasks می‌رود', async () => {
      mockRouter.navigateByUrl = vi.fn();
      TestBed.overrideComponent(OperationsLayoutComponent, {
        set: {
          imports: [CommonModule, MobileBrandBarComponent, MobileBottomNavComponent, StubNotificationCenterComponent],
          schemas: [NO_ERRORS_SCHEMA]
        }
      });

      await TestBed.configureTestingModule({
        imports: [OperationsLayoutComponent],
        providers: [
          { provide: Router, useValue: mockRouter },
          { provide: ActivatedRoute, useValue: { snapshot: { data: {} } } },
          { provide: AuthService, useValue: mockAuth },
          { provide: AppPersonaService, useValue: mockPersona },
          { provide: SystemHealthService, useValue: mockHealth },
          { provide: NavigationHistoryService, useValue: { getRecentBreadcrumbs: () => [], canGoBack: () => false, canGoForward: () => false } },
          { provide: CommunicationService, useValue: mockComm },
          { provide: ActiveCompanyService, useValue: mockActiveCompany },
          { provide: ModuleRegistryService, useValue: mockRegistry },
          provideHttpClient(),
          provideHttpClientTesting(),
          { provide: SwUpdate, useValue: { isEnabled: false } }
        ]
      }).compileComponents();

      const fixture = TestBed.createComponent(OperationsLayoutComponent);
      fixture.detectChanges();

      const sidebarBtn = fixture.nativeElement.querySelector('[data-testid="ops-sidebar-my-tasks"]') as HTMLButtonElement;
      const headerBtn = fixture.nativeElement.querySelector('[data-testid="ops-header-my-tasks"]') as HTMLButtonElement;
      expect(sidebarBtn).not.toBeNull();
      expect(headerBtn).not.toBeNull();
      expect(sidebarBtn.textContent).toContain('کار من');

      sidebarBtn.click();
      expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('/app/my-tasks');
    });
  });
});

