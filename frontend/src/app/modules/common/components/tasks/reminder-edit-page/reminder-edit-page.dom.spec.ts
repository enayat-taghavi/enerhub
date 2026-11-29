// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ActivatedRoute, ParamMap, Router, convertToParamMap } from '@angular/router';
import { BehaviorSubject } from 'rxjs';

import { ReminderEditPageComponent } from './reminder-edit-page';
import { TaskMessagePreview, TaskReminder } from '../../../../../core/models/tasks.model';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { ConnectionState, NetworkStatusService } from '../../../../../core/services/network-status.service';
import { TaskRemindersService } from '../../../../../core/services/task-reminders.service';
import { TasksService } from '../../../../../core/services/tasks.service';
import { toGregorianDay } from '../../../../../core/utils/date-utils';
import { ToastService } from '../../../../../shared/components/toast/toast.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('ReminderEditPageComponent (DOM)', () => {
  let fixture: ComponentFixture<ReminderEditPageComponent>;
  let component: ReminderEditPageComponent;
  let paramMap$: BehaviorSubject<ParamMap>;
  let queryParams$: BehaviorSubject<Record<string, any>>;
  let online$: BehaviorSubject<ConnectionState>;
  let remindersServiceMock: {
    list: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  let tasksServiceMock: {
    messagePreview: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
  };
  let routerMock: { navigate: ReturnType<typeof vi.fn>; url: string };
  let toastMock: { success: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

  async function render(
    params: Record<string, string> = {},
    query: Record<string, any> = {}
  ): Promise<void> {
    paramMap$.next(convertToParamMap(params));
    queryParams$.next(query);
    fixture = TestBed.createComponent(ReminderEditPageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    paramMap$ = new BehaviorSubject<ParamMap>(convertToParamMap({}));
    queryParams$ = new BehaviorSubject<Record<string, any>>({});
    online$ = new BehaviorSubject<ConnectionState>('online');

    remindersServiceMock = {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ status: 'done', data: { id: 1 } }),
      update: vi.fn().mockResolvedValue({ status: 'done', data: { id: 1 } }),
    };
    tasksServiceMock = {
      messagePreview: vi.fn().mockResolvedValue({
        message_id: 55,
        conversation_id: 9,
        text: 'لطفاً فردا چک شود',
        sender_name: 'حسین کریمی',
        sent_at: '2026-11-18T10:00:00Z',
        files: [],
      } satisfies TaskMessagePreview),
      get: vi.fn().mockResolvedValue({ id: 10, title: 'کار تست' }),
    };
    routerMock = {
      navigate: vi.fn().mockResolvedValue(true),
      url: '/app/tasks/reminders/new',
    };
    toastMock = {
      success: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
    };

    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue({
      get isOnline() {
        return online$.value === 'online';
      },
      state$: online$,
    } as any);

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [ReminderEditPageComponent],
      providers: [
        { provide: TaskRemindersService, useValue: remindersServiceMock },
        { provide: TasksService, useValue: tasksServiceMock },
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
      ],
    }).compileComponents();
  });

  afterEach(() => {
    fixture?.destroy();
    vi.restoreAllMocks();
  });

  it('انتخاب یکی از زمان‌های آماده، تاریخ و ساعت یادآوری را تنظیم می‌کند', async () => {
    await render();

    const preset = component.presets[0];
    const presetBtn = fixture.nativeElement.querySelector(
      `[data-testid="reminder-preset-${preset.key}"]`
    ) as HTMLButtonElement;
    expect(presetBtn).not.toBeNull();

    presetBtn.click();
    fixture.detectChanges();

    const expectedDate = toGregorianDay(preset.at);
    const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
    const expectedTime = `${pad(preset.at.getHours())}:${pad(preset.at.getMinutes())}`;

    expect(component.form.controls.remindDate.value).toBe(expectedDate);
    expect(component.form.controls.remindTime.value).toBe(expectedTime);
  });

  it('فیلد «تا تاریخ» فقط هنگام انتخاب تکرار نمایش داده می‌شود', async () => {
    await render();

    expect(fixture.nativeElement.querySelector('[data-testid="reminder-edit-until-field"]')).toBeNull();

    const select = fixture.nativeElement.querySelector('[data-testid="reminder-edit-recurrence"]') as HTMLSelectElement;
    select.value = 'weekly';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const untilField = fixture.nativeElement.querySelector('[data-testid="reminder-edit-until-field"]') as HTMLElement;
    expect(untilField).not.toBeNull();
    expect(untilField.textContent).toContain('تا تاریخ');

    select.value = 'none';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="reminder-edit-until-field"]')).toBeNull();
  });

  it('یادآوری مستقل بدون عنوان و یادداشت مسدود می‌شود و پیام خطا نشان می‌دهد', async () => {
    await render();

    const presetBtn = fixture.nativeElement.querySelector('[data-testid="reminder-preset-plus20m"]') as HTMLButtonElement;
    presetBtn.click();
    fixture.detectChanges();

    const submitBtn = fixture.nativeElement.querySelector('[data-testid="reminder-edit-submit"]') as HTMLButtonElement;
    submitBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const errEl = fixture.nativeElement.querySelector('[data-testid="reminder-edit-content-error"]') as HTMLElement;
    expect(errEl).not.toBeNull();
    expect(errEl.textContent).toContain('عنوان یا یادداشت لازم است');
    expect(remindersServiceMock.create).not.toHaveBeenCalled();
  });

  it('در حالت ویرایش (:id) یادآوری موجود در فرم بارگذاری می‌شود', async () => {
    const future = new Date(Date.now() + 2 * 86_400_000);
    future.setHours(14, 45, 0, 0);
    const existing: TaskReminder = {
      id: 15,
      title: 'یادآوری قبلی',
      note: 'متن یادداشت قبلی',
      remind_at: future.toISOString(),
      remind_at_shamsi: '۱۴۰۵/۰۹/۰۶ ۱۴:۴۵',
      recurrence: 'daily',
      recurrence_fa: 'هر روز',
      recurrence_until: '2026-12-30',
      is_open: true,
      sent_at: null,
      task_id: null,
      task_title: '',
      message_id: null,
      conversation_id: null,
      message_text: '',
      sender_name: '',
      created_at: '2026-11-18T10:00:00Z',
    };
    remindersServiceMock.list.mockResolvedValue([existing]);

    await render({ id: '15' });

    expect(remindersServiceMock.list).toHaveBeenCalledWith('all');
    expect(component.form.controls.title.value).toBe('یادآوری قبلی');
    expect(component.form.controls.note.value).toBe('متن یادداشت قبلی');
    expect(component.form.controls.remindDate.value).toBe(toGregorianDay(future));
    expect(component.form.controls.remindTime.value).toBe('14:45');
    expect(component.form.controls.recurrence.value).toBe('daily');
    expect(component.form.controls.recurrenceUntil.value).toBe('2026-12-30');
    expect(fixture.nativeElement.querySelector('[data-testid="reminder-edit-until-field"]')).not.toBeNull();
  });

  it('پارامتر fromMessage پیش‌نمایش پیام را می‌آورد و پیوند را در ثبت می‌فرستد', async () => {
    await render({}, { fromMessage: '55' });

    expect(tasksServiceMock.messagePreview).toHaveBeenCalledWith('55');
    const previewBox = fixture.nativeElement.querySelector('[data-testid="reminder-edit-message-preview"]') as HTMLElement;
    expect(previewBox).not.toBeNull();
    expect(previewBox.textContent).toContain('از پیام حسین کریمی');
    expect(previewBox.textContent).toContain('لطفاً فردا چک شود');

    const presetBtn = fixture.nativeElement.querySelector('[data-testid="reminder-preset-plus20m"]') as HTMLButtonElement;
    presetBtn.click();
    const submitBtn = fixture.nativeElement.querySelector('[data-testid="reminder-edit-submit"]') as HTMLButtonElement;
    submitBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(remindersServiceMock.create).toHaveBeenCalledWith(expect.objectContaining({
      message_id: '55',
      task_id: null,
    }));
  });
});
