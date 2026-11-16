import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, ChangeDetectorRef, ElementRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { NetworkStatusService, ConnectionState } from '../../../core/services/network-status.service';
import { OfflineSyncService } from '../../../core/services/offline-sync.service';
import { StateService } from '../../../core/services/state.service';
import { Subscription } from 'rxjs';
import { SvgIconDirective } from '../../icons/svg-icon.directive';

/** مسیر صفحهٔ صندوق خروجی (صف ارسال، خطاها و فرستاده‌شده‌ها) */
export const OUTBOX_ROUTE = '/app/outbox';

/**
 * نشان وضعیت اتصال و صف ارسال
 *
 * حالت‌ها:
 * • mode="inline" → برای سطرهای جدول (فشرده، غیرتعاملی، نشان‌دهنده رکورد آفلاین)
 * • mode="header" → قرص وضعیت سربرگ؛ با کلیک به صفحهٔ «صندوق خروجی» می‌رود (بدون پاپ‌اور)
 */
@Component({
  selector: 'app-offline-pending-badge',
  standalone: true,
  imports: [CommonModule, SvgIconDirective],
  template: `
    <!-- Inline Mode (مخصوص سطرهای جدول) -->
    <ng-container *ngIf="mode === 'inline'">
      <span
        class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-sky-200 bg-sky-50 text-sky-700 text-[9px] font-bold whitespace-nowrap align-middle"
        title="این مورد هنوز به سرور ارسال نشده است. به‌محض برقراری اتصال، خودکار همگام‌سازی می‌شود."
      >
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" appIcon="status-cloud-off"></svg>
        در انتظار ارسال
      </span>
    </ng-container>

    <!-- Header Mode: قرص وضعیت، صف و هشدار خطا؛ کلیک = صفحهٔ صندوق خروجی -->
    <div *ngIf="mode === 'header'" class="relative inline-block text-right select-none" dir="rtl">
      <button
        type="button"
        data-testid="outbox-chip"
        (click)="openOutbox()"
        class="relative inline-flex items-center justify-center w-10 h-10 rounded-xl border text-[11px] font-bold transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 active:scale-95 whitespace-nowrap tap-target"
        [ngClass]="pillClasses"
        [title]="tooltipText"
        [attr.aria-label]="pillAriaLabel"
      >
        <!-- 1. Connected / Synced -->
        <ng-container *ngIf="networkState === 'online' && !isSyncing && pendingCount === 0">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="text-emerald-600" appIcon="wifi" aria-hidden="true"></svg>
          <span class="text-emerald-700 font-extrabold sr-only">متصل</span>
        </ng-container>

        <!-- 2. Syncing in progress -->
        <ng-container *ngIf="isSyncing">
          <svg class="animate-spin text-sky-600" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" appIcon="action-loading"></svg>
          <span class="text-sky-800 font-extrabold sr-only">در حال ارسال ({{ pendingCount }})</span>
          <!-- موبایل: شمارنده در حباب گوشه تا قرص ثابت ۴۰×۴۰ بماند و سربرگ ۳۶۰px نشکند -->
          <span aria-hidden="true" class="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-sky-700 text-white text-[10px] font-mono font-black leading-none flex items-center justify-center border-2 border-white">{{ pendingCount }}</span>
        </ng-container>

        <!-- 3. Offline or Pending in queue -->
        <ng-container *ngIf="!isSyncing && (networkState !== 'online' || pendingCount > 0)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" [ngClass]="networkState === 'online' ? 'text-amber-600' : 'text-rose-600'" [appIcon]="networkState === 'server-unreachable' ? 'status-warning' : 'status-cloud-off'"></svg>
          <span *ngIf="networkState !== 'online' && pendingCount === 0" class="text-rose-800 font-extrabold sr-only">آفلاین</span>
          <span *ngIf="pendingCount > 0" class="text-amber-800 font-extrabold sr-only">صف ارسال ({{ pendingCount }})</span>
          <span *ngIf="pendingCount > 0" aria-hidden="true" class="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-700 text-white text-[10px] font-mono font-black leading-none flex items-center justify-center border-2 border-white">{{ pendingCount }}</span>
        </ng-container>

        <!-- 4. هشدار خطای همگام‌سازی -->
        <span
          *ngIf="errorCount > 0"
          class="absolute -bottom-1 -left-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-mono font-black leading-none flex items-center justify-center border-2 border-white animate-pulse"
          title="{{ errorCount }} خطای ارسال نیازمند بررسی"
        >{{ errorCount }}</span>
      </button>
    </div>
  `,
})
export class OfflinePendingBadgeComponent implements OnInit, OnDestroy {
  @Input() mode: 'header' | 'inline' = 'inline';
  @Output() openSyncInbox = new EventEmitter<void>();

