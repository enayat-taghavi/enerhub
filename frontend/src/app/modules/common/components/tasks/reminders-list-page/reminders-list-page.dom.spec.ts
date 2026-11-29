// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { BehaviorSubject, Subject } from 'rxjs';

import { RemindersListPageComponent } from './reminders-list-page';
import {
  REMINDER_RECURRENCE_LABELS,
  TaskPendingReminder,
  TaskReminder,
} from '../../../../../core/models/tasks.model';
import { CommunicationService } from '../../../../../core/services/communication.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { ConnectionState, NetworkStatusService } from '../../../../../core/services/network-status.service';
import { OfflineSyncService } from '../../../../../core/services/offline-sync.service';
import { TaskRemindersService } from '../../../../../core/services/task-reminders.service';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function makeReminder(overrides: Partial<TaskReminder> = {}): TaskReminder {
  return {
    id: 10,
    title: 'تماس با تأمین‌کننده',
    note: 'پیگیری پیش‌فاکتور',
    remind_at: '2026-11-25T09:30:00+03:30',
    remind_at_shamsi: '۱۴۰۵/۰۹/۰۴ ۰۹:۳۰',
    recurrence: 'none',
    recurrence_fa: 'بدون تکرار',
    recurrence_until: null,
    is_open: true,
    sent_at: null,
    task_id: null,
    task_title: '',
    message_id: null,
    conversation_id: null,
    message_text: '',
    sender_name: '',
    created_at: '2026-11-18T10:00:00+03:30',
    ...overrides,
  };
}

