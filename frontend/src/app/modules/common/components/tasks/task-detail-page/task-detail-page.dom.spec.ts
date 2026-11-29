// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { By } from '@angular/platform-browser';
import { BehaviorSubject, Subject } from 'rxjs';

import { TaskDetailPageComponent } from './task-detail-page';
import { TaskAssignment, TaskDetail } from '../../../../../core/models/tasks.model';
import { AuthService } from '../../../../../core/auth/auth.service';
import { CommunicationService } from '../../../../../core/services/communication.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { ConnectionState, NetworkStatusService } from '../../../../../core/services/network-status.service';
import { OfflineSyncService } from '../../../../../core/services/offline-sync.service';
import { TasksService } from '../../../../../core/services/tasks.service';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { TaskThreadComponent } from '../task-thread/task-thread';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function makeAssignment(id: number, name: string, overrides: Partial<TaskAssignment> = {}): TaskAssignment {
  return {
    id,
    assignee: { id: id + 100, name },
    state: 'open',
    state_fa: 'باز',
    holder: 'assignee',
    round: 1,
    revision: 1,
    is_open: true,
    waiting_me: false,
    due_at: null,
    due_at_shamsi: '',
    started_at: null,
    submitted_at: null,
    closed_at: null,
    actions: ['start', 'submit', 'comment'],
    events: [],
    ...overrides,
  };
}

function makeTaskDetail(overrides: Partial<TaskDetail> = {}): TaskDetail {
  const asg1 = makeAssignment(11, 'سارا محمدی', { state: 'submitted', state_fa: 'منتظر تأیید', holder: 'creator', round: 2, waiting_me: true });
  const asg2 = makeAssignment(12, 'رضا کریمی', { state: 'in_progress', state_fa: 'در حال انجام', holder: 'assignee', round: 1, waiting_me: false });
  return {
    id: 42,
    title: 'تحویل گزارش انبار',
    priority: 'urgent',
    source: 'chat',
    company: { id: 1, name: 'شرکت الف' },
    section: { id: 3, name: 'واحد مالی' },
    created_by: { id: 2, name: 'علی رضایی' },
    is_creator: true,
    is_closed: false,
    due_at: null,
    due_at_shamsi: '۱۴۰۵/۰۹/۰۵',
    created_at: '2026-11-19T08:00:00Z',
    created_at_shamsi: '۱۴۰۵/۰۸/۲۸',
    closed_at: null,
    waiting_me: true,
    my_assignment: null,
    assignments_summary: { total: 2, open: 2, waiting_me: 1 },
    conversation_id: 9,
    message_id: 55,
    description: 'لطفاً فایل‌ها بررسی شوند',
    needs_approval: true,
    message_text: 'متن پیام مبدأ',
    sender_name: 'مهدی حسینی',
    message_sent_at: '2026-11-19T07:30:00Z',
    can_open_message: true,
    message_files: [],
    events: [
      {
        id: 1,
        kind: 'created',
        kind_fa: 'ساخت کار',
        actor: { id: 2, name: 'علی رضایی' },
        on_behalf_of: null,
        text: 'لطفاً فایل‌ها بررسی شوند',
        round: 1,
        created_at: '2026-11-19T08:00:00Z',
        created_at_shamsi: '۱۴۰۵/۰۸/۲۸ ۱۱:۳۰',
        files: [],
      },
    ],
    assignments: [asg1, asg2],
    task_actions: ['cancel', 'set_due'],
    ...overrides,
  };
}

