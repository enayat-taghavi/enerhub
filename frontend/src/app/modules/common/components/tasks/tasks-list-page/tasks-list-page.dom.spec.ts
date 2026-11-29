// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { BehaviorSubject, Subject } from 'rxjs';

import { TasksListPageComponent } from './tasks-list-page';
import {
  TASK_BOX_LABELS,
  TaskCounts,
  TaskListItem,
  TaskListPage,
  TaskPendingCreate,
} from '../../../../../core/models/tasks.model';
import { Company } from '../../../../../core/models/company.model';
import { AuthService } from '../../../../../core/auth/auth.service';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { ConnectionState, NetworkStatusService } from '../../../../../core/services/network-status.service';
import { OfflineSyncService } from '../../../../../core/services/offline-sync.service';
import { TasksAccessService } from '../../../../../core/services/tasks-access.service';
import { TasksService } from '../../../../../core/services/tasks.service';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function makeTask(overrides: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id: 1,
    title: 'بررسی فاکتور',
    priority: 'normal',
    source: 'menu',
    company: { id: 1, name: 'شرکت الف' },
    section: null,
    created_by: { id: 10, name: 'مدیر سیستم' },
    is_creator: false,
    is_closed: false,
    due_at: null,
    due_at_shamsi: '',
    created_at: '2026-11-18T10:00:00Z',
    created_at_shamsi: '۱۴۰۵/۰۸/۲۷',
    closed_at: null,
    waiting_me: true,
    my_assignment: {
      id: 11,
      assignee: { id: 2, name: 'علی رضایی' },
      state: 'open',
      state_fa: 'باز',
      holder: 'assignee',
      round: 1,
      revision: 1,
      is_open: true,
      waiting_me: true,
      due_at: null,
      due_at_shamsi: '',
      started_at: null,
      submitted_at: null,
      closed_at: null,
      actions: ['start', 'submit'],
    },
    assignments_summary: { total: 1, open: 1, waiting_me: 1 },
    conversation_id: null,
    message_id: null,
    ...overrides,
  };
}

