// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { of } from 'rxjs';
import { ActiveCompanyService } from './active-company.service';
import { SessionTabService } from './session-tab.service';
import { fakeModule, useFakeModules } from '../modules/testing/fake-modules';
import { Company } from '../models/company.model';
import { ConfirmDialogService } from '../../shared/components/confirm-dialog/confirm-dialog.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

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

describe('ActiveCompanyService (Tab Isolation & Multi-Tenant State)', () => {
  let service: ActiveCompanyService;
  let mockHttpClient: any;
  let mockSessionTab: any;
  let mockSessionStorage: any;
  let mockLocalStorage: any;
  let tabMessageCallback: ((msg: any) => void) | null = null;

  const mockCompanyA: Company = {
    id: 1,
    name: 'شرکت آلفا',
    code: 'ALPHA',
    enabled_modules: ['warehouse', 'accounting'],
  } as Company;

  const mockCompanyB: Company = {
    id: 2,
    name: 'شرکت بتا',
    code: 'BETA',
    enabled_modules: ['warehouse', 'accounting'],
  } as Company;

  beforeEach(() => {
    mockSessionStorage = createStorageMock();
    mockLocalStorage = createStorageMock();

    Object.defineProperty(window, 'sessionStorage', { value: mockSessionStorage, writable: true, configurable: true });
    Object.defineProperty(window, 'localStorage', { value: mockLocalStorage, writable: true, configurable: true });
    (globalThis as any).sessionStorage = mockSessionStorage;
    (globalThis as any).localStorage = mockLocalStorage;

    mockHttpClient = {
      get: vi.fn().mockReturnValue(of({ companies: [mockCompanyA, mockCompanyB], is_superuser: false, count: 2 })),
      post: vi.fn().mockReturnValue(of({})),
    };

    mockSessionTab = {
      tabId: 'tab_test_123',
      onMessage: vi.fn().mockImplementation((cb) => {
        tabMessageCallback = cb;
        return () => {};
      }),
      broadcastMessage: vi.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        ActiveCompanyService,
        { provide: HttpClient, useValue: mockHttpClient },
        { provide: SessionTabService, useValue: mockSessionTab },
      ],
    });

    service = TestBed.inject(ActiveCompanyService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
    mockSessionStorage.clear();
    mockLocalStorage.clear();
    try {
      localStorage.removeItem('wh_installed_modules');
    } catch {}
  });

  it('۱. باید در حالت اولیه بدون شرکت ذخیره‌شده، مقدار null باشد', () => {
    expect(service.activeCompany).toBeNull();
    expect(service.activeCompanyId).toBeNull();
  });

  it('۲. باید با متد selectCompany شرکت در هر دو حافظه ذخیره و رویداد پنجره شلیک شود', () => {
    const eventSpy = vi.fn();
    window.addEventListener('company_context_changed', eventSpy);

    service.selectCompany(mockCompanyA);

    expect(service.activeCompany?.id).toBe(1);
    expect(service.activeCompanyId).toBe(1);
    expect(mockSessionStorage.getItem('active_company_id')).toBe('1');
    expect(mockLocalStorage.getItem('active_company_id')).toBe('1');
    expect(eventSpy).toHaveBeenCalled();

    window.removeEventListener('company_context_changed', eventSpy);
  });

  it('۳. باید در هنگام مقداردهی تب جدید، از localStorage خوانده و بلافاصله در sessionStorage قفل شود (ایزولاسیون تب)', () => {
    mockSessionStorage.clear();
    mockLocalStorage.setItem('active_company_data', JSON.stringify(mockCompanyB));
    mockLocalStorage.setItem('active_company_id', '2');

    // ایجاد یک نمونه جدید از سرویس برای شبیه‌سازی لود تب جدید
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        ActiveCompanyService,
        { provide: HttpClient, useValue: mockHttpClient },
        { provide: SessionTabService, useValue: mockSessionTab },
      ],
    });
    const newTabService = TestBed.inject(ActiveCompanyService);

    expect(newTabService.activeCompany?.id).toBe(2);
    // اطمینان از اینکه در سشن همین تب قفل شده است
    expect(mockSessionStorage.getItem('active_company_id')).toBe('2');
  });

  it('۴. باید اولویت مطلق با sessionStorage باشد حتی اگر localStorage مقدار دیگری داشته باشد (جلوگیری از State Desync)', () => {
    // تب اول شرکت آلفا را در سشن خود دارد
    mockSessionStorage.setItem('active_company_id', '1');
    mockSessionStorage.setItem('active_company_data', JSON.stringify(mockCompanyA));

    // تب دوم در این فاصله در localStorage شرکت بتا را ذخیره کرده است
    mockLocalStorage.setItem('active_company_id', '2');
    mockLocalStorage.setItem('active_company_data', JSON.stringify(mockCompanyB));

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        ActiveCompanyService,
        { provide: HttpClient, useValue: mockHttpClient },
        { provide: SessionTabService, useValue: mockSessionTab },
      ],
    });
    const isolatedTabService = TestBed.inject(ActiveCompanyService);

    // سرویس باید همچنان شرکت آلفا (سشن اختصاصی تب) را حفظ کند
    expect(isolatedTabService.activeCompany?.id).toBe(1);
    expect(isolatedTabService.activeCompany?.code).toBe('ALPHA');
  });

  it('۵. باید در صورت دریافت سیگنال AUTH_LOGOUT از کانال چندتبی، وضعیت شرکت به طور خودکار پاکسازی شود', () => {
    service.selectCompany(mockCompanyA);
    expect(service.activeCompany).not.toBeNull();

    // شبیه‌سازی رویداد خروج در تب دیگر
    if (tabMessageCallback) {
      tabMessageCallback({ type: 'AUTH_LOGOUT', sourceTabId: 'other_tab', timestamp: Date.now() });
    }

    expect(service.activeCompany).toBeNull();
    expect(mockSessionStorage.getItem('active_company_id')).toBeNull();
    expect(mockLocalStorage.getItem('active_company_id')).toBeNull();
  });

  it('۶. باید متد clearActiveCompany تمامی کلیدهای ذخیره‌سازی را در هر دو حافظه پاک کند', () => {
    service.selectCompany(mockCompanyA);
    service.clearActiveCompany();

    expect(service.activeCompany).toBeNull();
    expect(mockSessionStorage.getItem('active_company_id')).toBeNull();
    expect(mockSessionStorage.getItem('active_company_data')).toBeNull();
    expect(mockLocalStorage.getItem('active_company_id')).toBeNull();
    expect(mockLocalStorage.getItem('active_company_data')).toBeNull();
  });

  it('۷. باید با متد selectCompany کوئری‌پارامتر ?cid=... در URL مرورگر همگام شود و در صورت وجود cid در لود، شرکت متناظر انتخاب شود', () => {
    service.selectCompany(mockCompanyB);
    const url = new URL(window.location.href);
    expect(url.searchParams.get('cid')).toBe('2');

    // لود شرکت‌ها با اولویت کوئری‌پارامتر
    service.loadAvailableCompanies().subscribe(res => {
      expect(service.activeCompanyId).toBe(2);
    });
  });

  it('۸. isModuleEnabled هر ماژول را عمومی از enabled_modules شرکت فعال می‌خواند (پوسته نام ماژولی را نمی‌داند)', () => {
    // دو ماژول ساختگی: نتیجه به ماژول‌های نصب‌شده‌ی بیلد وابسته نیست
    const restore = useFakeModules(fakeModule('alpha'), fakeModule('beta'));
    try {
      service.selectCompany({ ...mockCompanyA, enabled_modules: ['alpha', 'beta'] } as Company);
      expect(service.isModuleEnabled('alpha')).toBe(true);
      expect(service.isModuleEnabled('beta')).toBe(true);

      service.selectCompany({ ...mockCompanyA, id: 99, enabled_modules: ['beta'] } as Company);
      expect(service.isModuleEnabled('alpha')).toBe(false);
      expect(service.isModuleEnabled('beta')).toBe(true);
      // پوستهٔ عملیات ماژول نیست و هرگز با فهرست شرکت بسته نمی‌شود
      expect(service.isModuleEnabled('operations')).toBe(true);
    } finally {
      restore();
    }
  });

  it('۹. بی شرکت فعال یا با پاسخ قدیمی کش (بی enabled_modules) هیچ ماژولی بسته نمی‌شود', () => {
    const restore = useFakeModules(fakeModule('alpha'), fakeModule('beta'));
    try {
      expect(service.isModuleEnabled('alpha')).toBe(true);
      service.selectCompany({ id: 5, name: 'قدیمی', code: 'OLD' } as Company);
      expect(service.isModuleEnabled('alpha')).toBe(true);
      expect(service.isModuleEnabled('beta')).toBe(true);
    } finally {
      restore();
    }
  });
  it('۱۰. با فراخوانی selectCompany با triggerReload=true در صورت تغییر شرکت باید اقدام به بازخوانی صفحه کند', () => {
    service.selectCompany(mockCompanyA, false);

    const originalLocation = window.location;
    const reloadSpy = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload: reloadSpy }
    });

    try {
      service.selectCompany(mockCompanyB, true);
      expect(service.activeCompanyId).toBe(2);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation
      });
    }
  });

  it('۱۱. در صورت انتخاب همان شرکت فعال فعلی با triggerReload=true، بازخوانی مجدد صفحه انجام نمی‌شود', () => {
    service.selectCompany(mockCompanyA, false);

    const originalLocation = window.location;
    const reloadSpy = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload: reloadSpy }
    });

    try {
      service.selectCompany(mockCompanyA, true);
      expect(reloadSpy).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation
      });
    }
  });

  it('۱۲. switchCompany با فیلد تغییریافتهٔ ذخیره‌نشده اول تایید می‌گیرد؛ با «ماندن» شرکت عوض نمی‌شود', async () => {
    service.selectCompany(mockCompanyA, false);
    const dialog = TestBed.inject(ConfirmDialogService);
    const openSpy = vi.spyOn(dialog, 'open').mockResolvedValue(false);
    const selectSpy = vi.spyOn(service, 'selectCompany');
    const input = document.createElement('input');
    input.className = 'ng-dirty';
    document.body.appendChild(input);
    try {
      await expect(service.switchCompany(mockCompanyB)).resolves.toBe(false);
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(selectSpy).not.toHaveBeenCalled();
      expect(service.activeCompanyId).toBe(1);
    } finally {
      input.remove();
    }
  });

  it('۱۳. switchCompany بدون فیلد تغییریافته بی‌پرسش با بارگذاری دوباره عوض می‌کند', async () => {
    service.selectCompany(mockCompanyA, false);
    const openSpy = vi.spyOn(TestBed.inject(ConfirmDialogService), 'open');
    const selectSpy = vi.spyOn(service, 'selectCompany').mockImplementation(() => {});
    await expect(service.switchCompany(mockCompanyB)).resolves.toBe(true);
    expect(openSpy).not.toHaveBeenCalled();
    expect(selectSpy).toHaveBeenCalledWith(mockCompanyB, true);
  });

  describe('openInCompany (سند گردش از «کارهای من» یا اعلان)', () => {
    beforeEach(() => {
      service.selectCompany(mockCompanyA, false);
      (service as any).availableCompaniesSubject.next([mockCompanyA, mockCompanyB]);
    });

    it('۱۴. سند شرکت دیگر: آدرس سند به تاریخچه می‌رود و همان شرکت با بارگذاری دوباره فعال می‌شود', async () => {
      const navSpy = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
      const pushSpy = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
      const selectSpy = vi.spyOn(service, 'selectCompany').mockImplementation(() => {});
      await expect(service.openInCompany('/app/finance/petty-statement/20', 2)).resolves.toBe(true);
      expect(pushSpy).toHaveBeenCalledWith({}, '', '/app/finance/petty-statement/20');
      expect(selectSpy).toHaveBeenCalledWith(mockCompanyB, true);
      expect(navSpy).not.toHaveBeenCalled();
    });

    it('۱۵. بی شناسهٔ شرکت، ?cid= خود آدرس (اعلان) خوانده می‌شود', async () => {
      vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
      const selectSpy = vi.spyOn(service, 'selectCompany').mockImplementation(() => {});
      await service.openInCompany('/app/finance/invoices/7/pay?cid=2');
      expect(selectSpy).toHaveBeenCalledWith(mockCompanyB, true);
    });

    it('۱۶. همان شرکت فعال، شرکتِ بیرون از فهرست کاربر یا حالت «همهٔ شرکت‌ها»: ناوبری عادی بی تعویض شرکت', async () => {
      const navSpy = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
      const pushSpy = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
      const switchSpy = vi.spyOn(service, 'switchCompany');
      await service.openInCompany('/app/finance/petty-statement/20', 1);
      await service.openInCompany('/app/finance/petty-statement/21', 99);
      await service.openInCompany('/app/finance/petty-statement/22?cid=1');
      service.selectCompany(null, false);
      await service.openInCompany('/app/finance/petty-statement/23', 2);
      // router.navigate همگام‌سازی ?cid= در selectCompany هم از navigateByUrl می‌گذرد (با UrlTree)؛ فقط آدرس‌های متنی
      expect(navSpy.mock.calls.map((c) => c[0]).filter((u) => typeof u === 'string')).toEqual([
        '/app/finance/petty-statement/20',
        '/app/finance/petty-statement/21',
        '/app/finance/petty-statement/22?cid=1',
        '/app/finance/petty-statement/23',
      ]);
      expect(switchSpy).not.toHaveBeenCalled();
      expect(pushSpy).not.toHaveBeenCalled();
    });

    it('۱۷. «ماندن» در تایید فیلد ذخیره‌نشده: آدرس و شرکت دست نمی‌خورند', async () => {
      vi.spyOn(TestBed.inject(ConfirmDialogService), 'open').mockResolvedValue(false);
      const pushSpy = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
      const input = document.createElement('input');
      input.className = 'ng-dirty';
      document.body.appendChild(input);
      try {
        await expect(service.openInCompany('/app/finance/petty-statement/20', 2)).resolves.toBe(false);
        expect(pushSpy).not.toHaveBeenCalled();
        expect(service.activeCompanyId).toBe(1);
      } finally {
        input.remove();
      }
    });
  });

  it('۱۸. ensureCompanyReady تا پایان درخواست در حال اجرای شرکت‌ها صبر می‌کند و هدر را می‌نشاند', () => {
    mockHttpClient.get.mockReturnValue(of({ companies: [mockCompanyA], is_superuser: false, count: 1 }));
    let done = false;
    service.ensureCompanyReady().subscribe(() => { done = true; });
    expect(done).toBe(true);
    expect(service.activeCompanyId).toBe(1);
    expect(mockSessionStorage.getItem('active_company_id')).toBe('1');

    const callsAfterFirst = mockHttpClient.get.mock.calls.length;
    service.ensureCompanyReady().subscribe();
    expect(mockHttpClient.get.mock.calls.length).toBe(callsAfterFirst);
  });

  it('۱۹. اگر شناسه شرکت در حافظه باشد ولی از sessionStorage پاک شده باشد، loadAvailableCompanies آن را بازسازی می‌کند', () => {
    service.selectCompany(mockCompanyA, false, false);
    mockSessionStorage.removeItem('active_company_id');
    mockHttpClient.get.mockReturnValue(of({ companies: [mockCompanyA], is_superuser: false, count: 1 }));

    service.loadAvailableCompanies().subscribe();
    expect(mockSessionStorage.getItem('active_company_id')).toBe('1');
    expect(mockLocalStorage.getItem('active_company_id')).toBe('1');
  });

  it('۲۰. ensureCompanyReady در حین گارد ناوبری، تاریخچه و router.navigate را تغییر نمی‌دهد تا ناوبری بعد از ورود باطل نشود', () => {
    const router = TestBed.inject(Router);
    const navSpy = vi.spyOn(router, 'navigate');
    const replaceSpy = vi.spyOn(window.history, 'replaceState');
    mockHttpClient.get.mockReturnValue(of({ companies: [mockCompanyA], is_superuser: false, count: 1 }));

    let done = false;
    service.ensureCompanyReady().subscribe(() => { done = true; });

    expect(done).toBe(true);
    expect(service.activeCompanyId).toBe(1);
    expect(mockSessionStorage.getItem('active_company_id')).toBe('1');
    expect(navSpy).not.toHaveBeenCalled();
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it('۲۱. اگر ناوبری انگولار در حال اجرا باشد، selectCompany ناوبری رقیب router.navigate شروع نمی‌کند', () => {
    const router = TestBed.inject(Router);
    const navSpy = vi.spyOn(router, 'navigate');
    const replaceSpy = vi.spyOn(window.history, 'replaceState');
    vi.spyOn(router, 'currentNavigation').mockReturnValue({ id: 1 } as any);

    service.selectCompany(mockCompanyB, false, true);

    expect(service.activeCompanyId).toBe(2);
    expect(mockSessionStorage.getItem('active_company_id')).toBe('2');
    expect(navSpy).not.toHaveBeenCalled();
    expect(replaceSpy).not.toHaveBeenCalled();
  });
});