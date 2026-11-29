import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ViewChild,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  TASK_EVENT_LABELS,
  TASK_MESSAGES,
  TaskAction,
  TaskAssignment,
  TaskDetail,
  TaskEvent,
  TaskFile,
  TaskPendingAction,
  parseTaskHttpError,
} from '../../../../../core/models/tasks.model';
import { saveBlob } from '../../../../../core/platform/file-output';
import { OfflineSyncService } from '../../../../../core/services/offline-sync.service';
import { TasksService } from '../../../../../core/services/tasks.service';
import { toShamsiDay } from '../../../../../core/utils/date-utils';
import { faNumber } from '../../../../../core/utils/fa-number';
import { formatFileSizeFa } from '../../../../../core/utils/file-size';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { ActionTone } from '../../../../../shared/components/action-button/action-catalog';
import { ActionIconKey } from '../../../../../shared/icons/semantic-icons';
import { DateInputComponent } from '../../../../../shared/components/date-input/date-input.component';
import { FileUploadComponent } from '../../../../../shared/components/file-upload/file-upload.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { VoicePlayerComponent } from '../../../../../shared/components/voice-player/voice-player.component';
import { VoiceRecorderComponent } from '../../../../../shared/components/voice-recorder/voice-recorder.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { pickedDateTime } from '../../communications/chat-drawer/chat-reminder-presets';
import {
  formatFaCount,
  isVoiceTaskFile,
  stateBadgeClass,
  stateLabel,
  taskActionLabel,
} from './task-thread.helpers';

const MAX_FILES = 10;
const MAX_TEXT_LENGTH = 4000;

export interface TimelineEventVm {
  event: TaskEvent;
  showRoundSeparator: boolean;
  roundLabel: string;
  kindLabel: string;
  voiceFiles: TaskFile[];
  otherFiles: TaskFile[];
}

interface ActionButtonStyle {
  appAction: ActionIconKey;
  icon?: string;
  tone?: ActionTone;
}

const ACTION_STYLES: Record<TaskAction, ActionButtonStyle> = {
  start: { appAction: 'confirm', icon: 'play', tone: 'indigo' },
  submit: { appAction: 'approve', tone: 'primary' },
  approve: { appAction: 'approve', tone: 'emerald' },
  return: { appAction: 'return', tone: 'amber' },
  ask: { appAction: 'send', icon: 'help-circle', tone: 'indigo' },
  answer: { appAction: 'send', tone: 'indigo' },
  comment: { appAction: 'send', icon: 'message-square', tone: 'slate' },
  decline: { appAction: 'reject', tone: 'rose' },
  cancel: { appAction: 'delete', tone: 'rose' },
  set_due: { appAction: 'edit', icon: 'calendar', tone: 'slate' },
};

/**
 * کامپوننت مشترک خط زمان و اقدامات یک مسئول کار (رشتهٔ گفت‌وگو، ضبط صدا، پیوست و دکمه‌های وضعیت).
 */
@Component({
  selector: 'app-task-thread',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    ActionButtonComponent,
    DateInputComponent,
    FileUploadComponent,
    VoicePlayerComponent,
    VoiceRecorderComponent,
    SvgIconDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './task-thread.html',
})
export class TaskThreadComponent {
  readonly task = input.required<TaskDetail>();
  readonly assignment = input.required<TaskAssignment>();
  readonly changed = output<TaskDetail>();

  private readonly tasksService = inject(TasksService);
  private readonly sync = inject(OfflineSyncService, { optional: true });
  private readonly toast = inject(ToastService, { optional: true });
  private readonly destroyRef = inject(DestroyRef);

  @ViewChild(VoiceRecorderComponent) voiceRecorder?: VoiceRecorderComponent;

  readonly maxFiles = MAX_FILES;
  readonly textCtrl = new FormControl<string>('', { nonNullable: true });
  readonly dueDateCtrl = new FormControl<string | null>(null);
  readonly dueTimeCtrl = new FormControl<string>('17:00', { nonNullable: true });

  readonly voiceFile = signal<File | null>(null);
  readonly attachedFiles = signal<File[]>([]);
  readonly fileLimitHint = signal<string>('');
  readonly submitting = signal<boolean>(false);
  readonly dueEditing = signal<boolean>(false);
  readonly dueError = signal<string>('');
  readonly actionError = signal<string>('');
  readonly conflictMessage = signal<string>('');
  readonly pendingActions = signal<TaskPendingAction[]>([]);
  readonly downloadingFileId = signal<number | null>(null);

  private readonly voiceLoaders = new Map<string, () => Promise<Blob>>();
  private pendingLoadSeq = 0;

  readonly hasPendingStateAction = computed(() =>
    this.pendingActions().some((p) => p.action !== 'comment')
  );

