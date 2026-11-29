// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { By } from '@angular/platform-browser';

import { TaskCreatePageComponent } from './task-create-page';
import { AuthService } from '../../../../../core/auth/auth.service';
import { OrgStructureApiService } from '../../../../../core/api/org-structure-api.service';
import {
  TASK_MESSAGES,
  TaskDetail,
  TaskMessagePreview,
  TaskPerson,
} from '../../../../../core/models/tasks.model';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { ConnectionState, NetworkStatusService } from '../../../../../core/services/network-status.service';
import { TasksService } from '../../../../../core/services/tasks.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { VoiceRecorderComponent } from '../../../../../shared/components/voice-recorder/voice-recorder.component';
import { FileUploadComponent } from '../../../../../shared/components/file-upload/file-upload.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function makeDetail(id = 77): TaskDetail {
  return {
    id,
    title: 'بررسی قرارداد',
    priority: 'urgent',
    source: 'menu',
    company: { id: 1, name: 'شرکت الف' },
    section: null,
    created_by: { id: 2, name: 'علی رضایی' },
    is_creator: true,
    is_closed: false,
    due_at: null,
    due_at_shamsi: '',
    created_at: '2026-11-19T08:00:00Z',
    created_at_shamsi: '۱۴۰۵/۰۸/۲۸',
    closed_at: null,
    waiting_me: false,
    my_assignment: null,
    assignments_summary: { total: 1, open: 1, waiting_me: 0 },
    conversation_id: null,
    message_id: null,
    description: '',
    needs_approval: true,
    message_text: '',
    sender_name: '',
    message_sent_at: null,
    can_open_message: false,
    message_files: [],
    events: [],
    assignments: [],
    task_actions: ['cancel', 'set_due'],
  };
}

