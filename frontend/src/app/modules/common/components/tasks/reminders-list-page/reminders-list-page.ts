import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, OnInit, Output, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter } from 'rxjs';
import { WebSocketService } from '../../../../../core/http/websocket.service';
import {
  REMINDER_RECURRENCE_LABELS,
  ReminderRecurrence,
  ReminderStatusFilter,
  TASK_MESSAGES,
  TaskPendingReminder,
  TaskReminder,
} from '../../../../../core/models/tasks.model';
import { CommunicationService, openChatFromNotification } from '../../../../../core/services/communication.service';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';
import { OfflineSyncService } from '../../../../../core/services/offline-sync.service';
import { TaskRemindersService } from '../../../../../core/services/task-reminders.service';
import { formatToStandardShamsi, faDigits } from '../../../../../core/utils/date-utils';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { LoadingSkeletonComponent } from '../../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { TabBarComponent, TabDef } from '../../../../../shared/components/tab-bar/tab-bar.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';

type ReminderTabKey = Extract<ReminderStatusFilter, 'open' | 'sent'>;

function isReminderTab(value: unknown): value is ReminderTabKey {
  return value === 'open' || value === 'sent';
}

/**
 * فهرست توکار یادآوری‌ها درون صفحهٔ یکپارچهٔ «کارهای من» (تب «یادآوری‌ها»؛ سربرگ و دکمه‌ها با میزبان):
 * دو تب «پیش‌رو» و «گذشته»، برچسب تکرار، پیوند کار/پیام و لغو با تأیید.
 */
