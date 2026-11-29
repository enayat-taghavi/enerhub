import { Injectable, inject, signal, computed } from '@angular/core';
import { Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable, of } from 'rxjs';
import { tap, catchError, map } from 'rxjs/operators';
import { environment } from '../../../environments/environment';
import { Company, UserAvailableCompaniesResponse } from '../models/company.model';
import { SessionTabService } from './session-tab.service';
import { ModuleRegistryService } from '../modules/module-registry.service';
import { ConfirmDialogService } from '../../shared/components/confirm-dialog/confirm-dialog.component';
import { showCompanySwitchSplash } from '../utils/boot-splash';

@Injectable({
  providedIn: 'root'
})
export class ActiveCompanyService {
  private http = inject(HttpClient);
  private moduleRegistry = inject(ModuleRegistryService);

  /** شرکت‌ها در هسته‌اند؛ با نصب حسابداری، نسخهٔ کامل‌تر حسابداری خوانده می‌شود (مانند CompanyApiService). */
  private get apiUrl(): string {
    const ep = this.moduleRegistry.getExtensions('companyApiEndpoints')[0]?.extension;
    return ep?.companiesEndpoint
      ? `${environment.apiUrl}${ep.companiesEndpoint}`
      : `${environment.apiUrl}/org/companies`;
  }

  private activeCompanySubject = new BehaviorSubject<Company | null>(null);
  public activeCompany$ = this.activeCompanySubject.asObservable();
  public activeCompanySignal = signal<Company | null>(null);

  private availableCompaniesSubject = new BehaviorSubject<Company[]>([]);
  public availableCompanies$ = this.availableCompaniesSubject.asObservable();

  private isModalOpenSubject = new BehaviorSubject<boolean>(false);
  public isModalOpen$ = this.isModalOpenSubject.asObservable();

  private isSuperuserSubject = new BehaviorSubject<boolean>(false);
  public isSuperuser$ = this.isSuperuserSubject.asObservable();

  private isFirstBootSubject = new BehaviorSubject<boolean>(false);
  public isFirstBoot$ = this.isFirstBootSubject.asObservable();
  public isFirstBootSignal = signal<boolean>(false);

  private isLoadingSubject = new BehaviorSubject<boolean>(false);
  public isLoading$ = this.isLoadingSubject.asObservable();

  /**
   * آیا ماژول با کد `code` برای شرکت فعال روشن است (فهرست عمومی `enabled_modules` شرکت)؟
   * بی شرکت فعال روشن به حساب می‌آید؛ نصب بودن ماژول را `ModuleRegistryService` جداگانه می‌سنجد.
   * چون سیگنال شرکت فعال را می‌خواند، در computed و قالب‌ها واکنش‌گراست.
   */
  isModuleEnabled(code: string): boolean {
    return this.moduleRegistry.isModuleEnabledForCompany(code, this.activeCompanySignal());
  }

  /**
   * کاربر دست‌کم در یک شرکت تب «مدارک» استودیو را می‌بیند: بخش هستهٔ اسناد مادر، یا بخش مشارکتی
   * همان تب (studioSections با slot «documents»، مثل بایگانی مدارک ماژول) با سطح خواندن.
   */
  public hasCompanyDocumentsAccess = computed<boolean>(() => {
    if (this.isSuperuserSubject.value) return true;
    return this.manageableCompanies().some(c => this.canReadCompanyDocuments(c));
  });

  private canReadCompanyDocuments(company: Company): boolean {
    const sections = ['founding_docs', ...this.moduleRegistry.getExtensions('companies')
      .flatMap(e => e.extension.studioSections || [])
      .filter(s => s.slot === 'documents' && !!s.permissionSection)
      .map(s => s.permissionSection as string)];
    return sections.some(k => (company.section_levels?.[k] ?? 'none') !== 'none');
  }

