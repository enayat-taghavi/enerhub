import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, HostListener, OnDestroy, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  REMINDER_RECURRENCE_LABELS,
  ReminderRecurrence,
  TASK_MESSAGES,
  TaskMessagePreview,
  TaskReminder,
} from '../../../../../core/models/tasks.model';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';
import { TaskRemindersService } from '../../../../../core/services/task-reminders.service';
import { TasksService } from '../../../../../core/services/tasks.service';
import { AuthService } from '../../../../../core/auth/auth.service';
import { toGregorianDay } from '../../../../../core/utils/date-utils';
import { FormDraft } from '../../../../../core/utils/form-draft';
import { DraftRestoredBarComponent } from '../../../../../shared/components/draft-restored-bar/draft-restored-bar.component';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { CommandCenterComponent } from '../../../../../shared/components/command-center/command-center.component';
import { DateInputComponent } from '../../../../../shared/components/date-input/date-input.component';
import { LoadingSkeletonComponent } from '../../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { ReminderPreset, pickedDateTime, reminderPresets } from '../../communications/chat-drawer/chat-reminder-presets';

interface ReminderDraft {
  title: string;
  note: string;
  remindDate: string | null;
  remindTime: string;
  recurrence: ReminderRecurrence;
  recurrenceUntil: string | null;
}

