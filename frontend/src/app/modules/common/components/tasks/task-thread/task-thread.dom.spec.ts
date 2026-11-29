// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { By } from '@angular/platform-browser';
import { Subject } from 'rxjs';

import { TaskThreadComponent } from './task-thread';
import {
  TASK_MESSAGES,
  TaskAssignment,
  TaskDetail,
  TaskEvent,
  TaskPendingAction,
} from '../../../../../core/models/tasks.model';
import { AuthService } from '../../../../../core/auth/auth.service';
import { OfflineSyncService } from '../../../../../core/services/offline-sync.service';
import { TasksService } from '../../../../../core/services/tasks.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { VoiceRecorderComponent } from '../../../../../shared/components/voice-recorder/voice-recorder.component';
import { VoicePlayerComponent } from '../../../../../shared/components/voice-player/voice-player.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function makeEvent(overrides: Partial<TaskEvent> = {}): TaskEvent {
  return {
    id: 1,
    kind: 'started',
    kind_fa: 'شروع',
    actor: { id: 5, name: 'سارا محمدی' },
    on_behalf_of: null,
    text: '',
    round: 1,
    created_at: '2026-11-19T08:00:00Z',
    created_at_shamsi: '۱۴۰۵/۰۸/۲۸ ۱۱:۳۰',
    files: [],
    ...overrides,
  };
}

function makeAssignment(overrides: Partial<TaskAssignment> = {}): TaskAssignment {
  return {
    id: 11,
    assignee: { id: 5, name: 'سارا محمدی' },
    state: 'open',
    state_fa: 'باز',
    holder: 'assignee',
    round: 1,
    revision: 3,
    is_open: true,
    waiting_me: true,
    due_at: null,
    due_at_shamsi: '',
    started_at: null,
    submitted_at: null,
    closed_at: null,
    actions: ['start', 'submit', 'ask', 'comment', 'decline'],
    events: [],
    ...overrides,
  };
}

function makeTask(asg: TaskAssignment, overrides: Partial<TaskDetail> = {}): TaskDetail {
  return {
    id: 42,
    title: 'بررسی اسناد انبار',
    priority: 'normal',
    source: 'menu',
    company: { id: 1, name: 'شرکت الف' },
    section: null,
    created_by: { id: 2, name: 'علی رضایی' },
    is_creator: false,
    is_closed: false,
    due_at: null,
    due_at_shamsi: '',
    created_at: '2026-11-19T07:00:00Z',
    created_at_shamsi: '۱۴۰۵/۰۸/۲۸ ۱۰:۳۰',
    closed_at: null,
    waiting_me: true,
    my_assignment: asg,
    assignments_summary: { total: 1, open: 1, waiting_me: 1 },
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
    assignments: [asg],
    task_actions: [],
    ...overrides,
  };
}

