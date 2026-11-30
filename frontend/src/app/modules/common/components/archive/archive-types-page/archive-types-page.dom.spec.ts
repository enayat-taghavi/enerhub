// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { BehaviorSubject, of, throwError } from 'rxjs';

import { ArchiveTypesPageComponent } from './archive-types-page';
import { CompanyArchiveApiService } from '../../../../../core/api/company-archive-api.service';
import { ArchiveDocumentType } from '../../../../../core/models/company-archive.model';
import { ARCHIVE_TEXTS } from '../../../../../core/models/company-archive.texts';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { ConnectionState, NetworkStatusService } from '../../../../../core/services/network-status.service';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const INITIAL_TYPES: ArchiveDocumentType[] = [
  {
    id: 12,
    code: 'custom',
    title: 'بیمه‌نامه کارگاه',
    levels: ['project', 'section'],
    has_expiry: true,
    is_builtin: false,
    is_active: true,
  },
  {
    id: null,
    code: 'statute',
    title: 'اساسنامه شرکت',
    levels: ['company'],
    has_expiry: false,
    is_builtin: true,
    is_active: true,
  },
  {
    id: null,
    code: 'vat_certificate',
    title: 'گواهی ارزش افزوده',
    levels: ['company'],
    has_expiry: true,
    is_builtin: true,
    is_active: true,
  },
];