describe('TaskCreatePageComponent (DOM)', () => {
  let fixture: ComponentFixture<TaskCreatePageComponent>;
  let queryParams$: BehaviorSubject<Record<string, any>>;
  let companies$: BehaviorSubject<any[]>;
  let online$: BehaviorSubject<ConnectionState>;
  let tasksServiceMock: any;
  let orgApiMock: any;
  let routerMock: any;
  let navHistoryMock: any;
  let toastMock: any;

  const people: TaskPerson[] = [
    { id: 5, name: 'سارا محمدی' },
    { id: 9, name: 'رضا کریمی' },
  ];

  async function render(initialQuery: Record<string, any> = {}): Promise<void> {
    queryParams$.next(initialQuery);
    fixture = TestBed.createComponent(TaskCreatePageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
  }

  function clickSubmit(): void {
    const btn = fixture.nativeElement.querySelector('[data-testid="task-create-submit"]') as HTMLButtonElement;
    btn.click();
    fixture.detectChanges();
  }

  function openAssigneePicker(): void {
    const searchEl = fixture.nativeElement.querySelector('[data-testid="task-create-assignee-search"]') as HTMLInputElement;
    searchEl.dispatchEvent(new Event('focus'));
    searchEl.click();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    queryParams$ = new BehaviorSubject<Record<string, any>>({});
    companies$ = new BehaviorSubject<any[]>([
      { id: 1, code: 'A', name: 'شرکت الف', is_active: true },
      { id: 2, code: 'B', name: 'شرکت ب', is_active: true },
    ]);
    online$ = new BehaviorSubject<ConnectionState>('online');

    tasksServiceMock = {
      assignableUsers: vi.fn().mockResolvedValue(people),
      messagePreview: vi.fn().mockResolvedValue({
        message_id: 55,
        conversation_id: 12,
        text: 'لطفاً موجودی را چک کنید',
        sender_name: 'مهدی حسینی',
        sent_at: '2026-11-19T07:30:00Z',
        files: [{ name: 'report.pdf', size: 2048 }],
      } satisfies TaskMessagePreview),
      create: vi.fn().mockResolvedValue({ status: 'done', data: makeDetail(77) }),
    };

    orgApiMock = {
      getMySections: vi.fn().mockResolvedValue([]),
    };
    orgApiMock.getMySections = vi.fn().mockReturnValue(of([
      { id: 10, project: 1, project_name: 'پروژه شمال', code: 'S1', name: 'واحد مالی', is_active: true },
    ]));

    routerMock = {
      navigate: vi.fn().mockResolvedValue(true),
      url: '/app/tasks/new',
    };

    navHistoryMock = {
      canGoBack: vi.fn().mockReturnValue(false),
      back: vi.fn(),
    };

    toastMock = {
      success: vi.fn(),
      info: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
      show: vi.fn(),
    };

    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue({
      get isOnline() { return online$.value === 'online'; },
      state$: online$,
    } as any);

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [TaskCreatePageComponent],
      providers: [
        { provide: TasksService, useValue: tasksServiceMock },
        {
          provide: ActiveCompanyService,
          useValue: {
            get availableCompanies() { return companies$.value; },
            availableCompanies$: companies$.asObservable(),
            activeCompanyId: 1,
          },
        },
        { provide: OrgStructureApiService, useValue: orgApiMock },
        {
          provide: AuthService,
          useValue: {
            user: () => ({ id: 2, username: 'ali', first_name: 'علی', last_name: 'رضایی' }),
          },
        },
        { provide: ActivatedRoute, useValue: { queryParams: queryParams$.asObservable() } },
        { provide: Router, useValue: routerMock },
        { provide: NavigationHistoryService, useValue: navHistoryMock },
        { provide: ToastService, useValue: toastMock },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('بدون انتخاب مسئول انجام، ثبت کار مسدود می‌شود', async () => {
    await render();

    const titleInput = fixture.nativeElement.querySelector('[data-testid="task-create-title"]') as HTMLInputElement;
    titleInput.value = 'پیگیری پرداخت';
    titleInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    clickSubmit();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(tasksServiceMock.create).not.toHaveBeenCalled();
    const errEl = fixture.nativeElement.querySelector('[data-testid="task-create-assignee-error"]') as HTMLElement;
    expect(errEl).not.toBeNull();
  });

  it('بدون عنوان و بدون fromMessage خطای «عنوان لازم است» نمایش داده می‌شود', async () => {
    await render();

    openAssigneePicker();
    const personBtn = fixture.nativeElement.querySelector('[data-testid="task-create-person-5"]') as HTMLButtonElement;
    personBtn.click();
    fixture.detectChanges();

    clickSubmit();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(tasksServiceMock.create).not.toHaveBeenCalled();
    const titleErr = fixture.nativeElement.querySelector('[data-testid="task-create-title-error"]') as HTMLElement;
    expect(titleErr).not.toBeNull();
    expect(titleErr.textContent).toContain('عنوان لازم است');
  });

  it('دکمه «برای خودم» کاربر جاری را اضافه می‌کند و گزینهٔ «نیاز به تأیید من» را پنهان می‌کند', async () => {
    await render();

    expect(fixture.nativeElement.querySelector('[data-testid="task-create-needs-approval"]')).not.toBeNull();

    const forMeBtn = fixture.nativeElement.querySelector('[data-testid="task-create-for-me"]') as HTMLButtonElement;
    forMeBtn.click();
    fixture.detectChanges();

    const chips = fixture.nativeElement.querySelectorAll('[data-testid="task-create-assignee-chip"]');
    expect(chips.length).toBe(1);
    expect(chips[0].textContent).toContain('علی رضایی');
    expect(fixture.nativeElement.querySelector('[data-testid="task-create-needs-approval"]')).toBeNull();

    // با افزودن نفر دوم، گزینهٔ نیاز به تأیید دوباره ظاهر می‌شود
    openAssigneePicker();
    const secondBtn = fixture.nativeElement.querySelector('[data-testid="task-create-person-5"]') as HTMLButtonElement;
    secondBtn.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="task-create-needs-approval"]')).not.toBeNull();
  });

  it('پارامتر fromMessage پیش‌نمایش پیام را نمایش می‌دهد و ثبت با عنوان خالی مجاز است', async () => {
    await render({ fromMessage: '55' });

    expect(tasksServiceMock.messagePreview).toHaveBeenCalledWith('55');
    const previewBox = fixture.nativeElement.querySelector('[data-testid="task-create-message-preview"]') as HTMLElement;
    expect(previewBox).not.toBeNull();
    expect(previewBox.textContent).toContain('از پیام مهدی حسینی');
    expect(previewBox.textContent).toContain('لطفاً موجودی را چک کنید');
    expect(previewBox.textContent).toContain('report.pdf');

    openAssigneePicker();
    const personBtn = fixture.nativeElement.querySelector('[data-testid="task-create-person-5"]') as HTMLButtonElement;
    personBtn.click();
    fixture.detectChanges();

    clickSubmit();
    await fixture.whenStable();
    await Promise.resolve();

    expect(tasksServiceMock.create).toHaveBeenCalledWith(expect.objectContaining({
      title: '',
      message_id: '55',
      assignee_ids: [5],
    }));
  });

  it('ثبت کار عنوان، مسئولان، مهلت، اولویت، نیاز به تأیید، صدا و فایل‌ها را به TasksService.create می‌فرستد و به صفحهٔ کار می‌رود', async () => {
    await render();

    const titleInput = fixture.nativeElement.querySelector('[data-testid="task-create-title"]') as HTMLInputElement;
    titleInput.value = 'بررسی قرارداد';
    titleInput.dispatchEvent(new Event('input'));

    const descInput = fixture.nativeElement.querySelector('[data-testid="task-create-description"]') as HTMLTextAreaElement;
    descInput.value = 'متن توضیح';
    descInput.dispatchEvent(new Event('input'));

    openAssigneePicker();
    const personBtn = fixture.nativeElement.querySelector('[data-testid="task-create-person-5"]') as HTMLButtonElement;
    personBtn.click();

    const urgentBtn = fixture.nativeElement.querySelector('[data-testid="task-create-priority-urgent"]') as HTMLButtonElement;
    urgentBtn.click();

    const dueDateEl = fixture.nativeElement.querySelector('[data-testid="task-create-due-date"] input') as HTMLInputElement;
    dueDateEl.value = '1405/09/10';
    dueDateEl.dispatchEvent(new Event('input'));

    const dueTimeEl = fixture.nativeElement.querySelector('[data-testid="task-create-due-time"]') as HTMLInputElement;
    dueTimeEl.value = '14:30';
    dueTimeEl.dispatchEvent(new Event('input'));

    const toggleBtn = fixture.nativeElement.querySelector('[data-testid="task-create-needs-approval"] button[role="switch"]') as HTMLButtonElement;
    toggleBtn.click();

    const voiceFile = new File(['audio'], 'voice-5s.webm', { type: 'audio/webm' });
    const voiceCmp = fixture.debugElement.query(By.directive(VoiceRecorderComponent)).componentInstance as VoiceRecorderComponent;
    voiceCmp.recorded.emit(voiceFile);

    const docFile = new File(['pdf'], 'doc.pdf', { type: 'application/pdf' });
    const uploadCmp = fixture.debugElement.query(By.directive(FileUploadComponent)).componentInstance as FileUploadComponent;
    uploadCmp.filesSelected.emit([docFile]);

    fixture.detectChanges();

    clickSubmit();
    await fixture.whenStable();
    await Promise.resolve();

    expect(tasksServiceMock.create).toHaveBeenCalledTimes(1);
    const arg = tasksServiceMock.create.mock.calls[0][0];
    expect(arg.company_id).toBe(1);
    expect(arg.title).toBe('بررسی قرارداد');
    expect(arg.description).toBe('متن توضیح');
    expect(arg.priority).toBe('urgent');
    expect(arg.assignee_ids).toEqual([5]);
    expect(arg.needs_approval).toBe(false);
    expect(arg.due_at).toBeInstanceOf(Date);
    expect(arg.due_at.getHours()).toBe(14);
    expect(arg.due_at.getMinutes()).toBe(30);
    expect(arg.voice).toBe(voiceFile);
    expect(arg.files).toEqual([docFile]);
    expect(routerMock.navigate).toHaveBeenCalledWith(['/app/tasks', 77]);
  });

  it('در وضعیت صف آفلاین پیام «در صف ارسال ماند...» نمایش داده می‌شود و به /app/tasks می‌رود', async () => {
    tasksServiceMock.create.mockResolvedValue({ status: 'queued', entitySyncId: 'task-new-1' });
    await render();

    const titleInput = fixture.nativeElement.querySelector('[data-testid="task-create-title"]') as HTMLInputElement;
    titleInput.value = 'کار آفلاین';
    titleInput.dispatchEvent(new Event('input'));

    openAssigneePicker();
    const personBtn = fixture.nativeElement.querySelector('[data-testid="task-create-person-5"]') as HTMLButtonElement;
    personBtn.click();
    fixture.detectChanges();

    clickSubmit();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(toastMock.info).toHaveBeenCalledWith(TASK_MESSAGES.queuedToast);
    const queuedEl = fixture.nativeElement.querySelector('[data-testid="task-create-queued"]') as HTMLElement;
    expect(queuedEl?.textContent).toContain('کار در صف ارسال ماند و با برگشت اتصال فرستاده می‌شود.');
    expect(routerMock.navigate).toHaveBeenCalledWith(['/app/tasks']);
  });

  it('در خطای rejected پیام سرور روی صفحه نمایش داده می‌شود', async () => {
    tasksServiceMock.create.mockResolvedValue({
      status: 'rejected',
      httpStatus: 403,
      code: 'tasks_not_allowed',
      message: 'دسترسی شما به کارها بسته شده است',
    });
    await render();

    const titleInput = fixture.nativeElement.querySelector('[data-testid="task-create-title"]') as HTMLInputElement;
    titleInput.value = 'کار آزمایشی';
    titleInput.dispatchEvent(new Event('input'));

    openAssigneePicker();
    const personBtn = fixture.nativeElement.querySelector('[data-testid="task-create-person-5"]') as HTMLButtonElement;
    personBtn.click();
    fixture.detectChanges();

    clickSubmit();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    const errEl = fixture.nativeElement.querySelector('[data-testid="task-create-error"]') as HTMLElement;
    expect(errEl).not.toBeNull();
    expect(errEl.textContent).toContain('دسترسی شما به کارها بسته شده است');
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('دکمهٔ بازگشت به تاریخچه یا /app/tasks برمی‌گردد', async () => {
    await render();

    const backBtn = fixture.nativeElement.querySelector('[data-testid="task-create-back"]') as HTMLButtonElement;
    backBtn.click();
    expect(routerMock.navigate).toHaveBeenCalledWith(['/app/tasks']);

    routerMock.navigate.mockClear();
    navHistoryMock.canGoBack.mockReturnValue(true);
    backBtn.click();
    expect(navHistoryMock.back).toHaveBeenCalledTimes(1);
    expect(routerMock.navigate).not.toHaveBeenCalled();
  });

  it('در وضعیت آفلاین بنر آفلاین را نشان می‌دهد و با تغییر شرکت همکاران را دوباره می‌خواند', async () => {
    online$.next('offline');
    await render();

    const offlineEl = fixture.nativeElement.querySelector('[data-testid="task-create-offline"]') as HTMLElement;
    expect(offlineEl).not.toBeNull();
    expect(offlineEl.textContent).toContain('آفلاین');

    tasksServiceMock.assignableUsers.mockClear();
    const companySelect = fixture.nativeElement.querySelector('[data-testid="task-create-company"]') as HTMLSelectElement;
    companySelect.selectedIndex = 1;
    companySelect.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(tasksServiceMock.assignableUsers).toHaveBeenCalledWith(2, '');
  });

  it('دکمه «تلاش دوباره» در خطای همکاران فهرست را دوباره می‌خواند و خطا را پاک می‌کند', async () => {
    tasksServiceMock.assignableUsers.mockRejectedValueOnce(new Error('خطای شبکه'));
    await render();

    const errEl = fixture.nativeElement.querySelector('[data-testid="task-create-assignees-error"]') as HTMLElement;
    expect(errEl).not.toBeNull();

    tasksServiceMock.assignableUsers.mockResolvedValueOnce(people);
    const retryBtn = fixture.nativeElement.querySelector('[data-testid="task-create-assignees-retry"]') as HTMLButtonElement;
    expect(retryBtn).not.toBeNull();
    retryBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="task-create-assignees-error"]')).toBeNull();
    openAssigneePicker();
    expect(fixture.nativeElement.querySelector('[data-testid="task-create-person-5"]')).not.toBeNull();
  });

  it('دکمه «تلاش دوباره» در خطای پیش‌نمایش پیام، پیش‌نمایش را دوباره بارگذاری می‌کند', async () => {
    tasksServiceMock.messagePreview.mockRejectedValueOnce(new Error('خطای موقت'));
    await render({ fromMessage: '55' });

    expect(fixture.nativeElement.querySelector('[data-testid="task-create-preview-error"]')).not.toBeNull();

    const retryBtn = fixture.nativeElement.querySelector('[data-testid="task-create-preview-retry"]') as HTMLButtonElement;
    expect(retryBtn).not.toBeNull();
    retryBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="task-create-preview-error"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="task-create-preview-sender"]')?.textContent).toContain('مهدی حسینی');
  });

  it('چیپ سریع مهلت تاریخ را تنظیم و با کلیک دوم پاک می‌کند و ظاهر ساعت را تغییر می‌دهد', async () => {
    await render();

    const dueTimeEl = fixture.nativeElement.querySelector('[data-testid="task-create-due-time"]') as HTMLInputElement;
    expect(dueTimeEl.className).toContain('bg-surface-muted');
    expect(dueTimeEl.className).not.toContain('opacity-');
    expect(fixture.componentInstance.form.controls.dueDate.value).toBeNull();

    const todayBtn = fixture.nativeElement.querySelector('[data-testid="task-create-due-preset-today"]') as HTMLButtonElement;
    todayBtn.click();
    fixture.detectChanges();

    expect(fixture.componentInstance.form.controls.dueDate.value).toBeTruthy();
    expect(dueTimeEl.className).not.toContain('bg-surface-muted');

    todayBtn.click();
    fixture.detectChanges();

    expect(fixture.componentInstance.form.controls.dueDate.value).toBeNull();
    expect(dueTimeEl.className).toContain('bg-surface-muted');
    expect(dueTimeEl.className).not.toContain('opacity-');
  });

  it('کلیدهای جهت‌دار اولویت را بین عادی و فوری جابه‌جا می‌کنند', async () => {
    await render();

    const normalBtn = fixture.nativeElement.querySelector('[data-testid="task-create-priority-normal"]') as HTMLButtonElement;
    expect(fixture.componentInstance.form.controls.priority.value).toBe('normal');

    normalBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.form.controls.priority.value).toBe('urgent');

    const urgentBtn = fixture.nativeElement.querySelector('[data-testid="task-create-priority-urgent"]') as HTMLButtonElement;
    urgentBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.form.controls.priority.value).toBe('normal');
  });

  it('دکمه «برای خودم» دوحالته است و کلیک روی سطر «نیاز به تأیید من» یا سوئیچ فقط یک بار تغییر می‌دهد', async () => {
    await render();

    const forMeBtn = fixture.nativeElement.querySelector('[data-testid="task-create-for-me"]') as HTMLButtonElement;
    expect(forMeBtn.getAttribute('aria-pressed')).toBe('false');

    forMeBtn.click();
    fixture.detectChanges();
    expect(forMeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(fixture.componentInstance.selectedAssignees.length).toBe(1);

    forMeBtn.click();
    fixture.detectChanges();
    expect(forMeBtn.getAttribute('aria-pressed')).toBe('false');
    expect(fixture.componentInstance.selectedAssignees.length).toBe(0);

    expect(fixture.componentInstance.form.controls.needsApproval.value).toBe(true);
    const approvalRow = fixture.nativeElement.querySelector('[data-testid="task-create-needs-approval-row"]') as HTMLElement;
    approvalRow.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.form.controls.needsApproval.value).toBe(false);

    const switchBtn = fixture.nativeElement.querySelector('[data-testid="task-create-needs-approval"] button[role="switch"]') as HTMLButtonElement;
    switchBtn.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.form.controls.needsApproval.value).toBe(true);
  });

  it('در حالت تک‌شرکت، برچسب ساده به‌جای منوی بازشو نمایش داده می‌شود', async () => {
    companies$.next([{ id: 1, code: 'A', name: 'شرکت الف', is_active: true }]);
    await render();

    expect(fixture.nativeElement.querySelector('[data-testid="task-create-company"]')).toBeNull();
    const singleEl = fixture.nativeElement.querySelector('[data-testid="task-create-company-single"]') as HTMLElement;
    expect(singleEl).not.toBeNull();
    expect(singleEl.textContent).toContain('شرکت الف');
  });

  it('دکمه‌های لغو و ثبت در نوار چسبان بالا هستند و ترتیب شرکت ← عنوان ← مسئول انجام ← کادر یکپارچهٔ توضیح و رسانه برقرار است', async () => {
    await render();

    const header = fixture.nativeElement.querySelector('app-command-center') as HTMLElement;
    const cancelBtn = header.querySelector('[data-testid="task-create-cancel"]');
    const submitBtn = header.querySelector('[data-testid="task-create-submit"]');
    expect(cancelBtn).not.toBeNull();
    expect(submitBtn).not.toBeNull();

    const companyEl = fixture.nativeElement.querySelector('[data-testid="task-create-company"]') as HTMLElement;
    const titleEl = fixture.nativeElement.querySelector('[data-testid="task-create-title"]') as HTMLElement;
    const assigneeEl = fixture.nativeElement.querySelector('[data-testid="task-create-assignee-search"]') as HTMLElement;
    const composerEl = fixture.nativeElement.querySelector('[data-testid="task-create-composer"]') as HTMLElement;

    expect(companyEl.compareDocumentPosition(titleEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(titleEl.compareDocumentPosition(assigneeEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(assigneeEl.compareDocumentPosition(composerEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(composerEl.querySelector('[data-testid="task-create-description"]')).not.toBeNull();
    expect(composerEl.querySelector('[data-testid="task-create-voice"]')).not.toBeNull();
    expect(composerEl.querySelector('[data-testid="task-create-file-upload"]')).not.toBeNull();
  });

  it('فهرست همکاران در ابتدا بسته است و با فوکوس، Escape و کلیک بیرون باز و بسته می‌شود', async () => {
    await render();

    expect(fixture.nativeElement.querySelector('[data-testid="task-create-assignee-list"]')).toBeNull();

    openAssigneePicker();
    expect(fixture.nativeElement.querySelector('[data-testid="task-create-assignee-list"]')).not.toBeNull();

    const searchEl = fixture.nativeElement.querySelector('[data-testid="task-create-assignee-search"]') as HTMLInputElement;
    searchEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="task-create-assignee-list"]')).toBeNull();

    const toggleBtn = fixture.nativeElement.querySelector('[data-testid="task-create-assignee-toggle"]') as HTMLButtonElement;
    toggleBtn.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="task-create-assignee-list"]')).not.toBeNull();

    document.body.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="task-create-assignee-list"]')).toBeNull();
  });

  it('دکمه با عنوان کوتاه «خودم» درون باکس یکپارچهٔ جستجوی مسئولان قرار دارد و آکاردئون تنظیمات موبایل کار می‌کند', async () => {
    await render();

    const box = fixture.nativeElement.querySelector('[data-testid="task-create-assignee-box"]') as HTMLElement;
    expect(box).not.toBeNull();
    expect(box.querySelector('[data-testid="task-create-assignee-search"]')).not.toBeNull();
    const forMeBtn = box.querySelector('[data-testid="task-create-for-me"]') as HTMLButtonElement;
    expect(forMeBtn).not.toBeNull();
    expect(forMeBtn.textContent?.trim()).toBe('خودم');

    const settingsToggle = fixture.nativeElement.querySelector('[data-testid="task-create-mobile-settings-toggle"]') as HTMLButtonElement;
    const settingsBody = fixture.nativeElement.querySelector('[data-testid="task-create-settings-body"]') as HTMLElement;
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(settingsBody.className).toContain('hidden');

    settingsToggle.click();
    fixture.detectChanges();
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(settingsBody.className).not.toContain('hidden lg:flex');
  });

  it('دکمه «دوربین» فقط در موبایل (md:hidden) در کادر نوشتن است و تصویر گرفته‌شده را پیوست می‌کند', async () => {
    await render();

    const composerEl = fixture.nativeElement.querySelector('[data-testid="task-create-composer"]') as HTMLElement;
    const cameraLabel = composerEl.querySelector('[data-testid="task-create-file-upload"] input[capture]')?.closest('label') as HTMLLabelElement;
    expect(cameraLabel).not.toBeNull();
    expect(cameraLabel.className).toContain('md:hidden');
    const uploadCmp = fixture.debugElement.query(By.directive(FileUploadComponent)).componentInstance as FileUploadComponent;
    expect(uploadCmp.camera).toBe(true);
    expect(uploadCmp.maxSizeMB).toBe(10);
    expect(uploadCmp.denseMobile).toBe(true);
    const denseVoice = fixture.debugElement.query(By.directive(VoiceRecorderComponent))?.componentInstance as VoiceRecorderComponent | undefined;
    expect(denseVoice?.denseMobile()).toBe(true);

    const cameraInput = cameraLabel.querySelector('input[type="file"]') as HTMLInputElement;
    const photo = new File(['img'], 'receipt.jpg', { type: 'image/jpeg' });
    Object.defineProperty(cameraInput, 'files', { value: [photo], configurable: true });
    cameraInput.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(fixture.componentInstance.attachedFiles).toEqual([photo]);
    const filesList = fixture.nativeElement.querySelector('[data-testid="task-create-files-list"]') as HTMLElement;
    expect(filesList?.textContent).toContain('receipt.jpg');

    const voiceFile = new File(['audio'], 'voice-4s.webm', { type: 'audio/webm' });
    const voiceCmp = fixture.debugElement.query(By.directive(VoiceRecorderComponent)).componentInstance as VoiceRecorderComponent;
    voiceCmp.recorded.emit(voiceFile);
    fixture.detectChanges();

    const voiceEl = composerEl.querySelector('[data-testid="task-create-voice"]') as HTMLElement;
    const uploadEl = composerEl.querySelector('[data-testid="task-create-file-upload"]') as HTMLElement;
    expect(voiceEl.className).toContain('order-1');
    expect(filesList.className).toContain('order-1');
    expect(voiceEl.compareDocumentPosition(uploadEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(filesList.compareDocumentPosition(uploadEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(filesList.compareDocumentPosition(cameraLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
