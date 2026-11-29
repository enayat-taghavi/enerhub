import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  TASK_MESSAGES,
  TASK_PRIORITY_LABELS,
  TaskAssignment,
  TaskDetail,
  TaskFile,
  TaskMessageFile,
  TaskPendingAction,
  parseTaskHttpError,
} from '../../../../../core/models/tasks.model';
import { saveBlob } from '../../../../../core/platform/file-output';
import { CommunicationService, openChatFromNotification } from '../../../../../core/services/communication.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';
import { OfflineSyncService } from '../../../../../core/services/offline-sync.service';
import { TasksService } from '../../../../../core/services/tasks.service';
import { formatFileSizeFa } from '../../../../../core/utils/file-size';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { CommandCenterComponent } from '../../../../../shared/components/command-center/command-center.component';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { DateInputComponent } from '../../../../../shared/components/date-input/date-input.component';
import { LoadingSkeletonComponent } from '../../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { VoicePlayerComponent } from '../../../../../shared/components/voice-player/voice-player.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { pickedDateTime } from '../../communications/chat-drawer/chat-reminder-presets';
import { TaskThreadComponent } from '../task-thread/task-thread';
import {
  formatFaCount,
  holderLabel,
  isDueOverdue,
  isVoiceTaskFile,
  stateBadgeClass,
  stateLabel,
  taskActionLabel,
} from '../task-thread/task-thread.helpers';

/**
 * صفحهٔ جزئیات کار: سرصفحه، پیام مبدأ، توضیح و فایل‌های ساخت، فهرست مسئولان (برای سازنده)،
 * اقدام‌های سطح کار («لغو کار» و «تغییر مهلت») و رشتهٔ مستقیم در حالت تک‌مسئول.
 */
@Component({
  selector: 'app-task-detail-page',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    CommandCenterComponent,
    ActionButtonComponent,
    DateInputComponent,
    LoadingSkeletonComponent,
    VoicePlayerComponent,
    TaskThreadComponent,
    SvgIconDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './task-detail-page.html',
})
export class TaskDetailPageComponent implements OnInit {
  private readonly tasksService = inject(TasksService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly navHistory = inject(NavigationHistoryService, { optional: true });
  private readonly sync = inject(OfflineSyncService, { optional: true });
  private readonly comm = inject(CommunicationService, { optional: true });
  private readonly confirm = inject(ConfirmDialogService);
  private readonly toast = inject(ToastService, { optional: true });
  private readonly destroyRef = inject(DestroyRef);

  readonly TASK_PRIORITY_LABELS = TASK_PRIORITY_LABELS;

  readonly taskId = signal<number | null>(null);
  readonly task = signal<TaskDetail | null>(null);
  readonly loading = signal<boolean>(true);
  readonly notFound = signal<boolean>(false);
  readonly errorMessage = signal<string>('');
  readonly actionError = signal<string>('');
  readonly isOnline = signal<boolean>(true);
  readonly taskBusy = signal<boolean>(false);
  readonly dueEditing = signal<boolean>(false);
  readonly dueError = signal<string>('');
  readonly pendingTaskActions = signal<TaskPendingAction[]>([]);
  readonly downloadingId = signal<string | null>(null);

  readonly dueDateCtrl = new FormControl<string | null>(null);
  readonly dueTimeCtrl = new FormControl<string>('17:00', { nonNullable: true });

  private readonly voiceLoaders = new Map<string, () => Promise<Blob>>();
  private loadSeq = 0;

  readonly createdEvent = computed(() => {
    const t = this.task();
    return t?.events?.find((e) => e.kind === 'created') ?? null;
  });

  readonly descriptionText = computed(() => {
    const t = this.task();
    if (!t) return '';
    return (t.description || this.createdEvent()?.text || '').trim();
  });

  readonly createdVoiceFiles = computed(() => {
    const files = this.createdEvent()?.files ?? [];
    return files.filter((f) => isVoiceTaskFile(f));
  });

  readonly createdOtherFiles = computed(() => {
    const files = this.createdEvent()?.files ?? [];
    return files.filter((f) => !isVoiceTaskFile(f));
  });

  readonly hasSourceMessage = computed(() => {
    const t = this.task();
    if (!t) return false;
    // کسی که عضو گفتگو نیست متن و فایل پیام را از سرور نمی‌گیرد؛ جعبهٔ خالی هم نمی‌بیند
    return Boolean(t.can_open_message || t.message_text || t.sender_name || t.message_files?.length);
  });

  readonly canCancelTask = computed(() =>
    Boolean(this.task()?.task_actions?.includes('cancel'))
  );

  readonly canSetDueTask = computed(() =>
    Boolean(this.task()?.task_actions?.includes('set_due'))
  );

  readonly singleAssignment = computed<TaskAssignment | null>(() => {
    const list = this.task()?.assignments ?? [];
    return list.length === 1 ? list[0] : null;
  });

  ngOnInit(): void {
    const network = NetworkStatusService.getInstance();
    this.isOnline.set(network.isOnline);
    network.state$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((state) => {
        this.isOnline.set(state === 'online');
      });

    this.tasksService.events$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev: any) => {
        const id = this.taskId();
        if (!id) return;
        const docId = ev?.doc_id !== undefined ? Number(ev.doc_id) : null;
        if (docId === null || docId === id) {
          void this.load(id, true);
        }
      });

