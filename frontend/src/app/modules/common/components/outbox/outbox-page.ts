import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { LoadingSkeletonComponent } from '../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { CommandCenterComponent } from '../../../../shared/components/command-center/command-center.component';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { OnlineOnlyDirective } from '../../../../shared/directives/online-only.directive';
import { formatOutboxTime, outboxRowTitle } from '../../../../shared/components/outbox/outbox-labels';
import { OfflineSyncService } from '../../../../core/services/offline-sync.service';
import { NetworkStatusService } from '../../../../core/services/network-status.service';
import { ActiveCompanyService } from '../../../../core/services/active-company.service';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';
import { StateService } from '../../../../core/services/state.service';
import { getStoredCurrentUserId } from '../../../../core/services/sync-pull.service';
import { listSentOps } from '../../../../core/services/offline/outbox-sent-log';
import {
  AppScope,
  SyncErrorEntry,
  SyncQueueEntry,
  getAllOfflineDbs,
  getCurrentActiveAppScope,
  resolveOfflineDbStrict,
} from '../../../../core/services/offline-db';
import { faNumber } from '../../../../core/utils/fa-number';

/** ردیف نمایشی یکی از بخش‌های صندوق خروجی */
export interface OutboxRow {
  kind: 'queue' | 'error' | 'sent';
  id?: number;
  appScope?: AppScope;
  title: string;
  companyName: string;
  time: string;
  fileCount: number;
  /** درصد بارگذاری فایل‌ها (۰ تا ۱۰۰)، یا null وقتی فایلی در کار نیست */
  progress: number | null;
  /** فقط خطا */
  statusCode?: number;
  serverMessage?: string;
  retryCount?: number;
  /** فقط صف: در حال ارسال است و کنار گذاشته نمی‌شود */
  sending?: boolean;
}

/**
 * صندوق خروجی (طرح آفلاین‌محور، گام ۷): کارهای در انتظار، در حال ارسال، نیازمند اقدام و فرستاده‌شده.
 * صفحهٔ کامل با نشانی خودش است؛ هیچ پنجره‌ای روی پنجرهٔ دیگر باز نمی‌شود.
 */
@Component({
  selector: 'app-outbox-page',
  standalone: true,
  imports: [CommonModule, CommandCenterComponent, ActionButtonComponent, SvgIconDirective, LoadingSkeletonComponent, OnlineOnlyDirective],
  templateUrl: './outbox-page.html',
})
export class OutboxPageComponent implements OnInit, OnDestroy {
  private sync = inject(OfflineSyncService);
  private network = NetworkStatusService.getInstance();
  private router = inject(Router);
  private cdr = inject(ChangeDetectorRef);
  private confirm = inject(ConfirmDialogService, { optional: true });
  private activeCompany = inject(ActiveCompanyService, { optional: true });
  private navHistory = inject(NavigationHistoryService, { optional: true });
  private state = inject(StateService, { optional: true });
  private toast = inject(ToastService, { optional: true });

  loading = true;
  /** reading the local queue failed (shown instead of a misleading empty state) */
  loadFailed = false;
  /** rows whose retry is running (double click) */
  retrying = new Set<OutboxRow>();
  isOnline = true;
  isSyncing = false;
  pending: OutboxRow[] = [];
  sending: OutboxRow[] = [];
  errors: OutboxRow[] = [];
  sent: OutboxRow[] = [];

