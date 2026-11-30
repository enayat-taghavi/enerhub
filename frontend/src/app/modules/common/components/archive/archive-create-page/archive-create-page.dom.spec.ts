// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { BehaviorSubject, of, throwError } from 'rxjs';

import { ArchiveCreatePageComponent } from './archive-create-page';
import { CompanyArchiveApiService } from '../../../../../core/api/company-archive-api.service';
import { ArchiveDocument, ArchiveDocumentType } from '../../../../../core/models/company-archive.model';
import { ARCHIVE_TEXTS } from '../../../../../core/models/company-archive.texts';
import { OrgStructureApiService } from '../../../../../core/api/org-structure-api.service';
import { AuthService } from '../../../../../core/auth/auth.service';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { ConnectionState, NetworkStatusService } from '../../../../../core/services/network-status.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { clearAllFormDrafts } from '../../../../../core/utils/form-draft';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const SAMPLE_TYPES: ArchiveDocumentType[] = [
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
  {
    id: null,
    code: 'progress_statement',
    title: 'صورت وضعیت',
    levels: ['project', 'section'],
    has_expiry: false,
    is_builtin: true,
    is_active: true,
  },
  {
    id: null,
    code: 'other',
    title: 'سایر مدارک',
    levels: ['company', 'project', 'section'],
    has_expiry: false,
    is_builtin: true,
    is_active: true,
  },
  {
    id: 51,
    code: 'custom',
    title: 'بیمه‌نامه کارگاه',
    levels: ['project', 'section'],
    has_expiry: true,
    is_builtin: false,
    is_active: true,
  },
];

function makeDoc(overrides: Partial<ArchiveDocument> = {}): ArchiveDocument {
  return {
    id: 901,
    company: 1,
    company_name: 'شرکت الف',
    project: null,
    project_name: null,
    section: null,
    section_name: null,
    level: 'company',
    document_type: 'statute',
    custom_type: null,
    document_type_display: 'اساسنامه شرکت',
    doc_number: '',
    title: 'مدرک نمونه',
    file: '/media/doc.pdf',
    file_url: 'https://example.com/doc.pdf',
    file_size: 1200,
    issue_date: null,
    expiry_date: null,
    expiry_status: 'permanent',
    days_until_expiry: null,
    is_confidential: false,
    version: 1,
    is_superseded: false,
    previous_version: null,
    description: null,
    uploaded_by: 7,
    uploaded_by_name: 'کاربر تست',
    deleted_at: null,
    deleted_by_name: null,
    created_at: '2026-11-30T10:00:00Z',
    updated_at: '2026-11-30T10:00:00Z',
    ...overrides,
  };
}