  networkState: ConnectionState = 'online';
  isSyncing = false;
  pendingCount = 0;
  lastSyncTime: number | null = null;
  errorCount = 0;

  private network = NetworkStatusService.getInstance();
  private sync = OfflineSyncService.getInstance();
  private router = inject(Router);
  private subs: Subscription[] = [];

  constructor(
    private elementRef: ElementRef,
    private cdr: ChangeDetectorRef,
    private state: StateService
  ) {}

  ngOnInit(): void {
    if (this.mode !== 'header') return;
    this.networkState = this.network.state;
    this.subs.push(
      this.network.state$.subscribe((state) => {
        this.networkState = state;
        this.cdr.markForCheck();
      }),
      this.sync.isSyncing$.subscribe((syncing) => {
        this.isSyncing = syncing;
        this.cdr.markForCheck();
      }),
      this.sync.pendingCount$.subscribe((count) => {
        this.pendingCount = count;
        this.cdr.markForCheck();
      }),
      this.sync.lastSyncTime$.subscribe((time) => {
        this.lastSyncTime = time;
        this.cdr.markForCheck();
      }),
      this.sync.errorCount$.subscribe((errors) => {
        this.errorCount = errors;
        this.cdr.markForCheck();
      })
    );
  }

  ngOnDestroy(): void {
    this.subs.forEach((s) => s.unsubscribe());
    this.subs = [];
  }

  /** قرص سربرگ: رفتن به صفحهٔ صندوق خروجی */
  openOutbox(): void {
    this.openSyncInbox.emit();
    void this.router.navigate([OUTBOX_ROUTE]);
  }

  formatTime(timestamp?: number): string {
    if (!timestamp) return 'نامشخص';
    try {
      const d = new Date(timestamp);
      return d.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return 'لحظاتی قبل';
    }
  }

  get formattedLastSync(): string {
    if (!this.lastSyncTime) return 'هنوز ثبت نشده';
    return this.formatTime(this.lastSyncTime);
  }

  get pillClasses(): Record<string, boolean> {
    if (this.networkState === 'online' && !this.isSyncing && this.pendingCount === 0) {
      return {
        'bg-transparent text-emerald-700 border-transparent hover:bg-slate-100': true,
      };
    }
    if (this.isSyncing) {
      return {
        'bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100': true,
      };
    }
    if (this.networkState !== 'online') {
      return {
        'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100': true,
      };
    }
    return {
      'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100': true,
    };
  }

  get tooltipText(): string {
    const last = this.lastSyncTime ? ` | آخرین همگام‌سازی: ${this.formatTime(this.lastSyncTime)}` : '';
    if (this.errorCount > 0) {
      return `${this.errorCount} خطای ارسال در صف وجود دارد (کلیک برای صندوق خروجی)${last}`;
    }
    if (this.networkState === 'online' && !this.isSyncing && this.pendingCount === 0) {
      return `اتصال برقرار است و تمام داده‌ها همگام هستند (کلیک برای صندوق خروجی)${last}`;
    }
    if (this.isSyncing) {
      return `در حال ارسال ${this.pendingCount} مورد به سرور...${last}`;
    }
    if (this.networkState === 'server-unreachable') {
      return `سرور در دسترس نیست - ${this.pendingCount} مورد در صف ارسال محلی (کلیک برای صندوق خروجی)${last}`;
    }
    if (this.networkState !== 'online') {
      return `آفلاین - ${this.pendingCount} مورد در صف ارسال محلی (کلیک برای صندوق خروجی)${last}`;
    }
    return `${this.pendingCount} مورد در صف ارسال (کلیک برای صندوق خروجی)${last}`;
  }

  /**
   * دکمهٔ سربرگ فقط آیکون و شمارنده دارد؛ نام دسترس‌پذیرش با برچسب کوتاه وضعیت (متن sr-only)
   * آغاز می‌شود و توضیح کامل وضعیت هم در آن می‌ماند.
   */
  get pillAriaLabel(): string {
    return `${this.pillVisibleLabel}، ${this.tooltipText}`;
  }

  /** همان متن دیده‌شده قرص (هم‌راستا با شاخه‌های قالب) */
  private get pillVisibleLabel(): string {
    if (this.isSyncing) return `در حال ارسال (${this.pendingCount})`;
    if (this.networkState === 'online' && this.pendingCount === 0) return 'متصل';
    if (this.pendingCount > 0) return `صف ارسال (${this.pendingCount})`;
    if (this.errorCount > 0) return `نیاز به اقدام (${this.errorCount})`;
    return this.networkState === 'server-unreachable' ? 'سرور در دسترس نیست' : 'آفلاین';
  }
}
