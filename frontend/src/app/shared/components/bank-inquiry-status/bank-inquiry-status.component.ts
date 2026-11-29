import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import { ActionButtonComponent } from '../action-button/action-button.component';
import { ConfirmDialogService } from '../confirm-dialog/confirm-dialog.component';
import {
  BankInquiryKind,
  BankInquiryService,
  BankInquiryStatus,
  BankInquirySummary,
  summarizeInquiryResult
} from '../../../core/services/bank-inquiry.service';
import { NetworkStatusService } from '../../../core/services/network-status.service';
import { cleanCardInput, extractShebaDigits, luhnValid, validateSheba } from '../../../core/utils/sheba-utils';

type Target = { kind: BankInquiryKind; value: string };

let nextMenuId = 0;

/**
 * وضعیت استعلام بانکی یک حساب فقط‌خواندنی (مثلاً حساب مقصد صفحهٔ پرداخت):
 * جواب ذخیره‌شده بی هزینه خوانده می‌شود؛ «استعلام» یا «استعلام دوباره» با دست کاربر.
 * شبا مقدم است؛ نبود شبا = کارت. مقدار پوشیده یا نادرست، استعلام خاموش یا بی اجازه = چیزی نشان داده نمی‌شود.
 */
@Component({
  selector: 'app-bank-inquiry-status',
  standalone: true,
  imports: [CommonModule, SvgIconDirective, ActionButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block',
    '(keydown.escape)': 'closeMenu()',
    '(document:pointerdown)': 'onDocumentPointerDown($event)',
  },
  template: `
    @if (visible) {
      <div data-bank-inquiry-status class="flex items-center justify-between gap-1.5 px-2 py-1 rounded-lg border text-[11px] font-bold"
        [ngClass]="boxClass">
        <div role="status" aria-live="polite" class="flex flex-1 items-center gap-1.5 min-w-0" [attr.title]="lineTitle">
          <svg [appIcon]="lineIcon" [class.animate-spin]="loading && !summary" class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
          <span class="break-words">{{ lineText }}</span>
        </div>
        @if (showButton) {
          <!-- بار اول: دکمهٔ پیدا «استعلام» -->
          <button type="button" data-bank-inquiry-run (click)="run()"
            [disabled]="loading || !isOnline"
            [attr.title]="isOnline ? 'استعلام از بانک' : offlineTitle"
            aria-label="استعلام از بانک"
            class="tap-target shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-700 text-[10px] font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
            <svg [appIcon]="loading ? 'loader' : 'search'" [class.animate-spin]="loading" class="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
            <span>استعلام</span>
          </button>
        }
        @if (showRefreshMenu) {
          <!-- استعلام دوباره (هزینه دارد) پنهان پشت «⋮» و با تأیید -->
          <div class="relative shrink-0">
            <button type="button" appAction="more" display="icon" size="sm" tone="slate" label="کارهای بیشتر"
              data-bank-inquiry-more [busy]="loading"
              [attr.aria-expanded]="menuOpen ? 'true' : 'false'" [attr.aria-controls]="menuId"
              (click)="toggleMenu()"></button>
            @if (menuOpen) {
              <div [id]="menuId" class="absolute end-0 top-full mt-1 z-30 min-w-[10rem] bg-surface rounded-xl border border-line shadow-lg p-1">
                <button type="button" data-bank-inquiry-refresh (click)="askRefresh()"
                  [disabled]="loading || !isOnline"
                  [attr.title]="isOnline ? 'استعلام دوباره از بانک؛ هزینه دارد' : offlineTitle"
                  class="tap-target w-full inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-[11px] font-bold text-fg hover:bg-surface-muted cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
                  <svg appIcon="refresh-cw" class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
                  <span>استعلام دوباره</span>
                </button>
              </div>
            }
          </div>
        }
      </div>
    }
  `
})
export class BankInquiryStatusComponent implements OnChanges, OnDestroy {
  private cdr = inject(ChangeDetectorRef);
  private inquiry = inject(BankInquiryService);
  private confirmDialog = inject(ConfirmDialogService);
  private host = inject(ElementRef<HTMLElement>);
  private network = NetworkStatusService.getInstance();

  @Input() companyId: number | null | undefined = null;
  @Input() sheba: string | null | undefined = null;
  @Input() card: string | null | undefined = null;
  @Input() expectedName: string | null | undefined = null;
  /** هشدارهای جواب فعلی (مسدود، نام ناجور)؛ خالی = بی هشدار یا بی جواب */
  @Output() warningsChange = new EventEmitter<string[]>();

  status: BankInquiryStatus | null = null;
  target: Target | null = null;
  summary: BankInquirySummary | null = null;
  checked = false;
  loading = false;
  error = '';
  menuOpen = false;
  readonly menuId = `bank-inquiry-menu-${++nextMenuId}`;
  readonly offlineTitle = 'استعلام فقط با اینترنت';
  private seq = 0;
  private lastWarnings = '';

