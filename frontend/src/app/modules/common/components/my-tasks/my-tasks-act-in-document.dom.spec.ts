// @vitest-environment jsdom
import '@angular/compiler';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { signal, ɵresolveComponentResources } from '@angular/core';
import { of } from 'rxjs';
import { ActivatedRoute, Router } from '@angular/router';
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

import { MyTasksComponent } from './my-tasks';
import { WorkflowTasksService } from '../../../../core/services/workflow-tasks.service';
import { WorkflowApiService } from '../../../../core/api/workflow-api.service';
import { PermissionService } from '../../../../core/services/permission.service';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { CommunicationService } from '../../../../core/services/communication.service';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';
import { ChatTasksService } from '../../../../core/services/chat-tasks.service';
import { ActiveCompanyService } from '../../../../core/services/active-company.service';
import { WorkflowTaskCard } from '../../../../core/models/workflow.model';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('MyTasksComponent — act_in_document & send_back label DOM Spec', () => {
  let fixture: ComponentFixture<MyTasksComponent>;
  let component: MyTasksComponent;
  let mockRouter: any;
  let tasksSignal: any;

  const cardWithActInDocument: WorkflowTaskCard = {
    task_id: 101,
    instance_id: 201,
    revision: 1,
    workflow_key: 'petty_cash_statement',
    workflow_title_fa: 'گردش صورت‌حساب تنخواه',
    entity_kind: 'petty_cash_statement',
    entity_id: 501,
    step_key: 'treasury_pay',
    step_title_fa: 'پرداخت خزانه‌دار',
    step_kind: 'execute',
    actions: ['return', 'send_back'], // 'act' is removed by backend when act_in_document=True
    act_in_document: true,
    send_back_to_fa: 'مدیر',
    summary: { title: 'صورت‌حساب شمارهٔ ۱' },
    route: '/app/finance/employee-petty-cash?statement=501',
    company: { id: 1, name: 'شرکت اصلی' },
    section: null,
    amount: '10000000',
    opened_at: '2026-11-07T08:00:00Z',
    opened_at_shamsi: '۱۴۰۵/۰۸/۱۶ ۰۸:۰۰',
    waiting_hours: 2,
    has_recipients: true,
    on_behalf_of: null,
    valid_from: null,
    valid_to: null,
    valid_from_shamsi: '',
    valid_to_shamsi: '',
    can_cancel: false
  };

  const normalCard: WorkflowTaskCard = {
    task_id: 102,
    instance_id: 202,
    revision: 1,
    workflow_key: 'petty_cash_charge',
    workflow_title_fa: 'درخواست شارژ',
    entity_kind: 'petty_cash_charge',
    entity_id: 502,
    step_key: 'manager_ok',
    step_title_fa: 'تأیید مدیر',
    step_kind: 'approve',
    actions: ['act', 'send_back'],
    act_in_document: false,
    send_back_to_fa: '',
    summary: { title: 'درخواست شارژ ۲' },
    route: '/app/finance/employee-petty-cash?charge=502',
    company: { id: 1, name: 'شرکت اصلی' },
    section: null,
    amount: '2000000',
    opened_at: '2026-11-07T08:00:00Z',
    opened_at_shamsi: '۱۴۰۵/۰۸/۱۶ ۰۸:۰۰',
    waiting_hours: 1,
    has_recipients: true,
    on_behalf_of: null,
    valid_from: null,
    valid_to: null,
    valid_from_shamsi: '',
    valid_to_shamsi: '',
    can_cancel: false
  };

  beforeAll(async () => {
    await ɵresolveComponentResources(async (url) => {
      const filename = path.basename(url);
      const filePath = path.resolve(__dirname, filename);
      if (fs.existsSync(filePath)) {
        return fs.readFileSync(filePath, 'utf-8');
      }
      return '';
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  async function setup(cards: WorkflowTaskCard[], extraProviders: unknown[] = []): Promise<void> {
    tasksSignal = signal<WorkflowTaskCard[]>(cards);
    mockRouter = {
      navigate: vi.fn(),
      navigateByUrl: vi.fn()
    };

    const mockTasksService = {
      tasks: tasksSignal,
      count: signal(cards.length),
      isStale: signal(false),
      loading: signal(false),
      loaded: signal(true),
      cachedAt: signal<number | null>(Date.now()),
      pendingTaskIds: signal<ReadonlySet<number>>(new Set()),
      notices: signal([]),
      isEmpty: signal(cards.length === 0),
      start: vi.fn(),
      refresh: vi.fn().mockResolvedValue(true),
      act: vi.fn().mockResolvedValue({ status: 'done' }),
      markRead: vi.fn(),
      dismissNotice: vi.fn()
    };

    const mockApiService = {
      getUnassignedTasks: vi.fn().mockReturnValue(of({ count: 0, results: [], page: 1, page_size: 100 }))
    };

    TestBed.resetTestingModule();

    await TestBed.configureTestingModule({
      imports: [MyTasksComponent],
      providers: [
        { provide: WorkflowTasksService, useValue: mockTasksService },
        { provide: WorkflowApiService, useValue: mockApiService },
        { provide: PermissionService, useValue: { isSuperuser: signal(false) } },
        { provide: ActivatedRoute, useValue: { queryParams: of({ tab: 'my-tasks' }) } },
        { provide: Router, useValue: mockRouter },
        { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
        { provide: CommunicationService, useValue: { isChatDrawerOpen: signal(false), isChatAvailable: signal(false) } },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: () => {} } },
        { provide: ChatTasksService, useValue: { list: vi.fn().mockResolvedValue([]), act: vi.fn(), get: vi.fn() } },
        ...(extraProviders as never[])
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(MyTasksComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  }

  it('1. when act_in_document is true, shows «پرداخت در سند» button and no «اجرا» button', async () => {
    await setup([cardWithActInDocument]);

    const el = fixture.nativeElement as HTMLElement;
    const buttons = Array.from(el.querySelectorAll('button'));
    const btnTexts = buttons.map(b => b.textContent?.trim());

    // Button «پرداخت در سند» exists (visible text is the short «پرداخت»; full text in aria-label)
    expect(buttons.some(b => b.getAttribute('aria-label') === 'پرداخت در سند')).toBe(true);
    expect(btnTexts).toContain('پرداخت');

    // No «اجرا» button exists
    expect(btnTexts.some(t => t === 'اجرا')).toBe(false);

    // The «پرداخت در سند» button has the expected title and aria-label
    const payBtn = buttons.find(b => b.getAttribute('aria-label') === 'پرداخت در سند');
    expect(payBtn).toBeDefined();
    expect(payBtn?.getAttribute('title')).toBe('پرداخت در سند: فقط از صفحهٔ سند با شمارهٔ پیگیری و رسید');
    expect(payBtn?.getAttribute('aria-label')).toBe('پرداخت در سند');

    // Clicking «پرداخت در سند» calls router.navigateByUrl with the card route
    payBtn?.click();
    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('/app/finance/employee-petty-cash?statement=501');
  });

  it('2. send_back label uses send_back_to_fa when present, otherwise «برگشت به قبل»', async () => {
    await setup([cardWithActInDocument]);
    const el = fixture.nativeElement as HTMLElement;

    // Card 1 has send_back_to_fa = 'مدیر': short visible «برگشت», full text in aria-label
    expect(el.querySelector('button[aria-label="برگشت به مدیر"]')?.textContent?.trim()).toBe('برگشت');

    // Switch to normalCard without send_back_to_fa
    await setup([normalCard]);
    const el2 = fixture.nativeElement as HTMLElement;
    expect(el2.querySelector('button[aria-label="برگشت به قبل"]')).not.toBeNull();
    expect(el2.querySelector('button[aria-label="پرداخت در سند"]')).toBeNull();
  });

  it('3. opening a document of another company goes through ActiveCompanyService.openInCompany with the card company', async () => {
    const otherCompanyCard: WorkflowTaskCard = {
      ...cardWithActInDocument,
      route: '/app/finance/petty-statement/501',
      company: { id: 2, name: 'شرکت دوم' },
    };
    const openSpy = vi.fn().mockResolvedValue(true);
    await setup([otherCompanyCard], [{ provide: ActiveCompanyService, useValue: { openInCompany: openSpy } }]);

    const payBtn = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button[aria-label="پرداخت در سند"]');
    payBtn?.click();
    expect(openSpy).toHaveBeenCalledWith('/app/finance/petty-statement/501', 2);
    expect(mockRouter.navigateByUrl).not.toHaveBeenCalled();
  });
});