  readonly timelineEvents = computed<TimelineEventVm[]>(() => {
    const raw = this.assignment().events ?? [];
    const sorted = [...raw].sort((a, b) => {
      const ta = Date.parse(a.created_at);
      const tb = Date.parse(b.created_at);
      if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
      return a.id - b.id;
    });
    return sorted.map((ev, index) => {
      const prev = index > 0 ? sorted[index - 1] : null;
      const showRoundSeparator =
        (prev !== null && ev.round !== prev.round) || (prev === null && ev.round > 1);
      const files = ev.files ?? [];
      return {
        event: ev,
        showRoundSeparator,
        roundLabel: `دور ${faNumber(ev.round)}`,
        kindLabel: ev.kind_fa || TASK_EVENT_LABELS[ev.kind] || ev.kind,
        voiceFiles: files.filter((f) => isVoiceTaskFile(f)),
        otherFiles: files.filter((f) => !isVoiceTaskFile(f)),
      };
    });
  });

  readonly showComposer = computed(() => {
    const asg = this.assignment();
    return asg.is_open && (asg.actions?.length ?? 0) > 0;
  });

  constructor() {
    effect(() => {
      const tId = this.task().id;
      const aId = this.assignment().id;
      untracked(() => {
        void this.refreshPendingActions(tId, aId);
      });
    });

    if (this.sync?.syncOutcome$) {
      this.sync.syncOutcome$
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((outcome) => {
          if ('synced' in outcome && outcome.synced > 0) {
            void this.refreshPendingActions(this.task().id, this.assignment().id);
          }
        });
    }
  }

  async refreshPendingActions(taskId: number, assignmentId: number): Promise<void> {
    const seq = ++this.pendingLoadSeq;
    try {
      const all = await this.tasksService.pendingActions(taskId);
      if (seq !== this.pendingLoadSeq) return;
      const filtered = (Array.isArray(all) ? all : []).filter(
        (p) => p.assignmentId === assignmentId
      );
      this.pendingActions.set(filtered);
    } catch {
      if (seq === this.pendingLoadSeq) {
        this.pendingActions.set([]);
      }
    }
  }

  voiceLoader(file: TaskFile): () => Promise<Blob> {
    const key = `${file.id}|${file.download_url}`;
    let fn = this.voiceLoaders.get(key);
    if (!fn) {
      fn = () => this.tasksService.downloadAttachment(file.download_url);
      this.voiceLoaders.set(key, fn);
    }
    return fn;
  }

  actionLabel(action: TaskAction): string {
    return taskActionLabel(action, this.task(), this.assignment());
  }

  actionStyle(action: TaskAction): ActionButtonStyle {
    return ACTION_STYLES[action] || { appAction: 'confirm', tone: 'slate' };
  }

  isActionDisabled(action: TaskAction): boolean {
    if (this.submitting()) return true;
    if (action !== 'comment' && this.hasPendingStateAction()) return true;
    return false;
  }

  actionHint(action: TaskAction): string {
    if (action !== 'comment' && this.hasPendingStateAction()) {
      return 'اقدام قبلی در صف ارسال است؛ تا ارسال آن تغییر وضعیت غیرفعال است.';
    }
    return this.actionLabel(action);
  }

  stateClass(): string {
    return stateBadgeClass(this.assignment().state);
  }

  stateText(): string {
    return stateLabel(this.assignment());
  }

  formatCount(n: number): string {
    return formatFaCount(n);
  }

  formatFileSize(bytes: number): string {
    return formatFileSizeFa(bytes);
  }

  formatPendingDue(dueAt: string | null): string {
    if (!dueAt) return '';
    return toShamsiDay(dueAt) || dueAt;
  }

  onVoiceRecorded(file: File): void {
    this.voiceFile.set(file);
    this.actionError.set('');
  }

  onVoiceCleared(): void {
    this.voiceFile.set(null);
  }

  onFilesSelected(files: File[]): void {
    if (!files?.length) return;
    this.fileLimitHint.set('');
    this.actionError.set('');
    const current = this.attachedFiles();
    const remaining = MAX_FILES - current.length;
    if (remaining <= 0) {
      this.fileLimitHint.set(`حداکثر ${faNumber(MAX_FILES)} فایل می‌توان پیوست کرد.`);
      return;
    }
    const accepted = files.slice(0, remaining);
    if (files.length > remaining) {
      this.fileLimitHint.set(
        `حداکثر ${faNumber(MAX_FILES)} فایل مجاز است؛ فایل‌های اضافی کنار گذاشته شدند.`
      );
    }
    this.attachedFiles.set([...current, ...accepted]);
  }

