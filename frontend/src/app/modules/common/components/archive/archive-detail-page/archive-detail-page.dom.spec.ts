// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ActivatedRoute, ParamMap, Router, convertToParamMap } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { BehaviorSubject, Subject, of, throwError } from 'rxjs';

import { ArchiveDetailPageComponent } from './archive-detail-page';
import { CompanyArchiveApiService } from '../../../../../core/api/company-archive-api.service';
import { ArchiveDocument } from '../../../../../core/models/company-archive.model';
import { ARCHIVE_EXPIRY_LABELS, ARCHIVE_TEXTS } from '../../../../../core/models/company-archive.texts';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { ConnectionState, NetworkStatusService } from '../../../../../core/services/network-status.service';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function makeDoc(overrides: Partial<ArchiveDocument> = {}): ArchiveDocument {
  return {
    id: 42,
    company: 3,
    company_name: 'شرکت نمونه',
    project: 10,
    project_name: 'پروژه آلفا',
    section: 20,
    section_name: 'کارگاه شمال',
    level: 'section',
    document_type: 'progress_statement',
    custom_type: null,
    document_type_display: 'صورت وضعیت',
    doc_number: 'PS-1405-01',
    title: 'صورت وضعیت مهرماه',
    file: '/media/ps.pdf',
    file_url: 'https://files.example.com/ps.pdf',
    file_size: 45000,
    issue_date: '1405/07/01',
    expiry_date: '1405/10/01',
    expiry_status: 'expiring_soon',
    days_until_expiry: 12,
    is_confidential: true,
    version: 2,
    is_superseded: false,
    previous_version: 41,
    description: 'توضیح صورت وضعیت دوم',
    uploaded_by: 5,
    uploaded_by_name: 'علی رضایی',
    deleted_at: null,
    deleted_by_name: null,
    created_at: '2026-10-15T09:00:00Z',
    updated_at: '2026-10-15T09:00:00Z',
    ...overrides,
  };
}