@Component({
  selector: 'app-reminders-list-page',
  standalone: true,
  imports: [
    CommonModule,
    TabBarComponent,
    ActionButtonComponent,
    LoadingSkeletonComponent,
    SvgIconDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reminders-list-page.html',
})
export class RemindersListPageComponent implements OnInit {
  private readonly remindersService = inject(TaskRemindersService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly sync = inject(OfflineSyncService, { optional: true });
  private readonly comm = inject(CommunicationService, { optional: true });
  private readonly confirm = inject(ConfirmDialogService);
  private readonly toast = inject(ToastService, { optional: true });
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly ws = inject(WebSocketService, { optional: true });

  readonly tabs: TabDef[] = [
    { id: 'open', label: 'پیش‌رو', shortLabel: 'پیش‌رو', icon: 'clock' },
    { id: 'sent', label: 'گذشته', shortLabel: 'گذشته', icon: 'archive' },
  ];

  @Output() loadingChange = new EventEmitter<boolean>();

  activeTab: ReminderTabKey = 'open';
  loading = true;
  errorMessage = '';
  actionError = '';
  isOnline = true;
  busyId: number | null = null;

  rows: TaskReminder[] = [];
  pendingWrites: TaskPendingReminder[] = [];

  private loadSeq = 0;
  private initialized = false;

  ngOnInit(): void {
    const network = NetworkStatusService.getInstance();
    this.isOnline = network.isOnline;
    network.state$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((state) => {
        this.isOnline = state === 'online';
        this.cdr.markForCheck();
      });

    if (this.sync?.syncOutcome$) {
      this.sync.syncOutcome$
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((outcome) => {
          if ('synced' in outcome && outcome.synced > 0) {
            void this.load(true);
          }
        });
    }

    // یادآوری فرستاده‌شده (زمان‌بند سرور) و برگشت اتصال یا برنامه: بازخوانی بی‌صدا
    this.ws?.notifications$
      ?.pipe(
        filter((msg: any) => (msg?.type_str || msg?.type) === 'document_changed' && msg?.doc_type === 'reminder'),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe(() => void this.load(true));
    if (typeof this.ws?.liveRefresh$ === 'function') {
      this.ws.liveRefresh$()
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe(() => void this.load(true));
    }

    this.route.queryParams
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const nextTab: ReminderTabKey = isReminderTab(params['status']) ? params['status'] : 'open';
        const changed = !this.initialized || nextTab !== this.activeTab;
        this.activeTab = nextTab;
        this.initialized = true;
        if (changed) {
          void this.load();
        }
      });

    if (!this.initialized) {
      this.initialized = true;
      void this.load();
    }
  }

  get visiblePendingCreates(): TaskPendingReminder[] {
    if (this.activeTab !== 'open') return [];
    return this.pendingWrites.filter((p) => p.method === 'POST');
  }

  get isEmpty(): boolean {
    return (
      !this.loading &&
      !this.errorMessage &&
      this.rows.length === 0 &&
      this.visiblePendingCreates.length === 0
    );
  }

  onTabChange(tabId: string): void {
    if (!isReminderTab(tabId) || tabId === this.activeTab) return;
    this.activeTab = tabId;
    this.actionError = '';
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { status: tabId },
      queryParamsHandling: 'merge',
    });
    void this.load();
  }

  refresh(): void {
    void this.load();
  }

  async load(silent = false): Promise<void> {
    const seq = ++this.loadSeq;
    if (!silent) {
      this.loading = true;
      this.errorMessage = '';
      this.loadingChange.emit(true);
      this.cdr.markForCheck();
    }

    const [listResult, pendingResult] = await Promise.allSettled([
      this.remindersService.list(this.activeTab),
      this.remindersService.pendingReminders(),
    ]);

    if (seq !== this.loadSeq) return;

    if (pendingResult.status === 'fulfilled') {
      this.pendingWrites = Array.isArray(pendingResult.value) ? pendingResult.value : [];
    }

    if (listResult.status === 'fulfilled') {
      this.rows = Array.isArray(listResult.value) ? listResult.value : [];
      this.errorMessage = '';
    } else {
      const err: any = listResult.reason;
      const detail = err?.error?.error || err?.error?.detail || err?.message;
      this.errorMessage =
        typeof detail === 'string' && detail ? detail : 'دریافت فهرست یادآوری‌ها انجام نشد.';
      if (!silent) {
        this.rows = [];
      }
    }

    this.loading = false;
    this.loadingChange.emit(false);
    this.cdr.markForCheck();
  }

  isPendingRow(reminderId: number): boolean {
    return this.pendingWrites.some((p) => p.reminderId === reminderId);
  }

  displayTitle(row: TaskReminder): string {
    return (row.title || row.note || row.message_text || 'یادآوری').trim();
  }

  pendingDisplayTitle(pending: TaskPendingReminder): string {
    return (pending.title || pending.note || pending.labelFa || 'یادآوری').trim();
  }

  formatPendingTime(iso: string | null): string {
    if (!iso) return '';
    const formatted = formatToStandardShamsi(iso, true);
    return formatted ? faDigits(formatted.slice(0, 16)) : '';
  }

  recurrenceLabel(recurrence: ReminderRecurrence, fallbackFa = ''): string {
    return fallbackFa || REMINDER_RECURRENCE_LABELS[recurrence] || '';
  }

  editReminder(row: TaskReminder): void {
    void this.router.navigate(['/app/tasks/reminders', row.id]);
  }

  openTask(taskId: number): void {
    void this.router.navigate(['/app/tasks', taskId]);
  }

  openMessage(row: TaskReminder): void {
    if (!row.conversation_id || !row.message_id) return;
    openChatFromNotification(this.comm, {
      notification_type: 'chat_message',
      conversation_id: row.conversation_id,
      message_id: row.message_id,
    });
  }

  async cancelReminder(row: TaskReminder): Promise<void> {
    if (this.busyId !== null || this.isPendingRow(row.id)) return;
    const confirmed = await this.confirm.open({
      title: 'لغو یادآوری',
      message: 'آیا از لغو این یادآوری مطمئن هستید؟',
      confirmText: 'لغو یادآوری',
      cancelText: 'انصراف',
      type: 'danger',
    });
    if (confirmed !== true) return;

    this.busyId = row.id;
    this.actionError = '';
    this.cdr.markForCheck();

    try {
      const outcome = await this.remindersService.cancel(row.id, this.displayTitle(row));
      if (outcome.status === 'done') {
        this.toast?.success('یادآوری لغو شد.');
        this.rows = this.rows.filter((r) => r.id !== row.id);
      } else if (outcome.status === 'queued') {
        this.toast?.info(TASK_MESSAGES.queuedToast);
        await this.load(true);
      } else {
        this.actionError = outcome.message || 'لغو یادآوری انجام نشد.';
        this.toast?.error(this.actionError);
      }
    } catch (err: any) {
      const detail = err?.error?.error || err?.error?.detail || err?.message;
      this.actionError = typeof detail === 'string' && detail ? detail : 'لغو یادآوری انجام نشد.';
      this.toast?.error(this.actionError);
    } finally {
      this.busyId = null;
      this.cdr.markForCheck();
    }
  }
}