describe('RemindersListPageComponent (DOM)', () => {
  let fixture: ComponentFixture<RemindersListPageComponent>;
  let queryParams$: BehaviorSubject<Record<string, any>>;
  let online$: BehaviorSubject<ConnectionState>;
  let remindersServiceMock: {
    list: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    pendingReminders: ReturnType<typeof vi.fn>;
  };
  let confirmMock: { open: ReturnType<typeof vi.fn> };
  let toastMock: { success: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  let routerMock: { navigate: ReturnType<typeof vi.fn>; url: string };

  async function render(initialQuery: Record<string, any> = {}): Promise<void> {
    queryParams$.next(initialQuery);
    fixture = TestBed.createComponent(RemindersListPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    queryParams$ = new BehaviorSubject<Record<string, any>>({});
    online$ = new BehaviorSubject<ConnectionState>('online');

    remindersServiceMock = {
      list: vi.fn().mockResolvedValue([]),
      cancel: vi.fn().mockResolvedValue({ status: 'done', data: undefined }),
      pendingReminders: vi.fn().mockResolvedValue([]),
    };
    confirmMock = {
      open: vi.fn().mockResolvedValue(true),
    };
    toastMock = {
      success: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
    };
    routerMock = {
      navigate: vi.fn().mockResolvedValue(true),
      url: '/app/tasks/reminders',
    };

    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue({
      get isOnline() {
        return online$.value === 'online';
      },
      state$: online$,
    } as any);

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [RemindersListPageComponent],
      providers: [
        { provide: TaskRemindersService, useValue: remindersServiceMock },
        { provide: ActivatedRoute, useValue: { queryParams: queryParams$.asObservable() } },
        { provide: Router, useValue: routerMock },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: vi.fn() } },
        { provide: OfflineSyncService, useValue: { syncOutcome$: new Subject<any>() } },
        { provide: ConfirmDialogService, useValue: confirmMock },
        { provide: ToastService, useValue: toastMock },
        { provide: CommunicationService, useValue: { isChatDrawerOpen: { set: vi.fn() }, openConversationFromNotification: vi.fn() } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    fixture?.destroy();
    vi.restoreAllMocks();
  });

  it('تب‌های «پیش‌رو» و «گذشته» فهرست را بر اساس وضعیت دریافت می‌کنند', async () => {
    await render();

    expect(remindersServiceMock.list).toHaveBeenCalledWith('open');
    const tabs = Array.from(fixture.nativeElement.querySelectorAll('[role="tab"]')) as HTMLElement[];
    const tabTexts = tabs.map((t) => t.textContent || '');
    expect(tabTexts.some((t) => t.includes('پیش‌رو'))).toBe(true);
    expect(tabTexts.some((t) => t.includes('گذشته'))).toBe(true);

    const sentTab = fixture.nativeElement.querySelector('#reminders-tab-sent') as HTMLButtonElement;
    sentTab.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(remindersServiceMock.list).toHaveBeenCalledWith('sent');
    expect(routerMock.navigate).toHaveBeenCalledWith([], expect.objectContaining({
      queryParams: { status: 'sent' },
      queryParamsHandling: 'merge',
    }));
  });

  it('لغو یادآوری ابتدا تأیید می‌خواهد و فقط پس از تأیید سرویس را صدا می‌زند', async () => {
    const row = makeReminder({ id: 42, title: 'ارسال گزارش' });
    remindersServiceMock.list.mockResolvedValue([row]);
    await render();

    confirmMock.open.mockResolvedValueOnce(false);
    const cancelBtn = fixture.nativeElement.querySelector('[data-testid="reminders-cancel-btn"]') as HTMLButtonElement;
    cancelBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(confirmMock.open).toHaveBeenCalledTimes(1);
    expect(remindersServiceMock.cancel).not.toHaveBeenCalled();

    confirmMock.open.mockResolvedValueOnce(true);
    cancelBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(confirmMock.open).toHaveBeenCalledTimes(2);
    expect(remindersServiceMock.cancel).toHaveBeenCalledWith(42, 'ارسال گزارش');
    expect(fixture.nativeElement.querySelectorAll('[data-testid="reminders-row"]').length).toBe(0);
  });

  it('وقتی یادآوری نباشد حالت خالی نمایش داده می‌شود', async () => {
    remindersServiceMock.list.mockResolvedValue([]);
    await render();

    const emptyEl = fixture.nativeElement.querySelector('[data-testid="reminders-empty"]') as HTMLElement;
    expect(emptyEl).not.toBeNull();
    expect(emptyEl.textContent).toContain('یادآوری پیش‌رویی نیست');
  });

  it('برچسب تکرار از REMINDER_RECURRENCE_LABELS، زمان شمسی و پیوند کار نمایش داده می‌شوند', async () => {
    const recurring = makeReminder({
      id: 77,
      title: 'بازبینی هفتگی',
      recurrence: 'weekly',
      recurrence_fa: REMINDER_RECURRENCE_LABELS.weekly,
      remind_at_shamsi: '۱۴۰۵/۰۹/۰۵ ۰۸:۰۰',
      task_id: 99,
      task_title: 'کار نمونه',
    });
    remindersServiceMock.list.mockResolvedValue([recurring]);
    await render();

    const badge = fixture.nativeElement.querySelector('[data-testid="reminders-recurrence-badge"]') as HTMLElement;
    expect(badge).not.toBeNull();
    expect(badge.textContent).toContain(REMINDER_RECURRENCE_LABELS.weekly);

    const timeEl = fixture.nativeElement.querySelector('[data-testid="reminders-row-time"]') as HTMLElement;
    expect(timeEl.textContent).toContain('۱۴۰۵/۰۹/۰۵ ۰۸:۰۰');

    const taskBtn = fixture.nativeElement.querySelector('[data-testid="reminders-task-link"]') as HTMLButtonElement;
    expect(taskBtn.textContent).toContain('کار نمونه');
    taskBtn.click();
    expect(routerMock.navigate).toHaveBeenCalledWith(['/app/tasks', 99]);
  });

  it('درخواست در صف ارسال نشان «در صف ارسال» می‌گیرد', async () => {
    const pending: TaskPendingReminder = {
      entitySyncId: 'reminder-1-create',
      method: 'POST',
      reminderId: null,
      title: 'یادآوری آفلاین',
      note: '',
      remindAt: '2026-11-26T10:00:00+03:30',
      recurrence: 'daily',
      createdAt: 1700000000000,
      labelFa: 'یادآوری: یادآوری آفلاین',
    };
    remindersServiceMock.pendingReminders.mockResolvedValue([pending]);
    await render();

    const pendingRow = fixture.nativeElement.querySelector('[data-testid="reminders-pending-row"]') as HTMLElement;
    expect(pendingRow).not.toBeNull();
    expect(pendingRow.textContent).toContain('یادآوری آفلاین');
    expect(pendingRow.textContent).toContain('در صف ارسال');
  });
});
