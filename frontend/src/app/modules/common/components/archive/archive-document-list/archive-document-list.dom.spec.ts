// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { BehaviorSubject, Subject, of } from 'rxjs';

import { ArchiveDocumentListComponent } from './archive-document-list';
import { CompanyArchiveApiService } from '../../../../../core/api/company-archive-api.service';
import { ArchiveDocument, ArchivePage } from '../../../../../core/models/company-archive.model';
import { ARCHIVE_TEXTS } from '../../../../../core/models/company-archive.texts';
import { WebSocketService } from '../../../../../core/http/websocket.service';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function makeDoc(overrides: Partial<ArchiveDocument> = {}): ArchiveDocument {
  return {
    id: 10,
    company: 1,
    company_name: 'شرکت پاینده',
    project: null,
    project_name: null,
    section: null,
    section_name: null,
    level: 'company',
    document_type: 'vat_certificate',
    custom_type: null,
    document_type_display: 'گواهی ارزش افزوده',
    doc_number: 'DOC-100',
    title: 'گواهی ارزش افزوده ۱۴۰۵',
    file: '/media/vat.pdf',
    file_url: 'https://example.test/media/vat.pdf',
    file_size: 2048,
    issue_date: '1405/01/10',
    expiry_date: '1406/01/10',
    expiry_status: 'valid',
    days_until_expiry: 180,
    is_confidential: false,
    version: 1,
    is_superseded: false,
    previous_version: null,
    description: null,
    uploaded_by: 5,
    uploaded_by_name: 'علی رضایی',
    deleted_at: null,
    deleted_by_name: null,
    created_at: '2026-04-01T10:00:00Z',
    updated_at: '2026-04-01T10:00:00Z',
    ...overrides,
  };
}

function makePage(results: ArchiveDocument[], count = results.length): ArchivePage {
  return { count, next: null, previous: null, results };
}