  removeAttachedFile(index: number): void {
    this.attachedFiles.set(this.attachedFiles().filter((_, i) => i !== index));
    this.fileLimitHint.set('');
  }

  onActionClick(action: TaskAction): void {
    if (action === 'set_due') {
      this.dueError.set('');
      this.actionError.set('');
      this.dueEditing.set(!this.dueEditing());
      return;
    }
    void this.submitAction(action);
  }

  cancelDueEdit(): void {
    this.dueEditing.set(false);
    this.dueError.set('');
  }

  async saveDueEdit(): Promise<void> {
    if (this.submitting() || this.hasPendingStateAction()) return;
    this.dueError.set('');
    this.actionError.set('');
    if (this.dueDateCtrl.errors?.['dateInvalid'] || !this.dueDateCtrl.value) {
      this.dueError.set('تاریخ مهلت را درست وارد کنید.');
      return;
    }
    const picked = pickedDateTime(this.dueDateCtrl.value, (this.dueTimeCtrl.value || '17:00').trim());
    if (!picked) {
      this.dueError.set('تاریخ و ساعت مهلت را درست وارد کنید.');
      return;
    }
    if (picked.getTime() <= Date.now()) {
      this.dueError.set('مهلت باید در آینده باشد');
      return;
    }
    await this.submitAction('set_due', picked);
  }

  async submitAction(action: TaskAction, dueAt?: Date): Promise<void> {
    if (this.isActionDisabled(action)) return;

    this.actionError.set('');
    this.conflictMessage.set('');

    const text = this.textCtrl.value.trim();
    const voice = this.voiceFile() ?? this.voiceRecorder?.takeNow() ?? null;
    const files = this.attachedFiles();

    if (text.length > MAX_TEXT_LENGTH) {
      this.actionError.set(TASK_MESSAGES.textTooLong);
      return;
    }
    if ((action === 'return' || action === 'ask' || action === 'answer') && !text && !voice) {
      this.actionError.set(TASK_MESSAGES.textOrVoiceRequired);
      return;
    }
    if (action === 'decline' && !text) {
      this.actionError.set(TASK_MESSAGES.declineReasonRequired);
      return;
    }
    if (action === 'comment' && !text && !voice && files.length === 0) {
      this.actionError.set('متن یا فایل را وارد کنید');
      return;
    }

    const t = this.task();
    const asg = this.assignment();
    const revision = action === 'comment' ? undefined : asg.revision;

    this.submitting.set(true);
    try {
      const outcome = await this.tasksService.act(t.id, asg.id, {
        action,
        revision,
        text: text || undefined,
        due_at: dueAt ?? undefined,
        voice: voice ?? undefined,
        files: files.length ? files : undefined,
        taskTitle: t.title,
      });

      if (outcome.status === 'done') {
        this.clearComposer();
        this.dueEditing.set(false);
        this.dueDateCtrl.setValue(null);
        this.toast?.success(`${this.actionLabel(action)} ثبت شد.`);
        this.changed.emit(outcome.data);
        await this.refreshPendingActions(t.id, asg.id);
      } else if (outcome.status === 'queued') {
        this.clearComposer();
        this.dueEditing.set(false);
        this.toast?.info(TASK_MESSAGES.queuedToast);
        await this.refreshPendingActions(t.id, asg.id);
      } else if (outcome.status === 'conflict') {
        this.conflictMessage.set(outcome.message || TASK_MESSAGES.conflict);
        try {
          const fresh = await this.tasksService.get(t.id);
          this.changed.emit(fresh);
        } catch {
          // خطای بارگذاری دوباره نباید پیام تعارض را پاک کند
        }
      } else {
        this.actionError.set(outcome.message || 'اقدام انجام نشد.');
      }
    } catch (err: any) {
      const parsed = parseTaskHttpError(err?.status ?? 0, err, 'اقدام انجام نشد.');
      this.actionError.set(parsed.message);
    } finally {
      this.submitting.set(false);
    }
  }

  async downloadFile(file: TaskFile): Promise<void> {
    if (this.downloadingFileId() === file.id) return;
    this.downloadingFileId.set(file.id);
    try {
      const blob = await this.tasksService.downloadAttachment(file.download_url);
      await saveBlob(blob, file.name);
    } catch (err: any) {
      const parsed = parseTaskHttpError(err?.status ?? 0, err, 'دریافت فایل انجام نشد.');
      this.toast?.error(parsed.message);
    } finally {
      if (this.downloadingFileId() === file.id) {
        this.downloadingFileId.set(null);
      }
    }
  }

  private clearComposer(): void {
    this.textCtrl.setValue('');
    this.voiceFile.set(null);
    this.attachedFiles.set([]);
    this.fileLimitHint.set('');
    this.voiceRecorder?.clear();
  }
}