  private queueRaw = new Map<string, SyncQueueEntry>();
  private errorRaw = new Map<string, SyncErrorEntry>();
  private subs: Subscription[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  private again = false;

  get isEmpty(): boolean {
    return !this.pending.length && !this.sending.length && !this.errors.length && !this.sent.length;
  }

  ngOnInit(): void {
    this.isOnline = this.network.isOnline;
    this.subs.push(
      this.network.state$.subscribe((s) => {
        this.isOnline = s === 'online';
        this.cdr.markForCheck();
      }),
      this.sync.isSyncing$.subscribe((v) => {
        this.isSyncing = v;
        void this.load();
      }),
      this.sync.pendingCount$.subscribe(() => void this.load()),
      this.sync.errorCount$.subscribe(() => void this.load())
    );
    // پیشرفت بارگذاری فایل با شمارندهٔ صف عوض نمی‌شود؛ تا وقتی ردیفِ در حال ارسال هست دوره‌ای تازه می‌شود
    this.timer = setInterval(() => {
      if (this.sending.some((r) => r.progress !== null)) void this.load();
    }, 3000);
  }

  ngOnDestroy(): void {
    this.subs.forEach((s) => s.unsubscribe());
    this.subs = [];
    if (this.timer) clearInterval(this.timer);
  }

  private mine(userId?: number): boolean {
    const me = getStoredCurrentUserId();
    return !userId || userId === me;
  }

  private companyName(id?: string): string {
    if (!id) return '';
    const c = this.activeCompany?.availableCompanies?.find((x) => String(x.id) === String(id));
    return c?.name || '';
  }

  /** جمع بایت‌های بارگذاری‌شده به اندازهٔ فایل‌های هر filesKey (فقط خواندن) */
  protected async loadFileProgress(entries: { filesKey?: string; appScope?: AppScope }[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const e of entries) {
      if (!e.filesKey || out.has(e.filesKey)) continue;
      try {
        const db = resolveOfflineDbStrict(e.appScope) ?? null;
        const dbs = db ? [db] : getAllOfflineDbs();
        for (const d of dbs) {
          const files = await d.queueFiles.where('filesKey').equals(e.filesKey).toArray();
          if (!files.length) continue;
          const total = files.reduce((s, f) => s + (f.size || 0), 0);
          const up = files.reduce((s, f) => s + Math.min(f.uploadedBytes || 0, f.size || 0), 0);
          out.set(e.filesKey, total > 0 ? Math.round((up / total) * 100) : 0);
          break;
        }
      } catch {
        /* فقط نمایش است */
      }
    }
    return out;
  }

  /** دفتر فرستاده‌شده‌ها (۷ روز)؛ جدا برای آزمون‌پذیری */
  protected loadSent(userId: number | null): ReturnType<typeof listSentOps> {
    return listSentOps(userId);
  }

  load(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.loadOnce();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private async loadOnce(): Promise<void> {
    let failed = false;
    const appState = this.state?.appState;
    const me = getStoredCurrentUserId();
    let queue: SyncQueueEntry[] = [];
    let errs: SyncErrorEntry[] = [];
    let sentOps: Awaited<ReturnType<typeof listSentOps>> = [];
    try {
      queue = (await this.sync.getQueueEntries('all')).filter((e) => this.mine(e.userId));
    } catch {
      failed = true;
      queue = [];
    }
    try {
      errs = (await this.sync.getAllErrors('all')).filter((e) => e.dismissed !== 1 && this.mine(e.userId));
    } catch {
      failed = true;
      errs = [];
    }
    try {
      sentOps = await this.loadSent(me);
    } catch {
      failed = true;
      sentOps = [];
    }
    const progress = await this.loadFileProgress(queue);

    this.queueRaw.clear();
    this.errorRaw.clear();
    const qRow = (e: SyncQueueEntry): OutboxRow => {
      this.queueRaw.set(`${e.appScope ?? ''}:${e.id}`, e);
      return {
        kind: 'queue',
        id: e.id,
        appScope: e.appScope,
        title: outboxRowTitle(e, appState),
        companyName: this.companyName(e.companyId),
        time: formatOutboxTime(e.createdAt),
        fileCount: e.fileCount || 0,
        progress: e.filesKey && progress.has(e.filesKey) ? progress.get(e.filesKey)! : null,
        retryCount: e.retryCount,
        sending: e.status === 'sending',
      };
    };
    this.pending = queue.filter((e) => e.status !== 'sending').map(qRow);
    this.sending = queue.filter((e) => e.status === 'sending').map(qRow);
    this.errors = errs.map((e) => {
      this.errorRaw.set(`${e.appScope ?? ''}:${e.id}`, e);
      return {
        kind: 'error',
        id: e.id,
        appScope: e.appScope,
        title: outboxRowTitle(e, appState),
        companyName: this.companyName(e.companyId),
        time: formatOutboxTime(e.failedAt),
        fileCount: e.fileCount || 0,
        progress: null,
        statusCode: e.statusCode,
        serverMessage: e.serverMessage,
      } as OutboxRow;
    });
    this.sent = sentOps.map((s) => ({
      kind: 'sent',
      id: s.id,
      appScope: s.appScope,
      title: outboxRowTitle(s, appState),
      companyName: this.companyName(s.companyId),
      time: formatOutboxTime(s.doneAt),
      fileCount: s.fileCount || 0,
      progress: null,
    }));
    this.loadFailed = failed;
    this.loading = false;
    this.cdr.markForCheck();
  }

  goBack(): void {
    if (this.navHistory?.canGoBack()) this.navHistory.back();
    else void this.router.navigateByUrl('/app');
  }

  async onSendAll(): Promise<void> {
    if (!this.isOnline || this.isSyncing) return;
    try {
      await this.sync.forceSync();
    } catch (e) {
      console.error('[Outbox] forceSync failed:', e);
      this.toast?.error('ارسال انجام نشد؛ دوباره تلاش کنید');
    }
    await this.load();
  }

  async onCancelQueue(row: OutboxRow): Promise<void> {
    if (!this.confirm || row.id === undefined) return;
    const ok = await this.confirm.open({
      title: 'کنار گذاشتن این مورد',
      message: 'این تغییر هنوز به سرور نرسیده است. با کنار گذاشتن، برای همیشه از این دستگاه پاک می‌شود و قابل بازگشت نیست.',
      confirmText: 'کنار گذاشتن',
      cancelText: 'انصراف',
      type: 'danger',
    });
    if (ok !== true) return;
    try {
      await this.sync.cancelQueueEntry(row.id, row.appScope);
    } catch (e) {
      console.error('[Outbox] cancel failed:', e);
      this.toast?.error('کنار گذاشتن انجام نشد؛ مورد در صندوق ماند');
    }
    await this.load();
  }

  async onRetryError(row: OutboxRow): Promise<void> {
    if (row.id === undefined || this.retrying.has(row)) return;
    this.retrying.add(row);
    try {
      await this.sync.retryError(row.id, row.appScope);
    } catch (e) {
      console.error('[Outbox] retry failed:', e);
      this.toast?.error('تلاش دوباره انجام نشد');
    } finally {
      this.retrying.delete(row);
    }
    await this.load();
  }

  faPercent(n: number | null): string {
    return `${faNumber(n ?? 0)}٪`;
  }

  onEditError(row: OutboxRow): void {
    if (row.id === undefined) return;
    void this.router.navigate(['/app/outbox/error', row.appScope || getCurrentActiveAppScope(), row.id]);
  }

  async onDiscardError(row: OutboxRow): Promise<void> {
    if (!this.confirm || row.id === undefined) return;
    const ok = await this.confirm.open({
      title: 'کنار گذاشتن این خطا',
      message: 'این درخواست رد شده است. با کنار گذاشتن، تغییر و فایل‌های آن برای همیشه از این دستگاه پاک می‌شود.',
      confirmText: 'کنار گذاشتن',
      cancelText: 'انصراف',
      type: 'danger',
    });
    if (ok !== true) return;
    try {
      await this.sync.deleteError(row.id, row.appScope);
    } catch (e) {
      console.error('[Outbox] deleteError failed:', e);
      this.toast?.error('کنار گذاشتن انجام نشد؛ مورد در صندوق ماند');
    }
    await this.load();
  }

  trackRow(_: number, r: OutboxRow): string {
    return `${r.kind}:${r.appScope ?? ''}:${r.id}`;
  }
}