describe('TasksListPageComponent (DOM)', () => {
  let fixture: ComponentFixture<TasksListPageComponent>;
  let queryParams$: BehaviorSubject<Record<string, any>>;
  let online$: BehaviorSubject<ConnectionState>;
  let availableCompanies$: BehaviorSubject<Company[]>;
  let activeCompany$: BehaviorSubject<Company | null>;
  let waitingMeSig: ReturnType<typeof signal<number>>;
  let countsStateSig: ReturnType<typeof signal<TaskCounts>>;
  let tasksAllowedSig: ReturnType<typeof signal<boolean>>;
  let currentUserSig: ReturnType<typeof signal<any>>;
  let syncOutcome$: Subject<any>;
  let liveDataUpdates$: Subject<{ url: string; data: any; timestamp: number }>;
  let tasksServiceMock: any;
  let routerMock: any;

  async function render(box?: string, initialQuery: Record<string, any> = {}): Promise<void> {
    queryParams$.next(initialQuery);
    fixture = TestBed.createComponent(TasksListPageComponent);
    if (box) fixture.componentRef.setInput('box', box);
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
  }

  async function switchBox(box: string): Promise<void> {
    fixture.componentRef.setInput('box', box);
    fixture.detectChanges();
    await flushMicrotasks();
  }

  async function flushMicrotasks(): Promise<void> {
    await fixture.whenStable();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    queryParams$ = new BehaviorSubject<Record<string, any>>({});
    online$ = new BehaviorSubject<ConnectionState>('online');
    availableCompanies$ = new BehaviorSubject<Company[]>([]);
    activeCompany$ = new BehaviorSubject<Company | null>(null);
    waitingMeSig = signal(3);
    countsStateSig = signal<TaskCounts>({ waiting_me: 3, open_created: 0, open_assigned: 0 });
    tasksAllowedSig = signal(true);
    currentUserSig = signal<any>({ id: 2, name: 'علی رضایی', is_superuser: false });
    syncOutcome$ = new Subject<any>();
    liveDataUpdates$ = new Subject<any>();

    tasksServiceMock = {
      waitingMe: waitingMeSig.asReadonly(),
      countsState: countsStateSig.asReadonly(),
      events$: new Subject<any>(),
      start: vi.fn(),
      refreshCounts: vi.fn().mockResolvedValue(undefined),
      list: vi.fn().mockResolvedValue({ count: 0, page: 1, page_size: 30, results: [] } satisfies TaskListPage),
      pendingCreates: vi.fn().mockResolvedValue([]),
    };

    routerMock = {
      navigate: vi.fn().mockResolvedValue(true),
      url: '/app/tasks',
    };

    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue({
      get isOnline() { return online$.value === 'online'; },
      get state() { return online$.value; },
      state$: online$,
    } as any);

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [TasksListPageComponent],
      providers: [
        { provide: TasksService, useValue: tasksServiceMock },
        { provide: TasksAccessService, useValue: { allowed: tasksAllowedSig.asReadonly() } },
        { provide: AuthService, useValue: { user: currentUserSig } },
        {
          provide: ActiveCompanyService,
          useValue: {
            get availableCompanies() { return availableCompanies$.value; },
            availableCompanies$: availableCompanies$.asObservable(),
            get activeCompanyId() { return activeCompany$.value?.id ?? null; },
            activeCompany$: activeCompany$.asObservable(),
          },
        },
        { provide: ActivatedRoute, useValue: { queryParams: queryParams$.asObservable() } },
        { provide: Router, useValue: routerMock },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: vi.fn() } },
        { provide: OfflineSyncService, useValue: { syncOutcome$, liveDataUpdates$ } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('کارتابل را از ورودی box می‌خواند، همهٔ شرکت‌ها را می‌گیرد و پارامترهای قدیمی box و company نشانی را نادیده می‌گیرد', async () => {
    activeCompany$.next({ id: 1, name: 'شرکت اول' } as Company);
    await render('created', { box: 'closed', company: '5' });

    expect(tasksServiceMock.list).toHaveBeenCalledTimes(1);
    expect(tasksServiceMock.list).toHaveBeenCalledWith('created', { q: undefined, page: 1 });
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('app-command-center')).toBeNull();
    expect(el.querySelector('[role="tab"]')).toBeNull();
  });

  it('جستجو عبارت q را به TasksService.list می‌فرستد', async () => {
    await render();
    tasksServiceMock.list.mockClear();

    const input = fixture.nativeElement.querySelector('[data-testid="tasks-search-input"]') as HTMLInputElement;
    input.value = 'گزارش';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flushMicrotasks();

    expect(tasksServiceMock.list).toHaveBeenCalledWith('waiting_me', { q: 'گزارش', page: 1, forceRefresh: true });
  });

  it('ردیف در صف ارسال با برچسب «در صف ارسال» نمایش داده می‌شود و قابل باز کردن نیست', async () => {
    const pending: TaskPendingCreate = {
      entitySyncId: 'task-new-1',
      title: 'کار آفلاین',
      companyId: 1,
      sectionId: null,
      priority: 'urgent',
      dueAt: null,
      assigneeIds: [2],
      needsApproval: true,
      messageId: null,
      createdAt: 1700000000000,
      labelFa: 'کار تازه: کار آفلاین',
      fileCount: 0,
    };
    tasksServiceMock.pendingCreates.mockResolvedValue([pending]);

    await render();

    const pendingEl = fixture.nativeElement.querySelector('[data-testid="tasks-pending-row"]') as HTMLElement;
    expect(pendingEl).not.toBeNull();
    expect(pendingEl.textContent).toContain('کار آفلاین');
    expect(pendingEl.textContent).toContain('در صف ارسال');
    expect(pendingEl.getAttribute('aria-disabled')).toBe('true');

    routerMock.navigate.mockClear();
    pendingEl.click();
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('وقتی کاری نیست حالت خالی «کاری نیست» نمایش داده می‌شود', async () => {
    await render();

    const emptyEl = fixture.nativeElement.querySelector('[data-testid="tasks-empty"]') as HTMLElement;
    expect(emptyEl).not.toBeNull();
    expect(emptyEl.textContent).toContain('کاری نیست');
  });

  it('در خطای دریافت فهرست حالت خطا و دکمه تلاش دوباره نمایش داده می‌شود', async () => {
    tasksServiceMock.list.mockRejectedValueOnce({ error: { detail: 'خطای ارتباط با سرور' } });
    await render();

    const errEl = fixture.nativeElement.querySelector('[data-testid="tasks-error"]') as HTMLElement;
    expect(errEl).not.toBeNull();
    expect(errEl.textContent).toContain('خطای ارتباط با سرور');

    tasksServiceMock.list.mockResolvedValueOnce({ count: 1, page: 1, page_size: 30, results: [makeTask()] });
    const retryBtn = fixture.nativeElement.querySelector('[data-testid="tasks-retry-btn"]') as HTMLButtonElement;
    retryBtn.click();
    await flushMicrotasks();

    expect(fixture.nativeElement.querySelector('[data-testid="tasks-error"]')).toBeNull();
    expect(fixture.nativeElement.querySelectorAll('[data-testid="tasks-row"]').length).toBe(1);
  });

  it('برچسب «نوبت شما» یا «نوبت <نام>» و رنگ خطر برای مهلت گذشته نمایش داده می‌شود', async () => {
    const pastIso = new Date(Date.now() - 86_400_000).toISOString();
    const myTurn = makeTask({
      id: 101,
      title: 'کار من',
      waiting_me: true,
      due_at: pastIso,
      due_at_shamsi: '۱۴۰۵/۰۸/۲۵',
    });
    const otherTurn = makeTask({
      id: 102,
      title: 'کار سپرده‌شده',
      is_creator: true,
      waiting_me: false,
      my_assignment: {
        id: 22,
        assignee: { id: 5, name: 'سارا محمدی' },
        state: 'in_progress',
        state_fa: 'در حال انجام',
        holder: 'assignee',
        round: 1,
        revision: 2,
        is_open: true,
        waiting_me: false,
        due_at: null,
        due_at_shamsi: '',
        started_at: null,
        submitted_at: null,
        closed_at: null,
        actions: [],
      },
    });

    tasksServiceMock.list.mockResolvedValue({
      count: 2,
      page: 1,
      page_size: 30,
      results: [myTurn, otherTurn],
    });
    await render();

    const rows = Array.from(fixture.nativeElement.querySelectorAll('[data-testid="tasks-row"]')) as HTMLElement[];
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector('[data-testid="tasks-turn-badge"]')?.textContent?.trim()).toBe('نوبت شما');
    expect(rows[1].querySelector('[data-testid="tasks-turn-badge"]')?.textContent?.trim()).toBe('نوبت سارا محمدی');

    const dueEl = rows[0].querySelector('[data-testid="tasks-due-date"]') as HTMLElement;
    expect(dueEl.textContent).toContain('۱۴۰۵/۰۸/۲۵');
    expect(dueEl.className).toContain('text-rose-600');
  });

  it('در وضعیت آفلاین بنر آفلاین را نشان می‌دهد', async () => {
    online$.next('offline');
    await render();

    const offlineEl = fixture.nativeElement.querySelector('[data-testid="tasks-offline"]') as HTMLElement;
    expect(offlineEl).not.toBeNull();
    expect(offlineEl.textContent).toContain('آفلاین');
  });

  it('نام همکار تک‌مسئوله، پیشرفت چندمسئوله بدون برچسب غلط انجام‌شده، و مهلت اختصاصی فارسی بدون ثانیه نمایش داده می‌شود', async () => {
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();
    const pastIso = new Date(Date.now() - 86_400_000).toISOString();

    const singleAssigneeTask = makeTask({
      id: 201,
      title: 'کار تک‌مسئوله',
      is_creator: true,
      waiting_me: false,
      due_at: pastIso,
      due_at_shamsi: '1405/08/25 10:00:00',
      my_assignment: {
        id: 31,
        assignee: { id: 5, name: 'سارا محمدی' },
        state: 'open',
        state_fa: 'باز',
        holder: 'assignee',
        round: 1,
        revision: 0,
        is_open: true,
        waiting_me: false,
        due_at: futureIso,
        due_at_shamsi: '1405/09/01 14:30:00',
        started_at: null,
        submitted_at: null,
        closed_at: null,
        actions: [],
      },
      assignments_summary: { total: 1, open: 1, waiting_me: 0 },
    });

    const multiAssigneeCreatorTask = makeTask({
      id: 202,
      title: 'کار تیمی سه‌نفره',
      is_creator: true,
      is_closed: false,
      waiting_me: false,
      my_assignment: {
        id: 32,
        assignee: { id: 2, name: 'علی رضایی' },
        state: 'done',
        state_fa: 'انجام شد',
        holder: '',
        round: 1,
        revision: 1,
        is_open: false,
        waiting_me: false,
        due_at: null,
        due_at_shamsi: '',
        started_at: null,
        submitted_at: null,
        closed_at: '2026-11-19T10:00:00Z',
        actions: [],
      },
      assignments_summary: { total: 3, open: 2, waiting_me: 0 },
    });

    tasksServiceMock.list.mockResolvedValue({
      count: 2,
      page: 1,
      page_size: 30,
      results: [singleAssigneeTask, multiAssigneeCreatorTask],
    });
    await render('created');

    const rows = Array.from(fixture.nativeElement.querySelectorAll('[data-testid="tasks-row"]')) as HTMLElement[];
    expect(rows[0].querySelector('[data-testid="tasks-counterpart"]')?.textContent?.trim()).toBe('به سارا محمدی');
    const dueEl = rows[0].querySelector('[data-testid="tasks-due-date"]') as HTMLElement;
    expect(dueEl.textContent).toContain('۱۴۰۵/۰۹/۰۱ ۱۴:۳۰');
    expect(dueEl.textContent).not.toContain(':00');
    expect(dueEl.className).not.toContain('text-rose-600');

    expect(rows[1].querySelector('[data-testid="tasks-state-chip"]')?.textContent?.trim()).toBe('۱ از ۳ تمام');
    expect(rows[1].querySelector('[data-testid="tasks-state-chip"]')?.textContent?.trim()).not.toBe('انجام شد');
  });

  it('مدیر کل و کاربر بدون دسترسی دکمهٔ ساخت کار حالت خالی را نمی‌بینند', async () => {
    await render('created');
    expect(fixture.nativeElement.querySelector('[data-testid="tasks-empty-new-btn"]')).not.toBeNull();

    currentUserSig.set({ id: 1, name: 'مدیر کل', is_superuser: true });
    await render('created');

    expect(fixture.nativeElement.querySelector('[data-testid="tasks-empty-new-btn"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="tasks-empty"]')?.textContent).toContain('مدیر کل');

    currentUserSig.set({ id: 2, name: 'علی رضایی', is_superuser: false });
    tasksAllowedSig.set(false);
    await render('created');

    expect(fixture.nativeElement.querySelector('[data-testid="tasks-empty-new-btn"]')).toBeNull();
  });

  it('جستجوی یک‌حرفی راهنما نشان می‌دهد، فیلتر فوری پارامتر درست را می‌فرستد و عوض شدن شرکت فعال فهرست را محدود نمی‌کند', async () => {
    availableCompanies$.next([
      { id: 1, name: 'شرکت اول' } as Company,
      { id: 2, name: 'شرکت دوم' } as Company,
    ]);
    await render();
    tasksServiceMock.list.mockClear();

    const input = fixture.nativeElement.querySelector('[data-testid="tasks-search-input"]') as HTMLInputElement;
    input.value = 'آ';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="tasks-search-hint"]')).not.toBeNull();
    expect(tasksServiceMock.list).not.toHaveBeenCalled();

    const urgentBtn = fixture.nativeElement.querySelector('[data-testid="tasks-filter-urgent"]') as HTMLButtonElement;
    urgentBtn.click();
    await flushMicrotasks();

    expect(tasksServiceMock.list).toHaveBeenCalledWith('waiting_me', {
      q: undefined,
      page: 1,
      priority: 'urgent',
    });

    expect(fixture.nativeElement.querySelector('[data-testid="tasks-filter-company"]')).toBeNull();

    tasksServiceMock.list.mockClear();
    activeCompany$.next({ id: 2, name: 'شرکت دوم' } as Company);
    await flushMicrotasks();

    expect(tasksServiceMock.list).not.toHaveBeenCalled();
  });

  it('کار در صف ارسالِ سپرده‌شده به دیگری در «منتظر من» و «بسته‌شده» دیده نمی‌شود و فقط در «سپرده‌ام» هست', async () => {
    const pendingForColleague: TaskPendingCreate = {
      entitySyncId: 'task-new-colleague',
      title: 'کار برای همکار',
      companyId: 1,
      sectionId: null,
      priority: 'normal',
      dueAt: null,
      assigneeIds: [9],
      needsApproval: true,
      messageId: null,
      createdAt: 1700000000000,
      labelFa: 'کار تازه: کار برای همکار',
      fileCount: 0,
    };
    tasksServiceMock.pendingCreates.mockResolvedValue([pendingForColleague]);

    await render('waiting_me');
    expect(fixture.nativeElement.querySelectorAll('[data-testid="tasks-pending-row"]').length).toBe(0);

    await switchBox('created');
    expect(fixture.nativeElement.querySelectorAll('[data-testid="tasks-pending-row"]').length).toBe(1);

    await switchBox('closed');
    expect(fixture.nativeElement.querySelectorAll('[data-testid="tasks-pending-row"]').length).toBe(0);
  });

  it('نمایش بیشتر ردیف تکراری را حذف می‌کند، خطا را نشان می‌دهد و پس از خالی آمدن بسته می‌شود', async () => {
    const row1 = makeTask({ id: 1, title: 'کار ۱' });
    const row2 = makeTask({ id: 2, title: 'کار ۲' });
    tasksServiceMock.list.mockResolvedValueOnce({ count: 3, page: 1, page_size: 30, results: [row1] });
    await render();

    tasksServiceMock.list.mockRejectedValueOnce({ status: 500, message: 'Http failure response for /api/tasks/: 500' });
    const moreBtn = fixture.nativeElement.querySelector('[data-testid="tasks-load-more"]') as HTMLButtonElement;
    moreBtn.click();
    await flushMicrotasks();

    const moreErr = fixture.nativeElement.querySelector('[data-testid="tasks-load-more-error"]') as HTMLElement;
    expect(moreErr).not.toBeNull();
    expect(moreErr.textContent).toContain('دریافت موارد بیشتر انجام نشد.');
    expect(moreErr.textContent).not.toContain('Http failure');

    tasksServiceMock.list.mockResolvedValueOnce({ count: 3, page: 2, page_size: 30, results: [row1, row2] });
    moreBtn.click();
    await flushMicrotasks();
    expect(fixture.nativeElement.querySelectorAll('[data-testid="tasks-row"]').length).toBe(2);

    tasksServiceMock.list.mockResolvedValueOnce({ count: 3, page: 3, page_size: 30, results: [] });
    (fixture.nativeElement.querySelector('[data-testid="tasks-load-more"]') as HTMLButtonElement).click();
    await flushMicrotasks();
    expect(fixture.nativeElement.querySelector('[data-testid="tasks-load-more"]')).toBeNull();
  });

  it('در خطای شبکه متن انگلیسی HttpErrorResponse نمایش داده نمی‌شود و تلاش دوباره شمارنده‌ها را هم تازه می‌کند', async () => {
    tasksServiceMock.list.mockRejectedValueOnce({ status: 500, message: 'Http failure response for /api/tasks/: 500' });
    await render();

    const errEl = fixture.nativeElement.querySelector('[data-testid="tasks-error"]') as HTMLElement;
    expect(errEl.textContent).toContain('دریافت فهرست کارها انجام نشد.');
    expect(errEl.textContent).not.toContain('Http failure');

    tasksServiceMock.list.mockResolvedValueOnce({ count: 0, page: 1, page_size: 30, results: [] });
    const retryBtn = fixture.nativeElement.querySelector('[data-testid="tasks-retry-btn"]') as HTMLButtonElement;
    retryBtn.click();
    await flushMicrotasks();

    expect(tasksServiceMock.list).toHaveBeenLastCalledWith('waiting_me', {
      q: undefined,
      page: 1,
      forceRefresh: true,
    });
    expect(tasksServiceMock.refreshCounts).toHaveBeenCalledWith(true);
  });

  it('رویداد liveDataUpdates$ لیست صفحه اول را زنده به‌روز می‌کند و تغییر تب ردیف‌های قبلی را بلافاصله پاک می‌کند', async () => {
    const firstRow = makeTask({ id: 51, title: 'کار اولیه' });
    tasksServiceMock.list.mockResolvedValueOnce({ count: 1, page: 1, page_size: 30, results: [firstRow] });
    await render();

    expect(fixture.nativeElement.textContent).toContain('کار اولیه');

    const updatedRow = makeTask({ id: 52, title: 'کار تازه از پس‌زمینه' });
    liveDataUpdates$.next({
      url: '/api/tasks/?box=waiting_me&page=1',
      data: { count: 1, page: 1, page_size: 30, results: [updatedRow] },
      timestamp: Date.now(),
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('کار تازه از پس‌زمینه');
    expect(fixture.nativeElement.textContent).not.toContain('کار اولیه');

    let resolvePendingTab!: (val: TaskListPage) => void;
    tasksServiceMock.list.mockReturnValueOnce(
      new Promise<TaskListPage>((res) => {
        resolvePendingTab = res;
      })
    );
    fixture.componentRef.setInput('box', 'created');
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelectorAll('[data-testid="tasks-row"]').length).toBe(0);
    expect(fixture.nativeElement.querySelector('[data-testid="tasks-loading"]')).not.toBeNull();

    resolvePendingTab({ count: 0, page: 1, page_size: 30, results: [] });
    await flushMicrotasks();
    expect(fixture.nativeElement.querySelector('[data-testid="tasks-loading"]')).toBeNull();
  });

  it('سربرگ و نوار تب ندارد، از ورودی box می‌خواند، بدون box ناوبری می‌کند و loadingChange می‌فرستد', async () => {
    const emissions: boolean[] = [];
    queryParams$.next({ box: 'created' });
    fixture = TestBed.createComponent(TasksListPageComponent);
    fixture.componentRef.setInput('box', 'assigned');
    fixture.componentInstance.loadingChange.subscribe((v) => emissions.push(v));
    fixture.detectChanges();
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('app-command-center')).toBeNull();
    expect(el.querySelector('[data-testid="tasks-back-btn"]')).toBeNull();
    expect(el.querySelector('#tasks-tab-waiting_me')).toBeNull();
    expect(el.querySelector('#tasks-tab-reminders')).toBeNull();
    expect(tasksServiceMock.list).toHaveBeenCalledWith('assigned', { q: undefined, page: 1 });
    expect(emissions).toContain(true);
    expect(emissions[emissions.length - 1]).toBe(false);

    tasksServiceMock.list.mockResolvedValueOnce({ count: 1, page: 1, page_size: 30, results: [makeTask({ id: 77, title: 'کار بسته‌شده' })] });
    fixture.componentRef.setInput('box', 'closed');
    fixture.detectChanges();
    await flushMicrotasks();

    expect(tasksServiceMock.list).toHaveBeenLastCalledWith('closed', { q: undefined, page: 1 });
    const panel = el.querySelector('#my-tasks-panel-closed') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel.getAttribute('aria-labelledby')).toBe('my-tasks-tab-closed');

    routerMock.navigate.mockClear();
    (el.querySelector('[data-testid="tasks-filter-urgent"]') as HTMLButtonElement).click();
    await flushMicrotasks();

    expect(routerMock.navigate).toHaveBeenCalled();
    const navOpts = routerMock.navigate.mock.calls[0][1];
    expect(navOpts.queryParams).not.toHaveProperty('box');
    expect(navOpts.queryParams).not.toHaveProperty('company');
    expect(navOpts.queryParams.priority).toBe('urgent');
  });
});