    if (this.sync?.syncOutcome$) {
      this.sync.syncOutcome$
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((outcome) => {
          const id = this.taskId();
          if (id && 'synced' in outcome && outcome.synced > 0) {
            void this.load(id, true);
          }
        });
    }

    this.route.paramMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const raw = params.get('id');
        const id = raw ? Number(raw) : NaN;
        if (!Number.isInteger(id) || id <= 0) {
          this.taskId.set(null);
          this.task.set(null);
          this.loading.set(false);
          this.notFound.set(true);
          this.errorMessage.set('');
          return;
        }
        this.taskId.set(id);
        void this.load(id);
      });
  }

  async load(id: number, silent = false): Promise<void> {
    const seq = ++this.loadSeq;
    if (!silent) {
      this.loading.set(true);
      this.errorMessage.set('');
      this.notFound.set(false);
    }

    const [detailRes, pendingRes] = await Promise.allSettled([
      this.tasksService.get(id),
      this.tasksService.pendingActions(id),
    ]);

    if (seq !== this.loadSeq) return;

    if (pendingRes.status === 'fulfilled') {
      const list = Array.isArray(pendingRes.value) ? pendingRes.value : [];
      this.pendingTaskActions.set(list.filter((p) => p.assignmentId === null));
    }

    if (detailRes.status === 'fulfilled') {
      this.task.set(detailRes.value);
      this.notFound.set(false);
      this.errorMessage.set('');
    } else {
      const err: any = detailRes.reason;
      const status = typeof err?.status === 'number' ? err.status : 0;
      if (status === 404) {
        this.task.set(null);
        this.notFound.set(true);
        this.errorMessage.set('');
      } else {
        const parsed = parseTaskHttpError(status, err, 'دریافت جزئیات کار انجام نشد.');
        this.errorMessage.set(parsed.message);
        if (!silent) {
          this.task.set(null);
        }
      }
    }

    if (seq === this.loadSeq) {
      this.loading.set(false);
    }
  }

  refresh(): void {
    const id = this.taskId();
    if (id) void this.load(id);
  }

  onTaskChanged(updated: TaskDetail): void {
    this.task.set(updated);
    this.actionError.set('');
    const id = updated?.id ?? this.taskId();
    if (id) {
      void this.refreshPendingTaskActions(id);
    }
  }

  private async refreshPendingTaskActions(id: number): Promise<void> {
    try {
      const list = await this.tasksService.pendingActions(id);
      this.pendingTaskActions.set(
        (Array.isArray(list) ? list : []).filter((p) => p.assignmentId === null)
      );
    } catch {
      // بی‌صدا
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

  openMessage(t: TaskDetail): void {
    if (!t.can_open_message) return;
    openChatFromNotification(this.comm, {
      notification_type: 'chat_message',
      conversation_id: t.conversation_id,
      message_id: t.message_id,
    });
  }

  openThread(asg: TaskAssignment): void {
    const t = this.task();
    if (!t) return;
    void this.router.navigate(['/app/tasks', t.id, 'thread', asg.id]);
  }

  toggleDueEdit(): void {
    this.dueError.set('');
    this.actionError.set('');
    this.dueEditing.set(!this.dueEditing());
  }

  cancelDueEdit(): void {
    this.dueEditing.set(false);
    this.dueError.set('');
  }

  async saveDueEdit(): Promise<void> {
    const t = this.task();
    if (!t || this.taskBusy()) return;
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

    this.taskBusy.set(true);
    try {
      const outcome = await this.tasksService.taskAct(t.id, {
        action: 'set_due',
        due_at: picked,
        taskTitle: t.title,
      });
      if (outcome.status === 'done') {
        this.task.set(outcome.data);
        this.dueEditing.set(false);
        this.dueDateCtrl.setValue(null);
        this.toast?.success('مهلت کار تغییر کرد.');
      } else if (outcome.status === 'queued') {
        this.dueEditing.set(false);
        this.toast?.info(TASK_MESSAGES.queuedToast);
        await this.refreshPendingTaskActions(t.id);
      } else if (outcome.status === 'conflict') {
        this.actionError.set(outcome.message || TASK_MESSAGES.conflict);
        await this.load(t.id, true);
      } else {
        this.actionError.set(outcome.message || 'تغییر مهلت انجام نشد.');
      }
    } catch (err: any) {
      const parsed = parseTaskHttpError(err?.status ?? 0, err, 'تغییر مهلت انجام نشد.');
      this.actionError.set(parsed.message);
    } finally {
      this.taskBusy.set(false);
    }
  }

  async cancelTask(): Promise<void> {
    const t = this.task();
    if (!t || this.taskBusy()) return;
    this.actionError.set('');

    const confirmed = await this.confirm.open({
      title: 'لغو کار',
      message: 'این کار برای همهٔ مسئولان لغو می‌شود. ادامه می‌دهید؟',
      confirmText: 'لغو کار',
      cancelText: 'انصراف',
      type: 'danger',
    });
    if (confirmed !== true) return;

    this.taskBusy.set(true);
    try {
      const outcome = await this.tasksService.taskAct(t.id, {
        action: 'cancel',
        taskTitle: t.title,
      });
      if (outcome.status === 'done') {
        this.task.set(outcome.data);
        this.dueEditing.set(false);
        this.toast?.success('کار لغو شد.');
      } else if (outcome.status === 'queued') {
        this.toast?.info(TASK_MESSAGES.queuedToast);
        await this.refreshPendingTaskActions(t.id);
      } else if (outcome.status === 'conflict') {
        this.actionError.set(outcome.message || TASK_MESSAGES.conflict);
        await this.load(t.id, true);
      } else {
        this.actionError.set(outcome.message || 'لغو کار انجام نشد.');
      }
    } catch (err: any) {
      const parsed = parseTaskHttpError(err?.status ?? 0, err, 'لغو کار انجام نشد.');
      this.actionError.set(parsed.message);
    } finally {
      this.taskBusy.set(false);
    }
  }

  async downloadCreatedFile(file: TaskFile): Promise<void> {
    const key = `att-${file.id}`;
    if (this.downloadingId() === key) return;
    this.downloadingId.set(key);
    try {
      const blob = await this.tasksService.downloadAttachment(file.download_url);
      await saveBlob(blob, file.name);
    } catch (err: any) {
      const parsed = parseTaskHttpError(err?.status ?? 0, err, 'دریافت فایل انجام نشد.');
      this.toast?.error(parsed.message);
    } finally {
      if (this.downloadingId() === key) {
        this.downloadingId.set(null);
      }
    }
  }

  async downloadMessageFile(mf: TaskMessageFile): Promise<void> {
    const t = this.task();
    if (!t) return;
    const key = `msg-${mf.id}`;
    if (this.downloadingId() === key) return;
    this.downloadingId.set(key);
    try {
      const blob = await this.tasksService.downloadMessageFile(t.id, mf.id);
      await saveBlob(blob, mf.file_name);
    } catch (err: any) {
      const parsed = parseTaskHttpError(err?.status ?? 0, err, 'دریافت فایل انجام نشد.');
      this.toast?.error(parsed.message);
    } finally {
      if (this.downloadingId() === key) {
        this.downloadingId.set(null);
      }
    }
  }

  goBack(): void {
    if (this.navHistory?.canGoBack()) {
      this.navHistory.back();
    } else {
      void this.router.navigate(['/app/tasks']);
    }
  }

  goToList(): void {
    void this.router.navigate(['/app/tasks']);
  }

  isOverdue(dueAt: string | null | undefined, closed: boolean): boolean {
    return isDueOverdue(dueAt, !closed);
  }

  asgStateClass(asg: TaskAssignment): string {
    return stateBadgeClass(asg.state);
  }

  asgStateLabel(asg: TaskAssignment): string {
    return stateLabel(asg);
  }

  asgHolderLabel(asg: TaskAssignment, t: TaskDetail): string {
    return holderLabel(asg, t);
  }

  pendingLabel(p: TaskPendingAction): string {
    const asg = this.task()?.assignments?.[0];
    if (asg && this.task()) {
      return taskActionLabel(p.action, this.task()!, asg);
    }
    return p.action === 'cancel' ? 'لغو کار' : 'تغییر مهلت';
  }

  formatCount(n: number): string {
    return formatFaCount(n);
  }

  formatFileSize(bytes: number): string {
    return formatFileSizeFa(bytes);
  }
}