describe('ArchiveTypesPageComponent (DOM)', () => {
  let fixture: ComponentFixture<ArchiveTypesPageComponent>;
  let component: ArchiveTypesPageComponent;
  let queryParams$: BehaviorSubject<Record<string, any>>;
  let online$: BehaviorSubject<ConnectionState>;
  let archiveApiMock: {
    listTypes: ReturnType<typeof vi.fn>;
    createType: ReturnType<typeof vi.fn>;
    updateType: ReturnType<typeof vi.fn>;
  };
  let activeCompanyMock: {
    isSuperuser: boolean;
    activeCompanyId: number | null;
    activeCompany: any;
    availableCompanies: any[];
    manageableCompanies: ReturnType<typeof vi.fn>;
  };
  let routerMock: { navigate: ReturnType<typeof vi.fn>; url: string };
  let toastMock: {
    success: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    warning: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };
  let networkMock: {
    readonly isOnline: boolean;
    state$: BehaviorSubject<ConnectionState>;
  };

  async function render(query: Record<string, any> = { company: '2' }): Promise<void> {
    fixture?.destroy();
    queryParams$.next(query);
    fixture = TestBed.createComponent(ArchiveTypesPageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    queryParams$ = new BehaviorSubject<Record<string, any>>({ company: '2' });
    online$ = new BehaviorSubject<ConnectionState>('online');

    archiveApiMock = {
      listTypes: vi.fn().mockReturnValue(of(INITIAL_TYPES)),
      createType: vi.fn().mockImplementation((input) =>
        of({
          id: 88,
          code: 'custom',
          title: input.title,
          levels:
            input.level_scope === 'company'
              ? ['company']
              : input.level_scope === 'project'
                ? ['project', 'section']
                : ['company', 'project', 'section'],
          has_expiry: input.has_expiry,
          is_builtin: false,
          is_active: true,
        } satisfies ArchiveDocumentType),
      ),
      updateType: vi.fn().mockImplementation((id, patch) => {
        const base = INITIAL_TYPES.find((t) => t.id === id)!;
        return of({ ...base, ...patch });
      }),
    };

    const companyTwo = {
      id: 2,
      code: 'C2',
      name: 'شرکت دوم',
      is_active: true,
      section_levels: { docs_archive: 'write' },
    };

    activeCompanyMock = {
      isSuperuser: false,
      activeCompanyId: 2,
      activeCompany: companyTwo,
      availableCompanies: [companyTwo],
      manageableCompanies: vi.fn().mockReturnValue([companyTwo]),
    };

    routerMock = {
      navigate: vi.fn().mockResolvedValue(true),
      url: '/app/archive/types',
    };

    toastMock = {
      success: vi.fn(),
      info: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
    };

    networkMock = {
      get isOnline() {
        return online$.value === 'online';
      },
      state$: online$,
    };

    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue(networkMock as any);

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [ArchiveTypesPageComponent],
      providers: [
        { provide: CompanyArchiveApiService, useValue: archiveApiMock },
        { provide: ActiveCompanyService, useValue: activeCompanyMock },
        { provide: ActivatedRoute, useValue: { queryParams: queryParams$.asObservable() } },
        { provide: Router, useValue: routerMock },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: vi.fn() } },
        { provide: ToastService, useValue: toastMock },
        { provide: ConfirmDialogService, useValue: { open: vi.fn().mockResolvedValue(true) } },
        { provide: NetworkStatusService, useValue: networkMock },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    fixture?.destroy();
    vi.restoreAllMocks();
  });

  it('نوع‌های ثابت ابتدا با نشان «ثابت» و بدون دکمه‌های تغییر فهرست می‌شوند', async () => {
    await render({ company: '2' });

    expect(archiveApiMock.listTypes).toHaveBeenCalledWith(2);
    const rows = Array.from(
      fixture.nativeElement.querySelectorAll('[data-testid="archive-types-list"] tbody tr'),
    ) as HTMLTableRowElement[];
    expect(rows.length).toBe(3);

    expect(rows[0].querySelector('[data-testid="archive-type-title-statute"]')).not.toBeNull();
    expect(rows[0].querySelector('[data-testid="archive-type-builtin-statute"]')?.textContent).toContain('ثابت');
    expect(rows[0].querySelector('button')).toBeNull();

    expect(rows[1].querySelector('[data-testid="archive-type-title-vat_certificate"]')).not.toBeNull();
    expect(rows[1].querySelector('button')).toBeNull();

    expect(rows[2].querySelector('[data-testid="archive-type-title-custom:12"]')).not.toBeNull();
    expect(rows[2].querySelector('[data-testid="archive-type-rename-btn-12"]')).not.toBeNull();
    expect(rows[2].querySelector('[data-testid="archive-type-toggle-btn-12"]')).not.toBeNull();
  });

  it('ساخت نوع تازه createType را با دامنه و تاریخ انقضا صدا می‌زند', async () => {
    await render({ company: '2' });

    const titleInput = fixture.nativeElement.querySelector('[data-testid="archive-types-new-title"]') as HTMLInputElement;
    titleInput.value = 'تضمین حسن انجام کار';
    titleInput.dispatchEvent(new Event('input'));

    const projectScopeBtn = fixture.nativeElement.querySelector('[data-testid="archive-types-new-scope-project"]') as HTMLButtonElement;
    projectScopeBtn.click();

    const expiryCheck = fixture.nativeElement.querySelector('[data-testid="archive-types-new-has-expiry"]') as HTMLInputElement;
    expiryCheck.checked = true;
    expiryCheck.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const createBtn = fixture.nativeElement.querySelector('[data-testid="archive-types-new-create"]') as HTMLButtonElement;
    createBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(archiveApiMock.createType).toHaveBeenCalledWith({
      company: 2,
      title: 'تضمین حسن انجام کار',
      level_scope: 'project',
      has_expiry: true,
    });
    expect(fixture.nativeElement.querySelector('[data-testid="archive-type-title-custom:88"]')).not.toBeNull();
  });

  it('خطای ۴۰۹ هنگام ساخت نوع پیام تکراری را نشان می‌دهد', async () => {
    const existing = INITIAL_TYPES[0];
    archiveApiMock.createType.mockReturnValueOnce(
      throwError(
        () =>
          new HttpErrorResponse({
            status: 409,
            error: { error: 'duplicate', existing },
          }),
      ),
    );

    await render({ company: '2' });

    const titleInput = fixture.nativeElement.querySelector('[data-testid="archive-types-new-title"]') as HTMLInputElement;
    titleInput.value = 'بیمه‌نامه کارگاه';
    titleInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const createBtn = fixture.nativeElement.querySelector('[data-testid="archive-types-new-create"]') as HTMLButtonElement;
    createBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    const dupEl = fixture.nativeElement.querySelector('[data-testid="archive-types-new-duplicate"]') as HTMLElement;
    expect(dupEl).not.toBeNull();
    expect(dupEl.textContent).toContain(ARCHIVE_TEXTS.duplicateType(existing.title));
  });

  it('تغییر نام نوع شرکت updateType را با title صدا می‌زند', async () => {
    await render({ company: '2' });

    const renameBtn = fixture.nativeElement.querySelector('[data-testid="archive-type-rename-btn-12"]') as HTMLButtonElement;
    renameBtn.click();
    fixture.detectChanges();

    const renameInput = fixture.nativeElement.querySelector('[data-testid="archive-type-rename-input-12"]') as HTMLInputElement;
    renameInput.value = 'بیمه‌نامه مسئولیت کارگاه';
    renameInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const saveBtn = fixture.nativeElement.querySelector('[data-testid="archive-type-rename-save-12"]') as HTMLButtonElement;
    saveBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(archiveApiMock.updateType).toHaveBeenCalledWith(12, { title: 'بیمه‌نامه مسئولیت کارگاه' });
    expect(fixture.nativeElement.querySelector('[data-testid="archive-type-title-custom:12"]')?.textContent).toContain(
      'بیمه‌نامه مسئولیت کارگاه',
    );
  });

  it('تغییر وضعیت فعال بودن نوع updateType را با is_active صدا می‌زند', async () => {
    await render({ company: '2' });

    const toggleBtn = fixture.nativeElement.querySelector('[data-testid="archive-type-toggle-btn-12"]') as HTMLButtonElement;
    toggleBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(archiveApiMock.updateType).toHaveBeenCalledWith(12, { is_active: false });
    expect(fixture.nativeElement.querySelector('[data-testid="archive-type-active-badge-12"]')?.textContent).toContain('غیرفعال');
  });

  it('بدون دسترسی نوشتن فرم ساخت و دکمه‌های تغییر نمایش داده نمی‌شوند', async () => {
    activeCompanyMock.manageableCompanies.mockReturnValue([
      {
        id: 2,
        code: 'C2',
        name: 'شرکت دوم',
        is_active: true,
        section_levels: { docs_archive: 'read' },
      },
    ]);

    await render({ company: '2' });

    expect(fixture.nativeElement.querySelector('[data-testid="archive-types-create-form"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="archive-type-rename-btn-12"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="archive-type-toggle-btn-12"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="archive-type-title-custom:12"]')).not.toBeNull();
  });

  it('هنگام تایپ عنوان در فرم ساخت چیپ‌های نوع مشابه ظاهر می‌شوند', async () => {
    await render({ company: '2' });

    const titleInput = fixture.nativeElement.querySelector('[data-testid="archive-types-new-title"]') as HTMLInputElement;
    titleInput.value = 'ارزش افزوده';
    titleInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const chips = fixture.nativeElement.querySelector('[data-testid="archive-types-new-similar"]') as HTMLElement;
    expect(chips).not.toBeNull();
    expect(chips.textContent).toContain('گواهی ارزش افزوده');
  });

  it('در خطای بارگذاری نوع‌ها دکمهٔ تلاش دوباره نمایش داده می‌شود', async () => {
    archiveApiMock.listTypes.mockReturnValueOnce(
      throwError(() => new HttpErrorResponse({ status: 500, error: { detail: 'خطای ارتباط' } })),
    );

    await render({ company: '2' });

    const errBox = fixture.nativeElement.querySelector('[data-testid="archive-types-list"] [role="alert"]') as HTMLElement;
    expect(errBox).not.toBeNull();
    expect(errBox.textContent).toContain('خطای ارتباط');

    archiveApiMock.listTypes.mockReturnValueOnce(of(INITIAL_TYPES));
    const retryBtn = errBox.querySelector('button[data-action-key="refresh"]') as HTMLButtonElement;
    retryBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(archiveApiMock.listTypes).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.querySelector('[data-testid="archive-type-title-custom:12"]')).not.toBeNull();
  });
});