  get isOnline(): boolean { return this.network.isOnline; }
  get visible(): boolean { return !!this.target && !!this.status?.enabled && !!this.status?.can_use; }
  /** «استعلام» پیدا فقط وقتی جوابی نیست */
  get showButton(): boolean {
    return !this.summary && (this.checked || !!this.error);
  }
  /** «استعلام دوباره» فقط از منوی «⋮» */
  get showRefreshMenu(): boolean {
    return !!this.summary && !!this.status?.can_refresh;
  }
  get lineText(): string {
    if (this.summary) return this.summary.text;
    if (this.error) return this.error;
    if (!this.checked) return 'بررسی استعلام…';
    return 'استعلام نشده';
  }
  get lineTitle(): string { return this.summary ? this.summary.title : this.lineText; }
  get lineIcon(): string {
    if (this.summary) return this.summary.icon;
    if (!this.checked && !this.error) return 'loader';
    return 'alert-triangle';
  }
  get boxClass(): string {
    const tone = this.summary?.tone ?? (this.error ? 'error' : (this.checked ? 'warn' : 'neutral'));
    switch (tone) {
      case 'success': return 'bg-emerald-50/70 border-emerald-100 text-emerald-700';
      case 'warn': return 'bg-amber-50/70 border-amber-100 text-amber-700';
      case 'error': return 'bg-rose-50/70 border-rose-100 text-rose-600';
      case 'fake': return 'bg-indigo-50/60 border-indigo-100 text-indigo-700';
      default: return 'bg-slate-50/80 border-slate-100 text-fg-muted';
    }
  }

  ngOnChanges(): void {
    const next = this.pickTarget();
    const same = next?.kind === this.target?.kind && next?.value === this.target?.value;
    if (same && this.status) return;
    this.target = next;
    this.reset();
    if (next && this.companyId) void this.load(next, this.companyId);
  }

  ngOnDestroy(): void {
    this.seq++;
    this.emitWarnings([]);
  }

  toggleMenu(): void {
    this.menuOpen = !this.menuOpen;
    this.cdr.markForCheck();
  }

  closeMenu(): void {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.cdr.markForCheck();
  }

  onDocumentPointerDown(event: Event): void {
    if (this.menuOpen && !this.host.nativeElement.contains(event.target as Node)) this.closeMenu();
  }

  /** استعلام دوباره هزینه دارد: فقط با تأیید کاربر */
  async askRefresh(): Promise<void> {
    this.closeMenu();
    if (!this.summary || !this.isOnline || this.loading) return;
    const ok = (await this.confirmDialog.open({
      title: 'استعلام دوباره',
      message: 'استعلام دوباره از بانک هزینه دارد. ادامه می‌دهید؟',
      confirmText: 'استعلام دوباره',
      cancelText: 'انصراف',
      type: 'warning'
    })) === true;
    if (ok) await this.run();
  }

  async run(): Promise<void> {
    const target = this.target;
    const cid = this.companyId;
    if (!target || !cid || this.loading || !this.isOnline) return;
    const refresh = !!this.summary;
    if (refresh && !this.status?.can_refresh) return;
    const seq = ++this.seq;
    this.loading = true;
    this.error = '';
    this.cdr.markForCheck();
    try {
      const res = await this.inquiry.lookup({
        kind: target.kind, value: target.value, companyId: cid, origin: 'form', refresh,
        expectedName: this.expectedName
      });
      if (seq !== this.seq) return;
      this.applySummary(summarizeInquiryResult(res));
    } catch (err: any) {
      if (seq !== this.seq) return;
      this.error = err?.detail || 'استعلام انجام نشد؛ دوباره تلاش کنید';
    } finally {
      if (seq === this.seq) {
        this.loading = false;
        this.checked = true;
        this.cdr.markForCheck();
      }
    }
  }

  private async load(target: Target, cid: number): Promise<void> {
    const seq = ++this.seq;
    const status = await this.inquiry.loadStatus(cid);
    if (seq !== this.seq) return;
    this.status = status;
    this.cdr.markForCheck();
    if (!status.enabled || !status.can_use) return;
    try {
      const res = await this.inquiry.cached({
        kind: target.kind, value: target.value, companyId: cid, expectedName: this.expectedName
      });
      if (seq !== this.seq) return;
      this.applySummary(res ? summarizeInquiryResult(res) : null);
    } catch (err: any) {
      if (seq !== this.seq) return;
      this.error = err?.detail || 'وضعیت استعلام خوانده نشد';
    } finally {
      if (seq === this.seq) {
        this.checked = true;
        this.cdr.markForCheck();
      }
    }
  }

  private reset(): void {
    this.seq++;
    this.status = null;
    this.summary = null;
    this.checked = false;
    this.loading = false;
    this.error = '';
    this.menuOpen = false;
    this.emitWarnings([]);
  }

  private applySummary(summary: BankInquirySummary | null): void {
    this.summary = summary;
    this.emitWarnings(summary?.warnings ?? []);
  }

  private emitWarnings(list: string[]): void {
    const key = list.join('|');
    if (key === this.lastWarnings) return;
    this.lastWarnings = key;
    this.warningsChange.emit(list);
  }

  private pickTarget(): Target | null {
    const sheba = (this.sheba || '').trim();
    if (sheba && !sheba.includes('*')) {
      const digits = extractShebaDigits(sheba);
      if (digits && validateSheba(digits).isValid) return { kind: 'iban', value: `IR${digits}` };
    }
    const card = (this.card || '').trim();
    if (card && !card.includes('*')) {
      const digits = cleanCardInput(card);
      if (digits.length === 16 && luhnValid(digits)) return { kind: 'card', value: digits };
    }
    return null;
  }
}