describe('ArchiveCreatePageComponent (DOM)', () => {
  let fixture: ComponentFixture<ArchiveCreatePageComponent>;
  let component: ArchiveCreatePageComponent;
  let queryParams$: BehaviorSubject<Record<string, any>>;
  let online$: BehaviorSubject<ConnectionState>;
  let archiveApiMock: {
    listTypes: ReturnType<typeof vi.fn>;
    createType: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  let orgApiMock: {
    getProjects: ReturnType<typeof vi.fn>;
    getSections: ReturnType<typeof vi.fn>;
    getMySections: ReturnType<typeof vi.fn>;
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

  function setMatchMediaCoarse(coarse: boolean): void {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: coarse && query.includes('coarse'),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }

  async function render(query: Record<string, any> = { company: '1' }): Promise<void> {
    fixture?.destroy();
    queryParams$.next(query);
    fixture = TestBed.createComponent(ArchiveCreatePageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
  }

  async function pickFiles(files: File[], selector = '[data-testid="archive-file-upload"] input[type="file"]'): Promise<void> {
    const input = fixture.nativeElement.querySelector(selector) as HTMLInputElement;
    expect(input).not.toBeNull();
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function setDateInput(testId: string, value: string): void {
    const host = fixture.nativeElement.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
    expect(host).not.toBeNull();
    const input = host.querySelector('input') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
  }

  beforeEach(async () => {
    clearAllFormDrafts();
    setMatchMediaCoarse(false);

    queryParams$ = new BehaviorSubject<Record<string, any>>({ company: '1' });
    online$ = new BehaviorSubject<ConnectionState>('online');

    archiveApiMock = {
      listTypes: vi.fn().mockReturnValue(of(SAMPLE_TYPES)),
      createType: vi.fn().mockReturnValue(
        of({
          id: 99,
          code: 'custom',
          title: 'نوع جدید',
          levels: ['company', 'project', 'section'],
          has_expiry: true,
          is_builtin: false,
          is_active: true,
        } satisfies ArchiveDocumentType),
      ),
      create: vi.fn().mockImplementation((input) => of(makeDoc({ title: input.title }))),
    };

    orgApiMock = {
      getProjects: vi.fn().mockReturnValue(
        of([
          { id: 10, company: 1, code: 'P1', name: 'پروژه یک', is_active: true },
          { id: 11, company: 1, code: 'P2', name: 'پروژه دو', is_active: true },
        ]),
      ),
      getSections: vi.fn().mockReturnValue(
        of([
          { id: 100, project: 10, code: 'S1', name: 'بخش الف', is_active: true },
          { id: 101, project: 10, code: 'S2', name: 'بخش ب', is_active: true },
        ]),
      ),
      getMySections: vi.fn().mockReturnValue(of([])),
    };
    // پروژه و بخش از نشانی بایگانی می‌آیند (خوانندهٔ بی عضویت هم)؛ همان mockها
    Object.assign(archiveApiMock, { getProjects: orgApiMock.getProjects, getSections: orgApiMock.getSections });

    const companyOne = {
      id: 1,
      code: 'C1',
      name: 'شرکت پیشرو',
      is_active: true,
      section_levels: { docs_archive: 'write', docs_confidential: 'write' },
    };

    activeCompanyMock = {
      isSuperuser: false,
      activeCompanyId: 1,
      activeCompany: companyOne,
      availableCompanies: [companyOne],
      manageableCompanies: vi.fn().mockReturnValue([companyOne]),
    };

    routerMock = {
      navigate: vi.fn().mockResolvedValue(true),
      url: '/app/archive/new',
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
      imports: [ArchiveCreatePageComponent],
      providers: [
        { provide: CompanyArchiveApiService, useValue: archiveApiMock },
        { provide: OrgStructureApiService, useValue: orgApiMock },
        { provide: ActiveCompanyService, useValue: activeCompanyMock },
        { provide: ActivatedRoute, useValue: { queryParams: queryParams$.asObservable() } },
        { provide: Router, useValue: routerMock },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: vi.fn() } },
        { provide: ToastService, useValue: toastMock },
        { provide: ConfirmDialogService, useValue: { open: vi.fn().mockResolvedValue(true) } },
        { provide: NetworkStatusService, useValue: networkMock },
        { provide: AuthService, useValue: { user: () => ({ id: 7 }) } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    fixture?.destroy();
    clearAllFormDrafts();
    vi.restoreAllMocks();
  });

  it('بدون دسترسی نوشتن فرم را نشان نمی‌دهد و پیام نبود دسترسی نمایش داده می‌شود', async () => {
    activeCompanyMock.manageableCompanies.mockReturnValue([
      {
        id: 1,
        code: 'C1',
        name: 'شرکت پیشرو',
        is_active: true,
        section_levels: { docs_archive: 'read' },
      },
    ]);

    await render({ company: '1' });

    const noAccess = fixture.nativeElement.querySelector('[data-testid="archive-create-no-access"]') as HTMLElement;
    expect(noAccess).not.toBeNull();
    expect(noAccess.textContent).toContain('دسترسی نوشتن بایگانی این شرکت را ندارید.');
    expect(fixture.nativeElement.querySelector('[data-testid="archive-type-select"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="archive-create-submit"]')).toBeNull();
  });

  it('سطح و پروژه و بخش را از پارامترهای نشانی پیش‌پر می‌کند', async () => {
    await render({ company: '1', level: 'project', project: '10' });

    expect(component.level).toBe('project');
    expect(component.projectId).toBe(10);
    expect(orgApiMock.getProjects).toHaveBeenCalledWith({ is_active: true }, 1);
    expect(orgApiMock.getSections).toHaveBeenCalledWith({ project_id: 10, is_active: true }, 1);

    const projectSelect = fixture.nativeElement.querySelector('[data-testid="archive-project-select"]') as HTMLSelectElement;
    expect(projectSelect).not.toBeNull();
    expect(projectSelect.value).toBe('10');
    expect(orgApiMock.getMySections).not.toHaveBeenCalled();
  });

  it('تنها بخش انتساب کاربر، سطح بخش و پروژه و بخش را پیش‌پر می‌کند', async () => {
    orgApiMock.getMySections.mockReturnValue(of([{ id: 101, project: 10, code: 'S2', name: 'بخش ب', is_active: true }]));
    await render({ company: '1' });

    expect(orgApiMock.getMySections).toHaveBeenCalledWith(1);
    expect(component.level).toBe('section');
    expect(component.projectId).toBe(10);
    expect(component.sectionId).toBe(101);
  });

  it('چند بخش در یک پروژه فقط پروژه را پیش‌پر می‌کند و چند پروژه هیچ', async () => {
    orgApiMock.getMySections.mockReturnValue(
      of([
        { id: 100, project: 10, code: 'S1', name: 'بخش الف', is_active: true },
        { id: 101, project: 10, code: 'S2', name: 'بخش ب', is_active: true },
      ]),
    );
    await render({ company: '1' });
    expect(component.level).toBe('project');
    expect(component.projectId).toBe(10);
    expect(component.sectionId).toBeNull();

    orgApiMock.getMySections.mockReturnValue(
      of([
        { id: 100, project: 10, code: 'S1', name: 'بخش الف', is_active: true },
        { id: 200, project: 11, code: 'S9', name: 'بخش دیگر', is_active: true },
      ]),
    );
    fixture.destroy();
    clearAllFormDrafts();
    await render({ company: '1' });
    expect(component.level).toBe('company');
    expect(component.projectId).toBeNull();
  });

  it('فهرست نوع‌های مدرک با تغییر سطح مطابق typesForLevel عوض می‌شود', async () => {
    await render({ company: '1' });

    const getOptions = (): string[] => {
      const select = fixture.nativeElement.querySelector('[data-testid="archive-type-select"]') as HTMLSelectElement;
      return Array.from(select.options).map((o) => o.value);
    };

    expect(getOptions()).toContain('statute');
    expect(getOptions()).not.toContain('progress_statement');
    expect(getOptions()).toContain('other');
    expect(getOptions()).toContain(component.newTypeOptionValue);

    const projectBtn = fixture.nativeElement.querySelector('[data-testid="archive-level-project"]') as HTMLButtonElement;
    projectBtn.click();
    fixture.detectChanges();

    expect(getOptions()).not.toContain('statute');
    expect(getOptions()).toContain('progress_statement');
    expect(getOptions()).toContain('custom:51');
    expect(getOptions()).toContain('other');
  });

  it('دو فایل انتخاب‌شده دو فراخوانی پیاپی create با عنوان هر فایل و فیلدهای مشترک می‌فرستند', async () => {
    await render({ company: '1' });

    const typeSelect = fixture.nativeElement.querySelector('[data-testid="archive-type-select"]') as HTMLSelectElement;
    typeSelect.value = 'vat_certificate';
    typeSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const docNumInput = fixture.nativeElement.querySelector('[data-testid="archive-doc-number"]') as HTMLInputElement;
    docNumInput.value = 'DOC-102';
    docNumInput.dispatchEvent(new Event('input'));

    const descInput = fixture.nativeElement.querySelector('[data-testid="archive-description"]') as HTMLTextAreaElement;
    descInput.value = 'توضیح مشترک';
    descInput.dispatchEvent(new Event('input'));

    const confCheckbox = fixture.nativeElement.querySelector('[data-testid="archive-confidential"]') as HTMLInputElement;
    confCheckbox.checked = true;
    confCheckbox.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    setDateInput('archive-issue-date', '1405/01/10');
    setDateInput('archive-expiry-date', '1405/12/20');

    const file1 = new File(['aaa'], 'scan-one.pdf', { type: 'application/pdf' });
    const file2 = new File(['bbb'], 'photo.two.png', { type: 'image/png' });
    await pickFiles([file1, file2]);

    const title0 = fixture.nativeElement.querySelector('[data-testid="archive-file-title-0"]') as HTMLInputElement;
    const title1 = fixture.nativeElement.querySelector('[data-testid="archive-file-title-1"]') as HTMLInputElement;
    expect(title0.value).toBe('scan-one');
    expect(title1.value).toBe('photo.two');

    title1.value = 'عنوان ویرایش‌شده';
    title1.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const submitBtn = fixture.nativeElement.querySelector('[data-testid="archive-create-submit"]') as HTMLButtonElement;
    submitBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(archiveApiMock.create).toHaveBeenCalledTimes(2);
    expect(archiveApiMock.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        company: 1,
        document_type: 'vat_certificate',
        custom_type: null,
        title: 'scan-one',
        file: file1,
        doc_number: 'DOC-102',
        issue_date: '1405/01/10',
        expiry_date: '1405/12/20',
        is_confidential: true,
        description: 'توضیح مشترک',
      }),
    );
    expect(archiveApiMock.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        company: 1,
        document_type: 'vat_certificate',
        custom_type: null,
        title: 'عنوان ویرایش‌شده',
        file: file2,
        doc_number: 'DOC-102',
        issue_date: '1405/01/10',
        expiry_date: '1405/12/20',
        is_confidential: true,
        description: 'توضیح مشترک',
      }),
    );
  });

  it('در سطح بخش بدون انتخاب بخش جلوی ثبت گرفته می‌شود', async () => {
    await render({ company: '1', level: 'section', project: '10' });

    const typeSelect = fixture.nativeElement.querySelector('[data-testid="archive-type-select"]') as HTMLSelectElement;
    typeSelect.value = 'progress_statement';
    typeSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    await pickFiles([new File(['x'], 'doc.pdf', { type: 'application/pdf' })]);

    const submitBtn = fixture.nativeElement.querySelector('[data-testid="archive-create-submit"]') as HTMLButtonElement;
    submitBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(archiveApiMock.create).not.toHaveBeenCalled();
    const errEl = fixture.nativeElement.querySelector('[data-testid="archive-create-error"]') as HTMLElement;
    expect(errEl).not.toBeNull();
    expect(errEl.textContent).toContain('بخش');
  });

  it('تاریخ صدور پس از تاریخ انقضا جلوی ثبت را می‌گیرد', async () => {
    await render({ company: '1' });

    const typeSelect = fixture.nativeElement.querySelector('[data-testid="archive-type-select"]') as HTMLSelectElement;
    typeSelect.value = 'vat_certificate';
    typeSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    setDateInput('archive-issue-date', '1405/10/15');
    setDateInput('archive-expiry-date', '1405/10/01');

    await pickFiles([new File(['x'], 'doc.pdf', { type: 'application/pdf' })]);

    const submitBtn = fixture.nativeElement.querySelector('[data-testid="archive-create-submit"]') as HTMLButtonElement;
    submitBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(archiveApiMock.create).not.toHaveBeenCalled();
    const errEl = fixture.nativeElement.querySelector('[data-testid="archive-create-error"]') as HTMLElement;
    expect(errEl).not.toBeNull();
    expect(errEl.textContent).toContain('تاریخ صدور');
  });

  it('خطای ۴۰۹ در ساخت نوع تازه، نوع موجود را انتخاب و پیام تکراری را نمایش می‌دهد', async () => {
    const existingType: ArchiveDocumentType = {
      id: 51,
      code: 'custom',
      title: 'بیمه‌نامه کارگاه',
      levels: ['project', 'section'],
      has_expiry: true,
      is_builtin: false,
      is_active: true,
    };
    archiveApiMock.createType.mockReturnValue(
      throwError(
        () =>
          new HttpErrorResponse({
            status: 409,
            error: { error: 'duplicate', existing: existingType },
          }),
      ),
    );

    await render({ company: '1' });

    const typeSelect = fixture.nativeElement.querySelector('[data-testid="archive-type-select"]') as HTMLSelectElement;
    typeSelect.value = component.newTypeOptionValue;
    typeSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const titleInput = fixture.nativeElement.querySelector('[data-testid="archive-new-type-title"]') as HTMLInputElement;
    titleInput.value = 'بیمه‌نامه کارگاه';
    titleInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const createBtn = fixture.nativeElement.querySelector('[data-testid="archive-new-type-create"]') as HTMLButtonElement;
    createBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(component.selectedTypeKey).toBe('custom:51');
    const dupEl = fixture.nativeElement.querySelector('[data-testid="archive-type-duplicate"]') as HTMLElement;
    expect(dupEl).not.toBeNull();
    expect(dupEl.textContent).toContain(ARCHIVE_TEXTS.duplicateType(existingType.title));
  });

  it('هنگام تایپ نام نوع تازه چیپ‌های نوع مشابه نمایش داده می‌شوند و کلیک آن‌ها نوع را انتخاب می‌کند', async () => {
    await render({ company: '1' });

    const typeSelect = fixture.nativeElement.querySelector('[data-testid="archive-type-select"]') as HTMLSelectElement;
    typeSelect.value = component.newTypeOptionValue;
    typeSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const titleInput = fixture.nativeElement.querySelector('[data-testid="archive-new-type-title"]') as HTMLInputElement;
    titleInput.value = 'ارزش افزوده';
    titleInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const similarWrap = fixture.nativeElement.querySelector('[data-testid="archive-new-type-similar"]') as HTMLElement;
    expect(similarWrap).not.toBeNull();
    const chip = fixture.nativeElement.querySelector('[data-testid="archive-new-type-chip-vat_certificate"]') as HTMLButtonElement;
    expect(chip).not.toBeNull();
    expect(chip.textContent).toContain('گواهی ارزش افزوده');

    chip.click();
    fixture.detectChanges();

    expect(component.selectedTypeKey).toBe('vat_certificate');
    expect(fixture.nativeElement.querySelector('[data-testid="archive-new-type-box"]')).toBeNull();
  });

  it('ثبت موفق به فهرست بایگانی همراه با شناسهٔ شرکت هدایت می‌شود', async () => {
    await render({ company: '1' });

    const typeSelect = fixture.nativeElement.querySelector('[data-testid="archive-type-select"]') as HTMLSelectElement;
    typeSelect.value = 'statute';
    typeSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    await pickFiles([new File(['pdf'], 'statute.pdf', { type: 'application/pdf' })]);

    const submitBtn = fixture.nativeElement.querySelector('[data-testid="archive-create-submit"]') as HTMLButtonElement;
    submitBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(toastMock.success).toHaveBeenCalled();
    expect(routerMock.navigate).toHaveBeenCalledWith(['/app/archive'], {
      queryParams: { company: 1 },
    });
  });

  it('در حالت آفلاین پس از ارسال، پیام صف آفلاین نمایش داده می‌شود و به فهرست برمی‌گردد', async () => {
    online$.next('offline');
    archiveApiMock.create.mockReturnValue(of(makeDoc({ id: -1, title: 'offline-doc', _offlinePending: true })));

    await render({ company: '1' });

    const typeSelect = fixture.nativeElement.querySelector('[data-testid="archive-type-select"]') as HTMLSelectElement;
    typeSelect.value = 'statute';
    typeSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    await pickFiles([new File(['pdf'], 'offline-doc.pdf', { type: 'application/pdf' })]);

    const submitBtn = fixture.nativeElement.querySelector('[data-testid="archive-create-submit"]') as HTMLButtonElement;
    submitBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(archiveApiMock.create).toHaveBeenCalledTimes(1);
    expect(toastMock.info).toHaveBeenCalledWith('در صف ارسال ماند؛ با برگشت اتصال فرستاده می‌شود.');
    expect(routerMock.navigate).toHaveBeenCalledWith(['/app/archive'], {
      queryParams: { company: 1 },
    });
  });

  it('دکمهٔ دوربین فقط روی دستگاه لمسی نمایش داده می‌شود و فایل خطادار برای تلاش دوباره می‌ماند', async () => {
    setMatchMediaCoarse(true);
    archiveApiMock.create
      .mockReturnValueOnce(of(makeDoc({ title: 'ok' })))
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 400, error: { file: ['فایل خراب است'] } })));

    await render({ company: '1' });

    const cameraUpload = fixture.nativeElement.querySelector('[data-testid="archive-camera-upload"]');
    expect(cameraUpload).not.toBeNull();

    const typeSelect = fixture.nativeElement.querySelector('[data-testid="archive-type-select"]') as HTMLSelectElement;
    typeSelect.value = 'statute';
    typeSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    await pickFiles([
      new File(['a'], 'ok.pdf', { type: 'application/pdf' }),
      new File(['b'], 'bad.pdf', { type: 'application/pdf' }),
    ]);

    const submitBtn = fixture.nativeElement.querySelector('[data-testid="archive-create-submit"]') as HTMLButtonElement;
    submitBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(routerMock.navigate).not.toHaveBeenCalled();
    const errBadge = fixture.nativeElement.querySelector('[data-testid="archive-file-error-1"]') as HTMLElement;
    expect(errBadge).not.toBeNull();
    expect(errBadge.textContent).toContain('فایل خراب است');
  });
});