describe('ArchiveDocumentListComponent', () => {
  let fixture: ComponentFixture<ArchiveDocumentListComponent>;
  let component: ArchiveDocumentListComponent;
  let mockArchiveApi: {
    list: ReturnType<typeof vi.fn>;
    restore: ReturnType<typeof vi.fn>;
  };
  let mockRouter: { navigate: ReturnType<typeof vi.fn> };
  let mockToast: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  let mockWs: {
    notifications$: Subject<any>;
    liveRefresh$: ReturnType<typeof vi.fn>;
    tabId: string;
  };
  let liveRefreshSubject: Subject<void>;
  let networkState$: BehaviorSubject<'online' | 'offline'>;
  let mockNetwork: { isOnline: boolean; state$: BehaviorSubject<'online' | 'offline'> };

  beforeEach(async () => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {}

    mockArchiveApi = {
      list: vi.fn().mockReturnValue(of(makePage([makeDoc()]))),
      restore: vi.fn().mockReturnValue(of(makeDoc())),
    };
    mockRouter = {
      navigate: vi.fn().mockResolvedValue(true),
    };
    mockToast = {
      success: vi.fn(),
      error: vi.fn(),
    };
    liveRefreshSubject = new Subject<void>();
    mockWs = {
      notifications$: new Subject<any>(),
      liveRefresh$: vi.fn().mockReturnValue(liveRefreshSubject.asObservable()),
      tabId: 'this-tab',
    };
    networkState$ = new BehaviorSubject<'online' | 'offline'>('online');
    mockNetwork = {
      isOnline: true,
      state$: networkState$,
    };

    await TestBed.configureTestingModule({
      imports: [ArchiveDocumentListComponent],
      providers: [
        { provide: CompanyArchiveApiService, useValue: mockArchiveApi },
        { provide: Router, useValue: mockRouter },
        { provide: ToastService, useValue: mockToast },
        { provide: WebSocketService, useValue: mockWs },
        { provide: NetworkStatusService, useValue: mockNetwork },
        { provide: HttpClient, useValue: { get: vi.fn().mockReturnValue(of([])) } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ArchiveDocumentListComponent);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {}
    TestBed.resetTestingModule();
  });

  it('without companyId shows empty state and sends no request', () => {
    fixture.componentRef.setInput('companyId', null);
    fixture.detectChanges();

    expect(mockArchiveApi.list).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('مدرکی یافت نشد.');
  });

  it('sends expected list params for documents view', () => {
    fixture.componentRef.setInput('companyId', 7);
    fixture.componentRef.setInput('view', 'documents');
    fixture.componentRef.setInput('level', 'section');
    fixture.componentRef.setInput('projectId', 12);
    fixture.componentRef.setInput('sectionId', 34);
    fixture.componentRef.setInput('expiry', 'expiring_soon');
    fixture.detectChanges();

    expect(mockArchiveApi.list).toHaveBeenCalledTimes(1);
    expect(mockArchiveApi.list).toHaveBeenCalledWith({
      company_id: 7,
      level: 'section',
      project_id: 12,
      section_id: 34,
      expiry: 'expiring_soon',
      page: 1,
      page_size: 25,
    });
  });

  it('sends include_superseded="only" for the superseded view', () => {
    fixture.componentRef.setInput('companyId', 3);
    fixture.componentRef.setInput('view', 'superseded');
    fixture.detectChanges();

    expect(mockArchiveApi.list).toHaveBeenCalledWith(
      expect.objectContaining({
        company_id: 3,
        include_superseded: 'only',
      }),
    );
  });

  it('sends deleted=true for the deleted view and adds deleted columns', () => {
    mockArchiveApi.list.mockReturnValue(
      of(
        makePage([
          makeDoc({
            id: 21,
            deleted_by_name: 'سارا محمدی',
            deleted_at: '2026-05-01T12:00:00Z',
          }),
        ]),
      ),
    );
    fixture.componentRef.setInput('companyId', 3);
    fixture.componentRef.setInput('view', 'deleted');
    fixture.detectChanges();

    expect(mockArchiveApi.list).toHaveBeenCalledWith(
      expect.objectContaining({
        company_id: 3,
        deleted: true,
      }),
    );
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('حذف‌کننده');
    expect(text).toContain('تاریخ حذف');
    expect(text).toContain('سارا محمدی');
  });

  it('emits countChange with total count after successful load', () => {
    mockArchiveApi.list.mockReturnValue(of(makePage([makeDoc()], 42)));
    const emitted: number[] = [];
    component.countChange.subscribe((n) => emitted.push(n));

    fixture.componentRef.setInput('companyId', 5);
    fixture.detectChanges();

    expect(emitted).toEqual([42]);
  });

  it('sort sends ordering with leading minus for descending', () => {
    fixture.componentRef.setInput('companyId', 1);
    fixture.detectChanges();
    mockArchiveApi.list.mockClear();

    const sortBtn = fixture.nativeElement.querySelector(
      'button[aria-label="مرتب‌سازی بر اساس عنوان"]',
    ) as HTMLButtonElement;
    expect(sortBtn).not.toBeNull();

    sortBtn.click();
    fixture.detectChanges();
    expect(mockArchiveApi.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ ordering: 'title', page: 1 }),
    );

    sortBtn.click();
    fixture.detectChanges();
    expect(mockArchiveApi.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ ordering: '-title', page: 1 }),
    );
  });

  it('pending row shows «در صف» and does not navigate on click', () => {
    mockArchiveApi.list.mockReturnValue(
      of(
        makePage([
          makeDoc({
            id: -1,
            title: 'مدرک آفلاین',
            _offlinePending: true,
          }),
        ]),
      ),
    );
    fixture.componentRef.setInput('companyId', 1);
    fixture.detectChanges();

    const el: HTMLElement = fixture.nativeElement;
    expect(el.textContent).toContain(ARCHIVE_TEXTS.queued);

    const row = el.querySelector('tbody tr') as HTMLTableRowElement;
    row.click();
    fixture.detectChanges();

    expect(mockRouter.navigate).not.toHaveBeenCalled();

    const detailsBtn = el.querySelector('tbody button[aria-label="جزئیات"]') as HTMLButtonElement;
    expect(detailsBtn.disabled).toBe(true);
  });

  it('shows restore button only in deleted view with canWrite, calls restore and reloads', () => {
    mockArchiveApi.list.mockReturnValue(of(makePage([makeDoc({ id: 55 })])));
    fixture.componentRef.setInput('companyId', 1);
    fixture.componentRef.setInput('view', 'documents');
    fixture.componentRef.setInput('canWrite', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('button[data-action-key="restore"]')).toBeNull();

    fixture.componentRef.setInput('view', 'deleted');
    fixture.componentRef.setInput('canWrite', false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('button[data-action-key="restore"]')).toBeNull();

    fixture.componentRef.setInput('canWrite', true);
    fixture.detectChanges();
    const restoreBtn = fixture.nativeElement.querySelector(
      'tbody button[data-action-key="restore"]',
    ) as HTMLButtonElement;
    expect(restoreBtn).not.toBeNull();

    mockArchiveApi.list.mockClear();
    restoreBtn.click();
    fixture.detectChanges();

    expect(mockArchiveApi.restore).toHaveBeenCalledWith(55);
    expect(mockToast.success).toHaveBeenCalled();
    expect(mockArchiveApi.list).toHaveBeenCalledTimes(1);
  });

  it('clicking a non-pending row navigates to the detail page with company query param', () => {
    mockArchiveApi.list.mockReturnValue(of(makePage([makeDoc({ id: 88, company: 4 })])));
    fixture.componentRef.setInput('companyId', 4);
    fixture.detectChanges();

    const row = fixture.nativeElement.querySelector('tbody tr') as HTMLTableRowElement;
    row.click();
    fixture.detectChanges();

    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/archive', 88], {
      queryParams: { company: 4 },
    });
  });

  it('reloads silently on matching WebSocket company_document event and ignores same tab or other company', () => {
    fixture.componentRef.setInput('companyId', 1);
    fixture.detectChanges();
    mockArchiveApi.list.mockClear();

    mockWs.notifications$.next({
      type_str: 'org_structure_updated',
      entity_type: 'company_document',
      company_id: 1,
      client_tab_id: 'this-tab',
    });
    mockWs.notifications$.next({
      type_str: 'org_structure_updated',
      entity_type: 'company_document',
      company_id: 99,
      client_tab_id: 'other-tab',
    });
    expect(mockArchiveApi.list).not.toHaveBeenCalled();

    mockWs.notifications$.next({
      type_str: 'org_structure_updated',
      entity_type: 'company_document',
      company_id: 1,
      client_tab_id: 'other-tab',
    });
    expect(mockArchiveApi.list).toHaveBeenCalledTimes(1);
  });
});
