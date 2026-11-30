// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute, Params, Router } from '@angular/router';
import { BehaviorSubject, Subject, of, throwError } from 'rxjs';

import { ArchiveListPageComponent } from './archive-list-page';
import { CompanyArchiveApiService } from '../../../../../core/api/company-archive-api.service';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { OrgStructureApiService } from '../../../../../core/api/org-structure-api.service';
import { WebSocketService } from '../../../../../core/http/websocket.service';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { Company } from '../../../../../core/models/company.model';
import { ARCHIVE_TEXTS } from '../../../../../core/models/company-archive.texts';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function makeCompany(id: number, name: string, level: 'none' | 'read' | 'write'): Company {
  return {
    id,
    code: `C${id}`,
    name,
    is_active: true,
    section_levels: { docs_archive: level },
  };
}

describe('ArchiveListPageComponent', () => {
  let fixture: ComponentFixture<ArchiveListPageComponent>;
  let component: ArchiveListPageComponent;
  let queryParams$: BehaviorSubject<Params>;
  let mockRouter: { navigate: ReturnType<typeof vi.fn> };
  let mockArchiveApi: {
    list: ReturnType<typeof vi.fn>;
    restore: ReturnType<typeof vi.fn>;
  };
  let mockOrgApi: {
    getProjects: ReturnType<typeof vi.fn>;
    getSections: ReturnType<typeof vi.fn>;
  };
  let companiesList: Company[];
  let activeId: number | null;
  let isSuperuser: boolean;
  let activeCompany$: BehaviorSubject<Company | null>;
  let mockActiveCompanyService: any;
  let mockWs: any;

  beforeEach(async () => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {}

    queryParams$ = new BehaviorSubject<Params>({});
    companiesList = [
      makeCompany(1, 'شرکت اول', 'write'),
      makeCompany(2, 'شرکت دوم', 'read'),
    ];
    activeId = 1;
    isSuperuser = false;
    activeCompany$ = new BehaviorSubject<Company | null>(companiesList[0]);

    mockRouter = { navigate: vi.fn().mockResolvedValue(true) };
    mockArchiveApi = {
      list: vi.fn().mockImplementation((params) =>
        of({
          count: params?.expiry === 'expiring_soon' ? 3 : 1,
          next: null,
          previous: null,
          results: [],
        }),
      ),
      restore: vi.fn().mockReturnValue(of({})),
    };
    mockOrgApi = {
      getProjects: vi.fn().mockReturnValue(
        of([
          { id: 10, code: 'P10', name: 'پروژه یک', is_active: true },
        ]),
      ),
      getSections: vi.fn().mockReturnValue(
        of([
          { id: 20, project: 10, code: 'S20', name: 'بخش الف', is_active: true },
        ]),
      ),
    };
    // پروژه و بخش از نشانی بایگانی می‌آیند (خوانندهٔ بی عضویت هم)؛ همان mockها
    Object.assign(mockArchiveApi, mockOrgApi);
    mockActiveCompanyService = {
      get isSuperuser() {
        return isSuperuser;
      },
      get activeCompanyId() {
        return activeId;
      },
      manageableCompanies: () => companiesList,
      activeCompany$: activeCompany$.asObservable(),
    };
    mockWs = {
      notifications$: new Subject<any>(),
      liveRefresh$: vi.fn().mockReturnValue(new Subject<void>().asObservable()),
      tabId: 'tab-1',
    };

    await TestBed.configureTestingModule({
      imports: [ArchiveListPageComponent],
      providers: [
        { provide: CompanyArchiveApiService, useValue: mockArchiveApi },
        { provide: OrgStructureApiService, useValue: mockOrgApi },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: { queryParams: queryParams$.asObservable() } },
        { provide: ActiveCompanyService, useValue: mockActiveCompanyService },
        { provide: WebSocketService, useValue: mockWs },
        {
          provide: NetworkStatusService,
          useValue: { isOnline: true, state$: new BehaviorSubject('online') },
        },
        { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
        { provide: HttpClient, useValue: { get: vi.fn().mockReturnValue(of([])) } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {}
    TestBed.resetTestingModule();
  });

  const mount = () => {
    fixture = TestBed.createComponent(ArchiveListPageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  };

  it('uses company from the query parameter when readable', () => {
    queryParams$.next({ company: '2' });
    mount();

    expect(component.companyId).toBe(2);
    expect(mockArchiveApi.list).toHaveBeenCalledWith(
      expect.objectContaining({ company_id: 2 }),
    );
  });

  it('falls back to active company when query parameter is absent', () => {
    activeId = 2;
    queryParams$.next({});
    mount();

    expect(component.companyId).toBe(2);
    expect(mockArchiveApi.list).toHaveBeenCalledWith(
      expect.objectContaining({ company_id: 2 }),
    );
  });

  it('hides deleted tab and add button without write access', () => {
    queryParams$.next({ company: '2' });
    mount();

    const text = fixture.nativeElement.textContent as string;
    expect(component.canWrite).toBe(false);
    expect(text).toContain(ARCHIVE_TEXTS.documentsTab);
    expect(text).toContain(ARCHIVE_TEXTS.supersededTab);
    expect(text).not.toContain(ARCHIVE_TEXTS.deletedTab);
    expect(fixture.nativeElement.querySelector('button[appAction="create"]')).toBeNull();
  });

  it('clicking a level button updates the URL query parameters', () => {
    queryParams$.next({ company: '1' });
    mount();

    const projectBtn = Array.from(fixture.nativeElement.querySelectorAll('button')).find((b: any) =>
      b.textContent?.trim() === 'پروژه',
    ) as HTMLButtonElement;
    expect(projectBtn).toBeTruthy();

    projectBtn.click();
    fixture.detectChanges();

    expect(projectBtn.getAttribute('aria-pressed')).toBe('true');
    expect(mockRouter.navigate).toHaveBeenCalledWith(
      [],
      expect.objectContaining({
        queryParams: expect.objectContaining({ level: 'project', section: null }),
        queryParamsHandling: 'merge',
        replaceUrl: true,
      }),
    );
  });

  it('«افزودن مدرک» navigation carries company and selected level', () => {
    queryParams$.next({ company: '1', level: 'project', project: '10' });
    mount();

    const addBtn = fixture.nativeElement.querySelector(
      'button[appAction="create"]',
    ) as HTMLButtonElement;
    expect(addBtn).not.toBeNull();

    addBtn.click();
    fixture.detectChanges();

    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/archive/new'], {
      queryParams: { company: 1, level: 'project', project: 10 },
    });
  });

  it('shows empty state and nothing else when there is no readable company', () => {
    companiesList = [makeCompany(1, 'بدون دسترسی', 'none')];
    activeId = 1;
    mount();

    const el: HTMLElement = fixture.nativeElement;
    expect(el.textContent).toContain('شرکتی با دسترسی بایگانی ندارید.');
    expect(el.querySelector('app-command-center')).toBeNull();
    expect(el.querySelector('app-archive-document-list')).toBeNull();
    expect(mockArchiveApi.list).not.toHaveBeenCalled();
  });

  it('hides project and section selects when getProjects fails while keeping the list working', () => {
    mockOrgApi.getProjects.mockReturnValueOnce(throwError(() => ({ status: 500 })));
    queryParams$.next({ company: '1', level: 'all', project: '10' });
    mount();

    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('#archive-project-filter')).toBeNull();
    expect(el.querySelector('#archive-section-filter')).toBeNull();
    expect(el.querySelector('app-archive-document-list')).not.toBeNull();
    expect(mockArchiveApi.list).toHaveBeenCalled();
  });

  it('renders expiring soon chip count and toggles expiry query param on click', () => {
    queryParams$.next({ company: '1' });
    mount();

    const chip = Array.from(fixture.nativeElement.querySelectorAll('button')).find((b: any) =>
      b.textContent?.includes(ARCHIVE_TEXTS.expiringSoon),
    ) as HTMLButtonElement;
    expect(chip).toBeTruthy();
    expect(chip.textContent).toContain('۳');

    chip.click();
    fixture.detectChanges();

    expect(chip.getAttribute('aria-pressed')).toBe('true');
    expect(mockRouter.navigate).toHaveBeenCalledWith(
      [],
      expect.objectContaining({
        queryParams: { expiry: 'expiring_soon' },
      }),
    );
  });
});