describe('TaskDetailPageComponent (DOM)', () => {
  let fixture: ComponentFixture<TaskDetailPageComponent>;
  let paramMap$: BehaviorSubject<any>;
  let online$: BehaviorSubject<ConnectionState>;
  let tasksServiceMock: any;
  let routerMock: any;
  let confirmMock: any;
  let toastMock: any;
  let commMock: any;

  async function render(id = '42'): Promise<void> {
    paramMap$.next(convertToParamMap({ id }));
    fixture = TestBed.createComponent(TaskDetailPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    paramMap$ = new BehaviorSubject(convertToParamMap({ id: '42' }));
    online$ = new BehaviorSubject<ConnectionState>('online');

    tasksServiceMock = {
      events$: new Subject<any>(),
      get: vi.fn().mockResolvedValue(makeTaskDetail()),
      taskAct: vi.fn(),
      act: vi.fn(),
      pendingActions: vi.fn().mockResolvedValue([]),
      downloadAttachment: vi.fn().mockResolvedValue(new Blob(['ok'])),
      downloadMessageFile: vi.fn().mockResolvedValue(new Blob(['ok'])),
    };
    routerMock = { navigate: vi.fn().mockResolvedValue(true) };
    confirmMock = { open: vi.fn().mockResolvedValue(true) };
    toastMock = { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() };
    commMock = {
      isChatDrawerOpen: { set: vi.fn() },
      openConversationFromNotification: vi.fn(),
    };

    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue({
      get isOnline() { return online$.value === 'online'; },
      state$: online$,
    } as any);

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [TaskDetailPageComponent],
      providers: [
        { provide: TasksService, useValue: tasksServiceMock },
        { provide: ActivatedRoute, useValue: { paramMap: paramMap$.asObservable() } },
        { provide: Router, useValue: routerMock },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: vi.fn() } },
        { provide: OfflineSyncService, useValue: { syncOutcome$: new Subject<any>() } },
        { provide: CommunicationService, useValue: commMock },
        { provide: ConfirmDialogService, useValue: confirmMock },
        { provide: ToastService, useValue: toastMock },
        { provide: AuthService, useValue: { user: () => ({ id: 2, name: 'علی رضایی' }) } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('برای سازنده فهرست مسئولان با وضعیت، دارنده و دور نمایش داده می‌شود و کلیک هر ردیف به رشته می‌رود', async () => {
    await render('42');

    const assigneesBox = fixture.nativeElement.querySelector('[data-testid="task-detail-assignees"]') as HTMLElement;
    expect(assigneesBox).not.toBeNull();
    const row11 = fixture.nativeElement.querySelector('[data-testid="task-detail-assignee-row-11"]') as HTMLButtonElement;
    const row12 = fixture.nativeElement.querySelector('[data-testid="task-detail-assignee-row-12"]') as HTMLButtonElement;
    expect(row11.textContent).toContain('سارا محمدی');
    expect(row11.textContent).toContain('منتظر تأیید');
    expect(row11.textContent).toContain('نوبت شما');
    expect(row11.textContent).toContain('دور ۲');
    expect(row12.textContent).toContain('رضا کریمی');
    expect(row12.textContent).toContain('در حال انجام');
    expect(row12.textContent).toContain('دور ۱');

    // چند مسئول: رشتهٔ مستقیم نمایش داده نمی‌شود
    expect(fixture.debugElement.query(By.directive(TaskThreadComponent))).toBeNull();

    row11.click();
    expect(routerMock.navigate).toHaveBeenCalledWith(['/app/tasks', 42, 'thread', 11]);
  });

  it('وقتی بیننده فقط یک مسئول می‌بیند کامپوننت app-task-thread مستقیماً زیر صفحه نمایش داده می‌شود', async () => {
    const onlyAsg = makeAssignment(11, 'سارا محمدی', { waiting_me: true });
    tasksServiceMock.get.mockResolvedValue(makeTaskDetail({
      is_creator: false,
      assignments: [onlyAsg],
      assignments_summary: { total: 1, open: 1, waiting_me: 1 },
      task_actions: [],
    }));

    await render('42');

    expect(fixture.nativeElement.querySelector('[data-testid="task-detail-assignees"]')).toBeNull();
    const threadDe = fixture.debugElement.query(By.directive(TaskThreadComponent));
    expect(threadDe).not.toBeNull();
  });

  it('دکمهٔ «باز کردن پیام» فقط وقتی can_open_message درست باشد نمایش داده می‌شود', async () => {
    tasksServiceMock.get.mockResolvedValueOnce(makeTaskDetail({ can_open_message: true }));
    await render('42');

    const openMsgBtn = fixture.nativeElement.querySelector('[data-testid="task-detail-open-message"]') as HTMLButtonElement;
    expect(openMsgBtn).not.toBeNull();
    expect(openMsgBtn.textContent).toContain('باز کردن پیام');
    openMsgBtn.click();
    expect(commMock.isChatDrawerOpen.set).toHaveBeenCalledWith(true);
    expect(commMock.openConversationFromNotification).toHaveBeenCalledWith(9, 55);

    fixture.destroy();
    tasksServiceMock.get.mockResolvedValueOnce(makeTaskDetail({ can_open_message: false }));
    await render('42');
    expect(fixture.nativeElement.querySelector('[data-testid="task-detail-open-message"]')).toBeNull();
  });

  it('در خطای ۴۰۴ حالت «کار یافت نشد» نمایش داده می‌شود', async () => {
    tasksServiceMock.get.mockRejectedValue({ status: 404, error: { error: 'کار یافت نشد' } });
    await render('999');

    const nfEl = fixture.nativeElement.querySelector('[data-testid="task-detail-not-found"]') as HTMLElement;
    expect(nfEl).not.toBeNull();
    expect(nfEl.textContent).toContain('کار یافت نشد');
  });

  it('لغو کار از طریق ConfirmDialogService تأیید می‌گیرد و سپس taskAct را صدا می‌زند', async () => {
    const cancelledTask = makeTaskDetail({ is_closed: true, task_actions: [] });
    tasksServiceMock.taskAct.mockResolvedValue({ status: 'done', data: cancelledTask });
    await render('42');

    const cancelBtn = fixture.nativeElement.querySelector('[data-testid="task-detail-cancel-btn"]') as HTMLButtonElement;
    cancelBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(confirmMock.open).toHaveBeenCalledTimes(1);
    expect(tasksServiceMock.taskAct).toHaveBeenCalledWith(42, expect.objectContaining({
      action: 'cancel',
    }));
  });

  it('تغییر مهلت در سطح کار با app-date-input انجام می‌شود و taskAct را صدا می‌زند', async () => {
    const updatedTask = makeTaskDetail({ due_at_shamsi: '۱۴۹۹/۰۱/۰۱' });
    tasksServiceMock.taskAct.mockResolvedValue({ status: 'done', data: updatedTask });
    await render('42');

    const setDueBtn = fixture.nativeElement.querySelector('[data-testid="task-detail-set-due-btn"]') as HTMLButtonElement;
    setDueBtn.click();
    fixture.detectChanges();

    const dateInput = fixture.nativeElement.querySelector('[data-testid="task-detail-due-date"] input') as HTMLInputElement;
    dateInput.value = '1499/01/01';
    dateInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const saveBtn = fixture.nativeElement.querySelector('[data-testid="task-detail-due-save"]') as HTMLButtonElement;
    saveBtn.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(tasksServiceMock.taskAct).toHaveBeenCalledWith(42, expect.objectContaining({
      action: 'set_due',
      due_at: expect.any(Date),
    }));
  });
});