  /**
   * شرکت مقصد تب «مدارک»: شرکت فعال اگر کاربر مدارک آن را می‌بیند، وگرنه نخستین شرکتی که می‌بیند؛
   * null یعنی فهرست شرکت‌ها (مدیر کل بی شرکت فعال، یا فهرست هنوز دریافت نشده).
   */
  public companyDocumentsTargetId(): number | null {
    const activeId = this.activeCompanyId;
    if (this.isSuperuserSubject.value) return activeId;
    const readable = this.manageableCompanies().filter(c => this.canReadCompanyDocuments(c));
    return readable.find(c => c.id === activeId)?.id ?? readable[0]?.id ?? null;
  }

  /**
   * شرکت مقصد یک تب هستهٔ استودیو با بخش مجوز `section` (مثلاً «پروژه‌ها و بخش‌ها»): شرکت فعال اگر کاربر آن بخش را
   * در آن می‌خواند، وگرنه نخستین شرکتی که می‌خواند؛ null یعنی فهرست شرکت‌ها.
   */
  public companySectionTargetId(section: string): number | null {
    const activeId = this.activeCompanyId;
    if (this.isSuperuserSubject.value) return activeId;
    const readable = this.manageableCompanies().filter(c => (c.section_levels?.[section] ?? 'none') !== 'none');
    return readable.find(c => c.id === activeId)?.id ?? readable[0]?.id ?? null;
  }

  private sessionTab = inject(SessionTabService, { optional: true });
  private router = inject(Router, { optional: true });
  private confirmDialog = inject(ConfirmDialogService, { optional: true });

  /**
   * تعویض شرکت به دست کاربر (فهرست شرکت‌ها): صفحه از نو بارگذاری می‌شود؛
   * اگر فرمی تغییر ذخیره‌نشده دارد، اول تایید می‌گیرد. false یعنی کاربر ماندن را انتخاب کرد.
   */
  public async switchCompany(company: Company | null, openUrl?: string): Promise<boolean> {
    const current = this.activeCompanySubject.value;
    const isSameId = (current?.id ?? null) === (company?.id ?? null);
    if (!isSameId && this.hasUnsavedInput() && this.confirmDialog) {
      const ok = await this.confirmDialog.open({
        title: 'تغییرات ذخیره نشده',
        message: 'با تعویض شرکت صفحه از نو باز می‌شود و نوشته‌های ذخیره‌نشده از بین می‌رود.',
        type: 'warning',
        confirmText: 'تعویض شرکت',
        cancelText: 'ماندن',
      });
      if (ok !== true) return false;
    }
    // آدرس مقصد (openInCompany) پیش از بارگذاری دوباره به تاریخچه می‌رود تا برنامه روی همان بالا بیاید
    if (openUrl && !isSameId && typeof window !== 'undefined') window.history.pushState({}, '', openUrl);
    this.selectCompany(company, true);
    return true;
  }

  /**
   * باز کردن آدرسی درون برنامه که مال شرکتی معین است (سند گردش از «کارهای من» یا اعلان):
   * اگر شرکت فعال چیز دیگری است، اول به همان شرکت می‌رود (با همان تایید و بارگذاری دوبارهٔ switchCompany)
   * و برنامه روی همان آدرس بالا می‌آید؛ وگرنه ناوبری عادی. بی companyId، ?cid= خود آدرس خوانده می‌شود.
   * حالت «همهٔ شرکت‌ها» (شرکت فعال تهی) و شرکتی که در فهرست کاربر نیست، ناوبری عادی است.
   */
  public async openInCompany(url: string, companyId?: number | null): Promise<boolean> {
    const cid = companyId ?? cidOfUrl(url);
    const active = this.activeCompanyId;
    const target = cid && active !== null && cid !== active
      ? this.availableCompanies.find((c) => c.id === cid)
      : undefined;
    if (!target) {
      try {
        return (await this.router?.navigateByUrl(url)) ?? false;
      } catch {
        return false;
      }
    }
    return this.switchCompany(target, url);
  }

  /** فیلدی که کاربر تغییرش داده و هنوز روی صفحه است (کلاس ng-dirty انگولار) */
  private hasUnsavedInput(): boolean {
    return typeof document !== 'undefined'
      && !!document.querySelector('form.ng-dirty, input.ng-dirty, textarea.ng-dirty, select.ng-dirty');
  }