const RECURRENCE_ORDER: readonly ReminderRecurrence[] = ['none', 'daily', 'weekly', 'monthly'];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatTimeInput(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * صفحهٔ ساخت و ویرایش یادآوری (مسیرهای `reminders/new` و `reminders/:id`).
 */
@Component({
  selector: 'app-reminder-edit-page',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    CommandCenterComponent,
    ActionButtonComponent,
    DateInputComponent,
    LoadingSkeletonComponent,
    SvgIconDirective,
    DraftRestoredBarComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reminder-edit-page.html',
})
export class ReminderEditPageComponent implements OnInit, OnDestroy {
  private readonly remindersService = inject(TaskRemindersService);
  private readonly tasksService = inject(TasksService, { optional: true });
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly navHistory = inject(NavigationHistoryService, { optional: true });
  private readonly toast = inject(ToastService, { optional: true });
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly auth = inject(AuthService);

  readonly recurrenceOptions = RECURRENCE_ORDER.map((value) => ({
    value,
    label: REMINDER_RECURRENCE_LABELS[value],
  }));

  readonly form = new FormGroup({
    title: new FormControl<string>('', { nonNullable: true }),
    note: new FormControl<string>('', { nonNullable: true }),
    remindDate: new FormControl<string | null>(null),
    remindTime: new FormControl<string>('09:00', { nonNullable: true }),
    recurrence: new FormControl<ReminderRecurrence>('none', { nonNullable: true }),
    recurrenceUntil: new FormControl<string | null>(null),
  });

  /** پیش‌نویس فرم: متن‌های ثبت‌نشده با رفتن به صفحهٔ دیگر یا بستن برنامه می‌مانند */
  readonly draft = new FormDraft<ReminderDraft>({
    form: 'reminder-edit',
    recordId: () => this.reminderId,
    userId: () => this.auth.user()?.id,
    snapshot: () => this.form.getRawValue(),
    apply: (v) => {
      this.form.patchValue(v, { emitEvent: false });
      this.selectedPreset = null;
      this.cdr.markForCheck();
    },
    reset: () => this.resetDraftForm(),
  });

  presets: ReminderPreset[] = reminderPresets(new Date());
  selectedPreset: ReminderPreset['key'] | null = null;

  reminderId: number | null = null;
  existingReminder: TaskReminder | null = null;

  fromMessageId: string | null = null;
  messagePreview: TaskMessagePreview | null = null;
  previewLoading = false;
  previewError = '';

  linkedTaskId: number | null = null;
  linkedTaskTitle = '';

  loading = false;
  loadError = '';
  isOnline = true;
  submitting = false;

  contentError = '';
  remindError = '';
  untilError = '';
  errorMessage = '';
  queuedMessage = '';

  private loadSeq = 0;
  private previewSeq = 0;

  get isEditMode(): boolean {
    return this.reminderId !== null;
  }

  get isRepeating(): boolean {
    return this.form.controls.recurrence.value !== 'none';
  }

  private get isStandalone(): boolean {
    return (
      !this.fromMessageId &&
      !this.linkedTaskId &&
      !this.existingReminder?.message_id &&
      !this.existingReminder?.task_id
    );
  }

  @HostListener('input')
  @HostListener('change')
  @HostListener('click')
  onDraftActivity(): void {
    this.draft.touch();
  }

  ngOnDestroy(): void {
    this.draft.destroy();
  }

  /** «پاک کن»: فرم به حالت اول (رکورد ویرایشی از سرور، یا فرم خالی) برمی‌گردد */
  private resetDraftForm(): void {
    if (this.reminderId !== null) {
      void this.loadExisting(this.reminderId);
      return;
    }
    this.form.reset(
      { title: '', note: '', remindDate: null, remindTime: '09:00', recurrence: 'none', recurrenceUntil: null },
      { emitEvent: false },
    );
    this.selectedPreset = null;
    this.cdr.markForCheck();
    this.draft.start();
  }

  ngOnInit(): void {
    const network = NetworkStatusService.getInstance();
    this.isOnline = network.isOnline;
    network.state$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((state) => {
        this.isOnline = state === 'online';
        this.cdr.markForCheck();
      });

    this.form.controls.recurrence.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((rec) => {
        if (rec === 'none') {
          this.form.controls.recurrenceUntil.setValue(null, { emitEvent: false });
          this.untilError = '';
        }
        this.cdr.markForCheck();
      });

    this.form.controls.remindDate.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.selectedPreset = null;
        this.remindError = '';
      });

    this.form.controls.remindTime.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.selectedPreset = null;
        this.remindError = '';
      });

    this.route.paramMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const rawId = params.get('id');
        const parsedId = rawId && /^\d+$/.test(rawId) ? Number(rawId) : null;
        if (parsedId !== this.reminderId) {
          this.reminderId = parsedId;
          if (parsedId !== null) {
            void this.loadExisting(parsedId);
          } else {
            this.existingReminder = null;
            this.loading = false;
            this.loadError = '';
            this.cdr.markForCheck();
            this.draft.start();
          }
        }
      });

    this.route.queryParams
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const rawMsg = params['fromMessage'];
        const nextMsgId =
          rawMsg !== undefined && rawMsg !== null && String(rawMsg).trim() !== ''
            ? String(rawMsg).trim()
            : null;
        if (nextMsgId !== this.fromMessageId) {
          this.fromMessageId = nextMsgId;
          if (nextMsgId) {
            void this.loadMessagePreview(nextMsgId);
          } else {
            this.messagePreview = null;
            this.previewError = '';
            this.previewLoading = false;
          }
        }

        const rawTask = params['task'];
        const nextTaskId =
          rawTask !== undefined && rawTask !== null && /^\d+$/.test(String(rawTask).trim())
            ? Number(String(rawTask).trim())
            : null;
        if (nextTaskId !== this.linkedTaskId) {
          this.linkedTaskId = nextTaskId;
          this.linkedTaskTitle = '';
          if (nextTaskId !== null) {
            void this.loadTaskTitle(nextTaskId);
          }
        }
        this.cdr.markForCheck();
      });
  }

  applyPreset(preset: ReminderPreset): void {
    const dt = preset.at;
    const gDate = toGregorianDay(dt);
    const time = formatTimeInput(dt);
    this.form.controls.remindDate.setValue(gDate || null, { emitEvent: false });
    this.form.controls.remindTime.setValue(time, { emitEvent: false });
    this.selectedPreset = preset.key;
    this.remindError = '';
    this.cdr.markForCheck();
  }

  private async loadExisting(id: number): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.loadError = '';
    this.cdr.markForCheck();

    try {
      const list = await this.remindersService.list('all');
      if (seq !== this.loadSeq) return;
      const found = Array.isArray(list) ? list.find((r) => r.id === id) ?? null : null;
      if (!found) {
        this.existingReminder = null;
        this.loadError = 'یادآوری یافت نشد';
        return;
      }
      this.existingReminder = found;
      const dt = found.remind_at ? new Date(found.remind_at) : null;
      const validDt = dt && !isNaN(dt.getTime()) ? dt : null;
      this.form.patchValue(
        {
          title: found.title || '',
          note: found.note || '',
          remindDate: validDt ? toGregorianDay(validDt) || null : null,
          remindTime: validDt ? formatTimeInput(validDt) : '09:00',
          recurrence: found.recurrence || 'none',
          recurrenceUntil: found.recurrence_until || null,
        },
        { emitEvent: false }
      );
      this.selectedPreset = null;
      if (found.is_open) this.draft.start();
    } catch (err: any) {
      if (seq !== this.loadSeq) return;
      const detail = err?.error?.error || err?.error?.detail || err?.message;
      this.loadError = typeof detail === 'string' && detail ? detail : 'دریافت اطلاعات یادآوری انجام نشد.';
    } finally {
      if (seq === this.loadSeq) {
        this.loading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private async loadMessagePreview(messageId: string): Promise<void> {
    if (!this.tasksService) return;
    const seq = ++this.previewSeq;
    this.previewLoading = true;
    this.previewError = '';
    this.messagePreview = null;
    this.cdr.markForCheck();
    try {
      const preview = await this.tasksService.messagePreview(messageId);
      if (seq !== this.previewSeq) return;
      this.messagePreview = preview;
      this.previewError = '';
    } catch (err: any) {
      if (seq !== this.previewSeq) return;
      this.messagePreview = null;
      const detail = err?.error?.error || err?.error?.detail || err?.message;
      this.previewError = typeof detail === 'string' && detail ? detail : 'بارگذاری پیش‌نمایش پیام انجام نشد.';
    } finally {
      if (seq === this.previewSeq) {
        this.previewLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private async loadTaskTitle(taskId: number): Promise<void> {
    if (!this.tasksService?.get) return;
    try {
      const detail = await this.tasksService.get(taskId);
      if (this.linkedTaskId === taskId && detail?.title) {
        this.linkedTaskTitle = detail.title;
        this.cdr.markForCheck();
      }
    } catch {
      // نبود دسترسی/آفلاین: شناسهٔ کار نمایش داده می‌شود
    }
  }

  async submit(): Promise<void> {
    if (this.submitting) return;
    if (this.isEditMode && this.existingReminder && !this.existingReminder.is_open) return;

    this.contentError = '';
    this.remindError = '';
    this.untilError = '';
    this.errorMessage = '';
    this.queuedMessage = '';

    const title = this.form.controls.title.value.trim();
    const note = this.form.controls.note.value.trim();
    const recurrence = this.form.controls.recurrence.value;
    const recurrenceUntil = recurrence === 'none' ? null : this.form.controls.recurrenceUntil.value || null;

    let hasError = false;

    if (this.isStandalone && !title && !note) {
      this.contentError = 'عنوان یا یادداشت لازم است';
      hasError = true;
    }

    let remindAt: Date | null = null;
    if (this.form.controls.remindDate.errors?.['dateInvalid']) {
      this.remindError = 'تاریخ یادآوری نادرست است.';
      hasError = true;
    } else {
      remindAt = pickedDateTime(this.form.controls.remindDate.value, this.form.controls.remindTime.value);
      if (!remindAt) {
        this.remindError = 'زمان یادآوری را انتخاب کنید.';
        hasError = true;
      } else if (remindAt.getTime() <= Date.now()) {
        this.remindError = 'زمان یادآوری باید در آینده باشد.';
        hasError = true;
      }
    }

    if (recurrence !== 'none' && this.form.controls.recurrenceUntil.errors?.['dateInvalid']) {
      this.untilError = 'تاریخ پایان تکرار نادرست است.';
      hasError = true;
    }

    if (hasError || !remindAt) {
      this.cdr.markForCheck();
      return;
    }

    this.submitting = true;
    this.cdr.markForCheck();

    try {
      const outcome = this.isEditMode && this.reminderId !== null
        ? await this.remindersService.update(
            this.reminderId,
            {
              title,
              note,
              remind_at: remindAt,
              recurrence,
              recurrence_until: recurrenceUntil,
            },
            title || note
          )
        : await this.remindersService.create({
            title,
            note,
            remind_at: remindAt,
            recurrence,
            recurrence_until: recurrenceUntil,
            message_id: this.fromMessageId,
            task_id: this.linkedTaskId,
          });

      if (outcome.status === 'done') {
        this.draft.finish();
        this.toast?.success('یادآوری ثبت شد.');
        void this.router.navigate(['/app/tasks/reminders']);
      } else if (outcome.status === 'queued') {
        this.draft.finish();
        this.queuedMessage = TASK_MESSAGES.queuedToast;
        this.toast?.info(TASK_MESSAGES.queuedToast);
        void this.router.navigate(['/app/tasks/reminders']);
      } else {
        this.errorMessage = outcome.message || 'ثبت یادآوری انجام نشد.';
      }
    } catch (err: any) {
      const detail = err?.error?.error || err?.error?.detail || err?.message;
      this.errorMessage = typeof detail === 'string' && detail ? detail : 'ثبت یادآوری انجام نشد.';
    } finally {
      this.submitting = false;
      this.cdr.markForCheck();
    }
  }

  goBack(): void {
    if (this.navHistory?.canGoBack()) {
      this.navHistory.back();
    } else {
      void this.router.navigate(['/app/tasks/reminders']);
    }
  }
}