describe('TaskThreadComponent (DOM)', () => {
  let fixture: ComponentFixture<TaskThreadComponent>;
  let tasksServiceMock: any;
  let syncOutcome$: Subject<any>;
  let toastMock: any;

  async function render(task: TaskDetail, assignment: TaskAssignment): Promise<void> {
    fixture = TestBed.createComponent(TaskThreadComponent);
    fixture.componentRef.setInput('task', task);
    fixture.componentRef.setInput('assignment', assignment);
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    syncOutcome$ = new Subject<any>();
    tasksServiceMock = {
      act: vi.fn(),
      get: vi.fn(),
      pendingActions: vi.fn().mockResolvedValue([]),
      downloadAttachment: vi.fn().mockResolvedValue(new Blob(['data'])),
    };
    toastMock = {
      success: vi.fn(),
      info: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
    };

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [TaskThreadComponent],
      providers: [
        { provide: TasksService, useValue: tasksServiceMock },
        { provide: OfflineSyncService, useValue: { syncOutcome$ } },
        { provide: ToastService, useValue: toastMock },
        { provide: AuthService, useValue: { user: () => ({ id: 5, name: 'سارا محمدی' }) } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('فقط دکمه‌های اقدام فهرست actions سرور را نمایش می‌دهد', async () => {
    const asg = makeAssignment({ actions: ['start', 'comment'] });
    await render(makeTask(asg), asg);

    const buttons = Array.from(
      fixture.nativeElement.querySelectorAll('[data-testid^="task-action-"]')
    ) as HTMLButtonElement[];
    expect(buttons.map((b) => b.getAttribute('data-testid'))).toEqual([
      'task-action-start',
      'task-action-comment',
    ]);
    expect(fixture.nativeElement.querySelector('[data-testid="task-action-submit"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="task-action-approve"]')).toBeNull();
  });

  it('وقتی کار نیاز به تأیید ندارد برچسب دکمهٔ تحویل «انجام شد» است', async () => {
    const asg = makeAssignment({ actions: ['submit', 'comment'] });
    await render(makeTask(asg, { needs_approval: false }), asg);

    const submitBtn = fixture.nativeElement.querySelector('[data-testid="task-action-submit"]') as HTMLButtonElement;
    expect(submitBtn).not.toBeNull();
    expect(submitBtn.textContent).toContain('انجام شد');
    expect(submitBtn.textContent).not.toContain('تحویل');

    const asg2 = makeAssignment({ actions: ['submit'] });
    await render(makeTask(asg2, { needs_approval: true }), asg2);
    const submitBtnApproval = fixture.nativeElement.querySelector('[data-testid="task-action-submit"]') as HTMLButtonElement;
    expect(submitBtnApproval.textContent).toContain('تحویل');
  });

  it('برگشت، پرسش و پاسخ بدون متن و صدا ارسال نمی‌شوند و با صدا ارسال می‌شوند', async () => {
    const asg = makeAssignment({ actions: ['return', 'ask', 'answer'] });
    const updatedTask = makeTask(asg);
    tasksServiceMock.act.mockResolvedValue({ status: 'done', data: updatedTask });
    await render(makeTask(asg), asg);

    for (const act of ['return', 'ask', 'answer'] as const) {
      const btn = fixture.nativeElement.querySelector(`[data-testid="task-action-${act}"]`) as HTMLButtonElement;
      btn.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(tasksServiceMock.act).not.toHaveBeenCalled();
      const errEl = fixture.nativeElement.querySelector('[data-testid="task-thread-error"]') as HTMLElement;
      expect(errEl.textContent).toContain(TASK_MESSAGES.textOrVoiceRequired);
    }

    const voiceFile = new File(['audio'], 'voice-3s.webm', { type: 'audio/webm' });
    const voiceCmp = fixture.debugElement.query(By.directive(VoiceRecorderComponent)).componentInstance as VoiceRecorderComponent;
    voiceCmp.recorded.emit(voiceFile);
    fixture.detectChanges();

    const askBtn = fixture.nativeElement.querySelector('[data-testid="task-action-ask"]') as HTMLButtonElement;
    askBtn.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(tasksServiceMock.act).toHaveBeenCalledTimes(1);
    expect(tasksServiceMock.act).toHaveBeenCalledWith(42, 11, expect.objectContaining({
      action: 'ask',
      voice: voiceFile,
    }));
  });

  it('نمی‌توانم بدون متن ارسال نمی‌شود و پیام «دلیل را بنویسید» نمایش می‌دهد', async () => {
    const asg = makeAssignment({ actions: ['decline'] });
    await render(makeTask(asg), asg);

    const voiceFile = new File(['audio'], 'voice-2s.webm', { type: 'audio/webm' });
    const voiceCmp = fixture.debugElement.query(By.directive(VoiceRecorderComponent)).componentInstance as VoiceRecorderComponent;
    voiceCmp.recorded.emit(voiceFile);
    fixture.detectChanges();

    const declineBtn = fixture.nativeElement.querySelector('[data-testid="task-action-decline"]') as HTMLButtonElement;
    declineBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(tasksServiceMock.act).not.toHaveBeenCalled();
    const errEl = fixture.nativeElement.querySelector('[data-testid="task-thread-error"]') as HTMLElement;
    expect(errEl.textContent).toContain(TASK_MESSAGES.declineReasonRequired);
  });

  it('اقدام‌های وضعیت مقدار revision را می‌فرستند و یادداشت بدون revision فرستاده می‌شود', async () => {
    const asg = makeAssignment({ revision: 7, actions: ['start', 'comment'] });
    const task = makeTask(asg);
    tasksServiceMock.act.mockResolvedValue({ status: 'done', data: task });
    await render(task, asg);

    const startBtn = fixture.nativeElement.querySelector('[data-testid="task-action-start"]') as HTMLButtonElement;
    startBtn.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(tasksServiceMock.act).toHaveBeenCalledWith(42, 11, expect.objectContaining({
      action: 'start',
      revision: 7,
    }));

    tasksServiceMock.act.mockClear();
    const textarea = fixture.nativeElement.querySelector('[data-testid="task-thread-textarea"]') as HTMLTextAreaElement;
    textarea.value = 'یادداشت جدید';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const commentBtn = fixture.nativeElement.querySelector('[data-testid="task-action-comment"]') as HTMLButtonElement;
    commentBtn.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(tasksServiceMock.act).toHaveBeenCalledWith(42, 11, expect.objectContaining({
      action: 'comment',
      revision: undefined,
      text: 'یادداشت جدید',
    }));
  });

  it('در خطای ۴۰۹ تعارض متن سرور نمایش داده می‌شود و کار دوباره بارگذاری می‌شود', async () => {
    const asg = makeAssignment({ revision: 2, actions: ['submit'] });
    const initialTask = makeTask(asg);
    const freshAsg = makeAssignment({ revision: 3, state: 'in_progress', state_fa: 'در حال انجام', actions: ['submit'] });
    const freshTask = makeTask(freshAsg);

    tasksServiceMock.act.mockResolvedValue({ status: 'conflict', message: TASK_MESSAGES.conflict });
    tasksServiceMock.get.mockResolvedValue(freshTask);

    await render(initialTask, asg);
    const changedSpy = vi.fn();
    fixture.componentInstance.changed.subscribe(changedSpy);

    const submitBtn = fixture.nativeElement.querySelector('[data-testid="task-action-submit"]') as HTMLButtonElement;
    submitBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    const conflictEl = fixture.nativeElement.querySelector('[data-testid="task-thread-conflict"]') as HTMLElement;
    expect(conflictEl).not.toBeNull();
    expect(conflictEl.textContent).toContain(TASK_MESSAGES.conflict);
    expect(tasksServiceMock.get).toHaveBeenCalledWith(42);
    expect(changedSpy).toHaveBeenCalledWith(freshTask);
  });

  it('اقدام در صف ارسال در انتهای خط زمان با «در صف ارسال» نمایش داده می‌شود و دکمه‌های وضعیت را غیرفعال می‌کند ولی یادداشت فعال می‌ماند', async () => {
    const asg = makeAssignment({ actions: ['submit', 'comment', 'decline'] });
    const queuedAction: TaskPendingAction = {
      entitySyncId: 'task-42-a11-r3-submit',
      taskId: 42,
      assignmentId: 11,
      action: 'submit',
      text: 'انجام شد در حالت آفلاین',
      dueAt: null,
      createdAt: 1700000000000,
      labelFa: 'تحویل کار',
      fileCount: 0,
    };
    tasksServiceMock.act.mockResolvedValue({ status: 'queued', entitySyncId: queuedAction.entitySyncId });
    tasksServiceMock.pendingActions
      .mockResolvedValueOnce([])
      .mockResolvedValue([queuedAction]);

    await render(makeTask(asg), asg);

    const submitBtn = fixture.nativeElement.querySelector('[data-testid="task-action-submit"]') as HTMLButtonElement;
    submitBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    const pendingEl = fixture.nativeElement.querySelector('[data-testid="task-thread-pending-action"]') as HTMLElement;
    expect(pendingEl).not.toBeNull();
    expect(pendingEl.textContent).toContain('در صف ارسال');
    expect(pendingEl.textContent).toContain('انجام شد در حالت آفلاین');

    const submitAfter = fixture.nativeElement.querySelector('[data-testid="task-action-submit"]') as HTMLButtonElement;
    const declineAfter = fixture.nativeElement.querySelector('[data-testid="task-action-decline"]') as HTMLButtonElement;
    const commentAfter = fixture.nativeElement.querySelector('[data-testid="task-action-comment"]') as HTMLButtonElement;
    expect(submitAfter.disabled).toBe(true);
    expect(declineAfter.disabled).toBe(true);
    expect(commentAfter.disabled).toBe(false);
  });

  it('هنگام تغییر دور جداکنندهٔ «دور <n>» نمایش داده می‌شود', async () => {
    const asg = makeAssignment({
      round: 2,
      events: [
        makeEvent({ id: 1, kind: 'submitted', kind_fa: 'تحویل', round: 1, created_at: '2026-11-19T08:00:00Z' }),
        makeEvent({ id: 2, kind: 'returned', kind_fa: 'برگشت', round: 2, text: 'اصلاح شود', created_at: '2026-11-19T09:00:00Z' }),
      ],
    });
    await render(makeTask(asg), asg);

    const seps = fixture.nativeElement.querySelectorAll('[data-testid="task-round-separator"]');
    expect(seps.length).toBe(1);
    expect(seps[0].textContent).toContain('دور ۲');
  });

  it('برچسب جانشین «به جانشینی از <نام>» برای رویداد جانشین نمایش داده می‌شود', async () => {
    const asg = makeAssignment({
      events: [
        makeEvent({
          id: 1,
          kind: 'approved',
          kind_fa: 'تأیید',
          actor: { id: 9, name: 'رضا کریمی' },
          on_behalf_of: { id: 2, name: 'علی رضایی' },
          round: 1,
        }),
      ],
    });
    await render(makeTask(asg), asg);

    const subEl = fixture.nativeElement.querySelector('[data-testid="task-event-substitute"]') as HTMLElement;
    expect(subEl).not.toBeNull();
    expect(subEl.textContent).toContain('به جانشینی از علی رضایی');
  });

  it('برای هر فایل صوتی در رویداد یک پخش‌کنندهٔ app-voice-player رندر می‌شود', async () => {
    const asg = makeAssignment({
      events: [
        makeEvent({
          id: 1,
          kind: 'comment',
          kind_fa: 'یادداشت',
          round: 1,
          files: [
            {
              id: 101,
              kind: 'voice',
              name: 'voice-1.webm',
              size: 1200,
              content_type: 'audio/webm',
              duration_seconds: 5,
              download_url: '/api/attachments/101/download/',
            },
            {
              id: 102,
              kind: 'voice',
              name: 'voice-2.webm',
              size: 2400,
              content_type: 'audio/webm',
              duration_seconds: 8,
              download_url: '/api/attachments/102/download/',
            },
            {
              id: 103,
              kind: 'file',
              name: 'sheet.pdf',
              size: 4096,
              content_type: 'application/pdf',
              duration_seconds: null,
              download_url: '/api/attachments/103/download/',
            },
          ],
        }),
      ],
    });
    await render(makeTask(asg), asg);

    const players = fixture.debugElement.queryAll(By.directive(VoicePlayerComponent));
    expect(players.length).toBe(2);
    const fileButtons = fixture.nativeElement.querySelectorAll('[data-testid="task-event-file-download"]');
    expect(fileButtons.length).toBe(1);
    expect(fileButtons[0].textContent).toContain('sheet.pdf');
  });

  it('تغییر مهلت با app-date-input انجام می‌شود و تاریخ و revision را می‌فرستد', async () => {
    const asg = makeAssignment({ revision: 4, actions: ['set_due', 'comment'] });
    const task = makeTask(asg);
    tasksServiceMock.act.mockResolvedValue({ status: 'done', data: task });
    await render(task, asg);

    const setDueBtn = fixture.nativeElement.querySelector('[data-testid="task-action-set_due"]') as HTMLButtonElement;
    setDueBtn.click();
    fixture.detectChanges();

    const dateInput = fixture.nativeElement.querySelector('[data-testid="task-thread-due-date"] input') as HTMLInputElement;
    expect(dateInput).not.toBeNull();
    dateInput.value = '1499/01/01';
    dateInput.dispatchEvent(new Event('input'));

    const timeInput = fixture.nativeElement.querySelector('[data-testid="task-thread-due-time"]') as HTMLInputElement;
    timeInput.value = '16:00';
    timeInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const saveBtn = fixture.nativeElement.querySelector('[data-testid="task-thread-due-save"]') as HTMLButtonElement;
    saveBtn.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(tasksServiceMock.act).toHaveBeenCalledWith(42, 11, expect.objectContaining({
      action: 'set_due',
      revision: 4,
      due_at: expect.any(Date),
    }));
  });
});