describe('ArchiveDetailPageComponent (DOM)', () => {
  let fixture: ComponentFixture<ArchiveDetailPageComponent>;
  let component: ArchiveDetailPageComponent;
  let paramMap$: BehaviorSubject<ParamMap>;
  let queryParams$: BehaviorSubject<Record<string, any>>;
  let online$: BehaviorSubject<ConnectionState>;
  let archiveApiMock: {
    get: ReturnType<typeof vi.fn>;
    versions: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    restore: ReturnType<typeof vi.fn>;
    newVersion: ReturnType<typeof vi.fn>;
  };
  let activeCompanyMock: {
    isSuperuser: boolean;
    activeCompanyId: number | null;
    manageableCompanies: ReturnType<typeof vi.fn>;
  };
  let routerMock: {
    navigate: ReturnType<typeof vi.fn>;
    createUrlTree: ReturnType<typeof vi.fn>;
    serializeUrl: ReturnType<typeof vi.fn>;
    events: Subject<any>;
    url: string;
  };
  let toastMock: {
    success: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    warning: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };
  let confirmMock: { open: ReturnType<typeof vi.fn> };
  let networkMock: {
    readonly isOnline: boolean;
    state$: BehaviorSubject<ConnectionState>;
  };

  async function render(id = '42', query: Record<string, any> = {}): Promise<void> {
    fixture?.destroy();
    paramMap$.next(convertToParamMap({ id }));
    queryParams$.next(query);
    fixture = TestBed.createComponent(ArchiveDetailPageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    paramMap$ = new BehaviorSubject<ParamMap>(convertToParamMap({ id: '42' }));
    queryParams$ = new BehaviorSubject<Record<string, any>>({});
    online$ = new BehaviorSubject<ConnectionState>('online');

    const currentDoc = makeDoc();
    archiveApiMock = {
      get: vi.fn().mockReturnValue(of(currentDoc)),
      versions: vi.fn().mockReturnValue(
        of([
          makeDoc({ id: 40, version: 1, is_superseded: true, uploaded_by_name: 'رضا کریمی', created_at: '2026-09-01T08:00:00Z' }),
          currentDoc,
        ]),
      ),
      remove: vi.fn().mockReturnValue(of(void 0)),
      restore: vi.fn().mockReturnValue(of(makeDoc({ deleted_at: null, deleted_by_name: null }))),
      newVersion: vi.fn().mockReturnValue(of(makeDoc({ id: 43, version: 3, previous_version: 42 }))),
    };

    activeCompanyMock = {
      isSuperuser: false,
      activeCompanyId: 3,
      manageableCompanies: vi.fn().mockReturnValue([
        {
          id: 3,
          code: 'C3',
          name: 'شرکت نمونه',
          is_active: true,
          section_levels: { docs_archive: 'write' },
        },
      ]),
    };

    routerMock = {
      navigate: vi.fn().mockResolvedValue(true),
      createUrlTree: vi.fn((commands: any[]) => ({ toString: () => commands.join('/') })),
      serializeUrl: vi.fn((tree: any) => tree?.toString?.() ?? '/app/archive'),
      events: new Subject(),
      url: '/app/archive/42',
    };

    toastMock = {
      success: vi.fn(),
      info: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
    };

    confirmMock = {
      open: vi.fn().mockResolvedValue(true),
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
      imports: [ArchiveDetailPageComponent],
      providers: [
        { provide: CompanyArchiveApiService, useValue: archiveApiMock },
        { provide: ActiveCompanyService, useValue: activeCompanyMock },
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: paramMap$.asObservable(),
            queryParams: queryParams$.asObservable(),
          },
        },
        { provide: Router, useValue: routerMock },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: vi.fn() } },
        { provide: ToastService, useValue: toastMock },
        { provide: ConfirmDialogService, useValue: confirmMock },
        { provide: NetworkStatusService, useValue: networkMock },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    fixture?.destroy();
    vi.restoreAllMocks();
  });

  it('جزئیات مدرک و پیوند مشاهدهٔ فایل را نمایش می‌دهد', async () => {
    await render('42');

    expect(archiveApiMock.get).toHaveBeenCalledWith(42);
    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-heading"]')?.textContent).toContain('صورت وضعیت مهرماه');
    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-type"]')?.textContent).toContain('صورت وضعیت');
    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-number"]')?.textContent).toContain('PS-1405-01');
    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-level"]')?.textContent).toContain('پروژه آلفا / کارگاه شمال');
    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-expiry-chip"]')?.textContent).toContain(
      ARCHIVE_EXPIRY_LABELS.expiring_soon,
    );
    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-uploader"]')?.textContent).toContain('علی رضایی');
    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-description"]')?.textContent).toContain('توضیح صورت وضعیت دوم');

    const link = fixture.nativeElement.querySelector('[data-testid="archive-detail-view-file"]') as HTMLAnchorElement;
    expect(link).not.toBeNull();
    expect(link.getAttribute('href')).toBe('https://files.example.com/ps.pdf');
    expect(link.textContent).toContain('مشاهدهٔ فایل');
  });

  it('نسخه‌ها را از جدید به قدیم فهرست می‌کند، نسخهٔ فعلی را نشان می‌دهد و نسخه‌های قدیمی پیوند دارند', async () => {
    await render('42');

    expect(archiveApiMock.versions).toHaveBeenCalledWith(42);
    const items = Array.from(
      fixture.nativeElement.querySelectorAll('[data-testid="archive-detail-versions"] li'),
    ) as HTMLLIElement[];
    expect(items.length).toBe(2);
    expect(items[0].getAttribute('data-testid')).toBe('archive-version-item-42');
    expect(items[0].querySelector('[data-testid="archive-version-current"]')).not.toBeNull();
    expect(items[0].querySelector('[data-testid="archive-version-link-42"]')).toBeNull();

    expect(items[1].getAttribute('data-testid')).toBe('archive-version-item-40');
    expect(items[1].textContent).toContain('رضا کریمی');
    const oldLink = items[1].querySelector('[data-testid="archive-version-link-40"]') as HTMLAnchorElement;
    expect(oldLink).not.toBeNull();
  });

  it('حذف مدرک تأییدیه می‌پرسد و فقط در صورت تأیید remove را صدا می‌زند و به فهرست برمی‌گردد', async () => {
    confirmMock.open.mockResolvedValueOnce(false);
    await render('42');

    const delBtn = fixture.nativeElement.querySelector('[data-testid="archive-detail-delete-btn"]') as HTMLButtonElement;
    delBtn.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(confirmMock.open).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'حذف مدرک',
        message: ARCHIVE_TEXTS.confirmDelete('صورت وضعیت مهرماه'),
      }),
    );
    expect(archiveApiMock.remove).not.toHaveBeenCalled();

    confirmMock.open.mockResolvedValueOnce(true);
    delBtn.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(archiveApiMock.remove).toHaveBeenCalledWith(42);
    expect(toastMock.success).toHaveBeenCalled();
    expect(routerMock.navigate).toHaveBeenCalledWith(['/app/archive'], {
      queryParams: { company: 3 },
    });
  });

  it('دکمهٔ برگرداندن فقط برای مدرک حذف‌شده دیده می‌شود و با کلیک restore را صدا می‌زند', async () => {
    await render('42');
    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-restore-btn"]')).toBeNull();

    archiveApiMock.get.mockReturnValue(
      of(
        makeDoc({
          deleted_at: '2026-11-29T12:00:00Z',
          deleted_by_name: 'مدیر سیستم',
        }),
      ),
    );
    await render('42');

    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-delete-btn"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-deleted-by"]')?.textContent).toContain('مدیر سیستم');

    const restoreBtn = fixture.nativeElement.querySelector('[data-testid="archive-detail-restore-btn"]') as HTMLButtonElement;
    expect(restoreBtn).not.toBeNull();
    restoreBtn.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(archiveApiMock.restore).toHaveBeenCalledWith(42);
    expect(archiveApiMock.get).toHaveBeenCalledTimes(3);
  });

  it('ثبت نسخهٔ تازه newVersion را صدا می‌زند و به صفحهٔ جزئیات نسخهٔ تازه می‌رود', async () => {
    await render('42');

    const openBtn = fixture.nativeElement.querySelector('[data-testid="archive-detail-new-version-btn"]') as HTMLButtonElement;
    openBtn.click();
    fixture.detectChanges();

    const nvBox = fixture.nativeElement.querySelector('[data-testid="archive-new-version-box"]') as HTMLElement;
    expect(nvBox).not.toBeNull();

    const fileInput = nvBox.querySelector('input[type="file"]') as HTMLInputElement;
    const nvFile = new File(['v3'], 'ps-v3.pdf', { type: 'application/pdf' });
    Object.defineProperty(fileInput, 'files', { value: [nvFile], configurable: true });
    fileInput.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const issueInput = nvBox.querySelector('[data-testid="archive-new-version-issue-date"] input') as HTMLInputElement;
    issueInput.value = '1405/08/01';
    issueInput.dispatchEvent(new Event('input'));

    const descInput = nvBox.querySelector('[data-testid="archive-new-version-description"]') as HTMLTextAreaElement;
    descInput.value = 'اصلاحیه نسخه سوم';
    descInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const submitBtn = nvBox.querySelector('[data-testid="archive-new-version-submit"]') as HTMLButtonElement;
    submitBtn.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(archiveApiMock.newVersion).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        file: nvFile,
        issue_date: '1405/08/01',
        expiry_date: null,
        description: 'اصلاحیه نسخه سوم',
      }),
    );
    expect(routerMock.navigate).toHaveBeenCalledWith(['/app/archive', 43], {
      queryParams: { company: 3 },
    });
  });

  it('بدون دسترسی نوشتن دکمه‌های ویرایش و حذف و برگرداندن پنهان می‌شوند', async () => {
    activeCompanyMock.manageableCompanies.mockReturnValue([
      {
        id: 3,
        code: 'C3',
        name: 'شرکت نمونه',
        is_active: true,
        section_levels: { docs_archive: 'read' },
      },
    ]);

    await render('42');

    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-new-version-btn"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-delete-btn"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-restore-btn"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="archive-new-version-box"]')).toBeNull();
  });

  it('در خطای دریافت مدرک، حالت خطا با دکمهٔ تلاش دوباره نمایش داده می‌شود', async () => {
    archiveApiMock.get.mockReturnValueOnce(
      throwError(() => new HttpErrorResponse({ status: 500, error: { detail: 'خطای سرور' } })),
    );

    await render('42');

    const errorEl = fixture.nativeElement.querySelector('[data-testid="archive-detail-error"]') as HTMLElement;
    expect(errorEl).not.toBeNull();
    expect(errorEl.textContent).toContain('خطای سرور');

    archiveApiMock.get.mockReturnValueOnce(of(makeDoc()));
    const retryBtn = fixture.nativeElement.querySelector('[data-testid="archive-detail-retry"]') as HTMLButtonElement;
    retryBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(archiveApiMock.get).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-card"]')).not.toBeNull();
  });

  it('در خطای ۴۰۴ حالت پیدا نشد نمایش داده می‌شود', async () => {
    archiveApiMock.get.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })));

    await render('999');

    expect(fixture.nativeElement.querySelector('[data-testid="archive-detail-not-found"]')).not.toBeNull();
  });
});