  constructor() {
    this.restoreActiveCompany();
    this.listenToMultiTabEvents();
  }

  private listenToMultiTabEvents(): void {
    if (!this.sessionTab) return;
    this.sessionTab.onMessage((msg) => {
      if (msg.type === 'AUTH_LOGOUT') {
        this.clearActiveCompany();
      }
    });
  }

  get activeCompany(): Company | null {
    return this.activeCompanySubject.value;
  }

  get activeCompanyId(): number | null {
    return this.activeCompany?.id || null;
  }

  get availableCompanies(): Company[] {
    return this.availableCompaniesSubject.value;
  }

  get isSuperuser(): boolean {
    return this.isSuperuserSubject.value;
  }

  /**
   * شرکت‌هایی که کاربر دست‌کم یک بخش آن‌ها را می‌خواند، با سطح هر بخش (حالت محدود استودیو و کاشی «شرکت‌ها»).
   * آخرین فهرست دریافت‌شده نگه داشته می‌شود تا بازگشایی آفلاین هم آن را داشته باشد.
   */
  public manageableCompanies = signal<Company[]>(ActiveCompanyService.readStoredList('wh_manageable_companies'));

  private static readStoredList(key: string): Company[] {
    try {
      if (typeof window === 'undefined') return [];
      const parsed = JSON.parse(sessionStorage.getItem(key) || localStorage.getItem(key) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  /** بدون پوشاندن خطا (ورود باید «خطای اتصال» را از «بی‌مجوز» جدا کند) */
  public fetchManageableCompanies(): Observable<Company[]> {
    return this.http.get<UserAvailableCompaniesResponse>(`${this.apiUrl}/user-available/?scope=manage`).pipe(
      map((res) => res.companies || []),
      tap((comps) => {
        this.manageableCompanies.set(comps);
        try {
          if (typeof window !== 'undefined') {
            const json = JSON.stringify(comps);
            sessionStorage.setItem('wh_manageable_companies', json);
            localStorage.setItem('wh_manageable_companies', json);
          }
        } catch {}
      })
    );
  }

  public loadManageableCompanies(): Observable<Company[]> {
    // خطا یا قطع اتصال: آخرین فهرست دریافت‌شده جایگزین فهرست تهی نمی‌شود
    return this.fetchManageableCompanies().pipe(catchError(() => of(this.manageableCompanies())));
  }

  public openFirstBootWizard(): void {
    this.isFirstBootSubject.next(true);
    this.isFirstBootSignal.set(true);
  }

  public closeFirstBootWizard(): void {
    this.isFirstBootSubject.next(false);
    this.isFirstBootSignal.set(false);
  }

  /**
   * بازیابی وضعیت شرکت با اولویت مطلق سشن تب (Tab-Scoped Isolation)
   * جهت جلوگیری از تداخل اطلاعات بین تب‌های همزمان مرورگر (State Desync)
   */
  private restoreActiveCompany(): void {
    if (typeof window === 'undefined') return;

    try {
      // کش فهرست بایگانی قدیمی (scope=documents)؛ جایش را فهرست حالت محدود گرفته است
      sessionStorage.removeItem('wh_document_companies');
      localStorage.removeItem('wh_document_companies');
    } catch {
      // Ignored
    }

    try {
      // ۱. اولویت نخست: بررسی حافظه ایزوله همین تب
      let saved = sessionStorage.getItem('active_company_data');
      if (!saved) {
        // ۲. اگر تب جدید است، از آخرین وضعیت در localStorage پیش‌مقداردهی می‌شود
        saved = localStorage.getItem('active_company_data');
        if (saved) {
          // ۳. بلافاصله در سشن همین تب قفل می‌شود تا از تغییرات آتی سایر تب‌ها ایزوله بماند
          sessionStorage.setItem('active_company_data', saved);
          try {
            const parsed = JSON.parse(saved) as Company;
            if (parsed?.id) {
              sessionStorage.setItem('active_company_id', String(parsed.id));
            }
          } catch {}
        }
      }

      if (saved) {
        const parsed = JSON.parse(saved) as Company;
        if (parsed && parsed.id) {
          this.activeCompanySubject.next(parsed);
          this.activeCompanySignal.set(parsed);
          // اطمینان از همگام بودن کلید شناسه در سشن همین تب برای اینترسپتور
          sessionStorage.setItem('active_company_id', String(parsed.id));
        }
      }

      // ۴. بازیابی لیست شرکت‌های مجاز و وضعیت سوپریوزر جهت حل Race Condition در اولین رندر
      const savedAvailable = sessionStorage.getItem('user_available_companies') || localStorage.getItem('user_available_companies');
      if (savedAvailable) {
        const parsedComps = JSON.parse(savedAvailable) as Company[];
        if (Array.isArray(parsedComps) && parsedComps.length > 0) {
          this.availableCompaniesSubject.next(parsedComps);
        }
      }
      const savedSuper = sessionStorage.getItem('user_is_superuser') || localStorage.getItem('user_is_superuser');
      if (savedSuper !== null) {
        this.isSuperuserSubject.next(savedSuper === 'true');
      } else {
        // بازیابی وضعیت مدیر ارشد از پروفایل کاربری ذخیره‌شده
        const userProfileStr = localStorage.getItem('wh_user_profile');
        if (userProfileStr) {
          try {
            const profile = JSON.parse(userProfileStr);
            if (profile?.is_superuser || profile?.roles?.includes('superuser') || profile?.permissions?.includes('admin_all')) {
              this.isSuperuserSubject.next(true);
            }
          } catch {}
        }
      }
    } catch {
      // Ignored
    }
  }

  private inFlightAvailableRequest$: Observable<UserAvailableCompaniesResponse> | null = null;
  private hasLoadedAvailable = false;

  /**
   * برای مسیرهایی که در اولین بارگذاری پس از ورود به هدر X-Company-ID نیاز دارند:
   * اگر هنوز شرکت فعال در حافظه نیست و فهرست شرکت‌های مجاز یک بار هم دریافت نشده،
   * منتظر پایان درخواستِ در حال اجرای user-available می‌ماند (بی درخواست اضافه).
   */
  public ensureCompanyReady(): Observable<void> {
    if (this.activeCompanyId !== null) {
      if (typeof window !== 'undefined' && !sessionStorage.getItem('active_company_id')) {
        sessionStorage.setItem('active_company_id', String(this.activeCompanyId));
      }
      return of(undefined);
    }
    if (this.hasLoadedAvailable) {
      return of(undefined);
    }
    return this.loadAvailableCompanies(false, false).pipe(map(() => undefined));
  }

  public loadAvailableCompanies(forcePrompt: boolean = false, syncRouter: boolean = true): Observable<UserAvailableCompaniesResponse> {
    if (this.inFlightAvailableRequest$) {
      return this.inFlightAvailableRequest$;
    }

    this.isLoadingSubject.next(true);
    this.loadManageableCompanies().subscribe();

    this.inFlightAvailableRequest$ = this.http.get<UserAvailableCompaniesResponse>(`${this.apiUrl}/user-available/`).pipe(
      tap((res) => {
        this.isLoadingSubject.next(false);
        this.inFlightAvailableRequest$ = null;
        this.hasLoadedAvailable = true;
        const companies = res.companies || [];
        this.availableCompaniesSubject.next(companies);
        this.isSuperuserSubject.next(!!res.is_superuser);

        try {
          if (typeof window !== 'undefined') {
            const compsJson = JSON.stringify(companies);
            sessionStorage.setItem('user_available_companies', compsJson);
            localStorage.setItem('user_available_companies', compsJson);
            sessionStorage.setItem('user_is_superuser', String(!!res.is_superuser));
            localStorage.setItem('user_is_superuser', String(!!res.is_superuser));
          }
        } catch {}

        if (companies.length === 0) {
          this.selectCompany(null, false, syncRouter);
          this.isModalOpenSubject.next(false);
          // در صورتی که دیتابیس خام باشد و هیچ شرکتی وجود نداشته باشد، ویزارد راه‌اندازی اول باز می‌شود
          if (res.is_superuser) {
            this.openFirstBootWizard();
          }
          return;
        }

        // اگر شرکت وجود دارد، ویزارد اجرای اول بسته می‌شود
        this.closeFirstBootWizard();

        const storedCid = typeof window !== 'undefined' ? sessionStorage.getItem('active_company_id') : null;

        // اگر کاربر فقط به ۱ شرکت دسترسی دارد: مستقیم و خودکار همان شرکت فعال می‌شود
        if (companies.length === 1) {
          if (this.activeCompanyId !== companies[0].id || storedCid !== String(companies[0].id)) {
            this.selectCompany(companies[0], false, syncRouter);
          }
          this.isModalOpenSubject.next(false);
          return;
        }

        // بررسی اولویت کوئری‌پارامتر cid در آدرس بار (Deep Linking)
        const urlParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
        const urlCidStr = urlParams?.get('cid');
        const urlCid = urlCidStr ? parseInt(urlCidStr, 10) : null;

        if (urlCid && companies.some((c) => c.id === urlCid)) {
          const matched = companies.find((c) => c.id === urlCid);
          if (matched) {
            if (this.activeCompanyId !== matched.id || storedCid !== String(matched.id)) {
              this.selectCompany(matched, false, syncRouter);
            }
            this.isModalOpenSubject.next(false);
            return;
          }
        }

        // اگر کاربر چندشرکتی یا سوپریوزر است:
        const currentActive = this.activeCompany;
        const existsInList = currentActive && companies.some((c) => c.id === currentActive.id);

        if (existsInList && !forcePrompt) {
          // شرکت ذخیره‌شده معتبر است، فقط در صورت مغایرت شناسه انتساب انجام می‌شود
          const refreshed = companies.find((c) => c.id === currentActive!.id) || currentActive;
          if (this.activeCompanyId !== refreshed.id || storedCid !== String(refreshed.id)) {
            this.selectCompany(refreshed, false, syncRouter);
          }
          this.isModalOpenSubject.next(false);
        } else if (!currentActive && res.is_superuser && !forcePrompt) {
          // برای سوپریوزر در صورتی که در حالت «همه شرکت‌ها» باشد، مودال به اجبار باز نمی‌شود
          this.isModalOpenSubject.next(false);
        } else {
          // نیاز به انتخاب شرکت کاری توسط کاربر
          this.isModalOpenSubject.next(true);
        }
      }),
      catchError((err) => {
        this.isLoadingSubject.next(false);
        this.inFlightAvailableRequest$ = null;
        return of({ companies: [], is_superuser: false, count: 0 });
      })
    );

    return this.inFlightAvailableRequest$;
  }

  public selectCompany(company: Company | null, triggerReload: boolean = false, syncRouter: boolean = true): void {
    const current = this.activeCompanySubject.value;
    const isSameId = (current?.id ?? null) === (company?.id ?? null);

    // به‌روزرسانی مقدار تنها در صورت تغییر واقعی یا تنظیم اولیه
    if (!isSameId || !this.activeCompanySignal()) {
      this.activeCompanySubject.next(company);
      this.activeCompanySignal.set(company);
    } else if (company && current && (current.name !== company.name || current.code !== company.code)) {
      this.activeCompanySubject.next(company);
      this.activeCompanySignal.set(company);
    }
    this.isModalOpenSubject.next(false);

    if (typeof window !== 'undefined') {
      if (company) {
        localStorage.setItem('active_company_id', String(company.id));
        localStorage.setItem('active_company_data', JSON.stringify(company));
        sessionStorage.setItem('active_company_id', String(company.id));
        sessionStorage.setItem('active_company_data', JSON.stringify(company));
      } else {
        localStorage.removeItem('active_company_id');
        localStorage.removeItem('active_company_data');
        sessionStorage.removeItem('active_company_id');
        sessionStorage.removeItem('active_company_data');
      }

      // همگام‌سازی URL با کوئری‌پارامتر ?cid=... تنها در صورت مجاز بودن و نبود ناوبری در حال اجرا
      // (اگر حین canActivate مثل ورود، router.navigate([], ...) صدا زده شود ناوبری مقصد را باطل می‌کند)
      const isNavigating = typeof (this.router as any)?.currentNavigation === 'function'
        ? Boolean((this.router as any).currentNavigation())
        : Boolean((this.router as any)?.getCurrentNavigation?.());
      let targetUrl = window.location.href;
      if (triggerReload || (syncRouter && !isNavigating)) {
        try {
          const url = new URL(window.location.href);
          const currentCid = url.searchParams.get('cid');
          const targetCid = company ? String(company.id) : null;
          if (currentCid !== targetCid) {
            if (targetCid) {
              url.searchParams.set('cid', targetCid);
            } else {
              url.searchParams.delete('cid');
            }
            targetUrl = url.toString();
            window.history.replaceState({}, '', targetUrl);

            if (syncRouter && !isNavigating && this.router && !triggerReload) {
              this.router.navigate([], {
                queryParams: { cid: company ? company.id : null },
                queryParamsHandling: 'merge',
                replaceUrl: true
              }).catch(() => {});
            }
          }
        } catch {}
      }

      // انتشار رویداد سفارشی در پنجره مرورگر فقط در صورت تغییر شناسه شرکت
      if (!isSameId) {
        window.dispatchEvent(new CustomEvent('company_context_changed', { detail: company }));
      }

      // در صورت درخواست بازخوانی صفحه و تغییر شناسه شرکت، کش روت‌ها پاک شده و صفحه از نو بارگذاری می‌شود
      if (triggerReload && !isSameId) {
        // به جای صفحهٔ سفید تا بالا آمدن دوبارهٔ برنامه: لوگو و «در حال رفتن به شرکت …»
        showCompanySwitchSplash(company?.name);
        try {
          const strategy = this.router?.routeReuseStrategy as any;
          if (strategy && typeof strategy.clear === 'function') {
            strategy.clear();
          }
        } catch {}

        try {
          if (typeof window.location.reload === 'function') {
            window.location.reload();
          } else if (targetUrl) {
            window.location.href = targetUrl;
          }
        } catch {
          if (this.router) {
            this.router.navigate([], {
              queryParams: { cid: company ? company.id : null },
              queryParamsHandling: 'merge',
              replaceUrl: true
            }).catch(() => {});
          }
        }
      }
    }
  }

  public openSwitchModal(): void {
    this.isModalOpenSubject.next(true);
  }

  public closeSwitchModal(): void {
    // اگر شرکتی انتخاب شده، یا کاربر سوپریوزر است (حالت همه شرکت‌ها) یا تک‌شرکتی است، اجازه بستن داده می‌شود
    if (this.activeCompany || this.isSuperuser || this.availableCompanies.length <= 1) {
      this.isModalOpenSubject.next(false);
    }
  }

  public clearActiveCompany(): void {
    this.hasLoadedAvailable = false;
    this.inFlightAvailableRequest$ = null;
    this.selectCompany(null, false, false);
    this.availableCompaniesSubject.next([]);
    try {
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem('active_company_id');
        sessionStorage.removeItem('active_company_data');
        localStorage.removeItem('active_company_id');
        localStorage.removeItem('active_company_data');
        sessionStorage.removeItem('user_available_companies');
        localStorage.removeItem('user_available_companies');
        sessionStorage.removeItem('user_is_superuser');
        localStorage.removeItem('user_is_superuser');
        sessionStorage.removeItem('wh_manageable_companies');
        localStorage.removeItem('wh_manageable_companies');
      }
    } catch {}
    this.isSuperuserSubject.next(false);
    this.manageableCompanies.set([]);
  }
}

/** شناسهٔ شرکت از ?cid= یک آدرس درون برنامه (همان کلید پیوند مستقیم بالا آمدن برنامه) */
function cidOfUrl(url: string): number | null {
  const query = url.split('#')[0].split('?')[1];
  const cid = query ? Number(new URLSearchParams(query).get('cid')) : NaN;
  return Number.isInteger(cid) && cid > 0 ? cid : null;
}
