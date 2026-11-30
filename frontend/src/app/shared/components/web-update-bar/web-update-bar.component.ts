import { Component, computed, input, output } from '@angular/core';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import { faNumber } from '../../../core/utils/fa-number';

/**
 * نوار مشترک پایین صفحه برای «در حال دریافت نسخهٔ جدید» و «نسخهٔ تازه آماده است» در وب‌اپ‌ها (پنل و پرتال).
 */
@Component({
  selector: 'app-web-update-bar',
  standalone: true,
  imports: [SvgIconDirective],
  template: `
    @if (downloading()) {
      <section
        role="status"
        aria-live="polite"
        aria-label="دریافت نسخهٔ جدید"
        data-testid="update-bar-downloading"
        class="fixed inset-x-0 bottom-0 z-[90] pb-safe px-3 sm:px-4">
        <div class="max-w-3xl mx-auto mb-3 bg-surface border border-line rounded-2xl shadow-lg px-3 py-2 text-xs text-fg">
          <div class="flex items-center gap-2.5">
            <span class="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
              <svg appIcon="refresh-cw" class="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
            </span>
            <div class="flex-1 min-w-0 leading-relaxed">
              <p class="font-bold">در حال دریافت نسخهٔ جدید…</p>
              <p class="text-fg-muted">لطفاً تا پایان صبر کنید.</p>
            </div>
            @if (progressLabel(); as label) {
              <span class="shrink-0 font-bold text-indigo-600 tabular-nums" data-testid="update-bar-progress">{{ label }}</span>
            }
          </div>
          <div
            class="mt-2 h-1.5 rounded-full bg-surface-muted overflow-hidden"
            role="progressbar"
            aria-label="پیشرفت دریافت"
            aria-valuemin="0"
            aria-valuemax="100"
            [attr.aria-valuenow]="progress()">
            <div
              class="h-full rounded-full bg-indigo-600 transition-[width] duration-500"
              [class.animate-pulse]="progress() === null"
              [style.width.%]="progress() ?? 100"></div>
          </div>
        </div>
      </section>
    } @else if (ready() && !dismissed()) {
      <section
        role="status"
        aria-live="polite"
        aria-label="نسخهٔ تازهٔ برنامه"
        class="fixed inset-x-0 bottom-0 z-[90] pb-safe px-3 sm:px-4">
        <div class="max-w-3xl mx-auto mb-3 bg-surface border border-line rounded-2xl shadow-lg px-3 py-2 flex items-center gap-2.5 text-xs text-fg">
          <span class="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
            <svg appIcon="download" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
          </span>
          <p class="flex-1 min-w-0 font-bold leading-relaxed">نسخهٔ تازهٔ برنامه آماده است.</p>
          <button
            type="button"
            data-testid="update-bar-apply"
            (click)="apply.emit()"
            [disabled]="applying()"
            title="به‌روزرسانی"
            aria-label="به‌روزرسانی"
            class="shrink-0 min-w-[40px] min-h-[40px] px-2.5 sm:px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center justify-center cursor-pointer disabled:opacity-60 disabled:cursor-wait focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2">
            <svg appIcon="refresh-cw" class="w-4 h-4" [class.animate-spin]="applying()" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
            <span class="hidden sm:inline ms-1.5">به‌روزرسانی</span>
          </button>
          <button
            type="button"
            data-testid="update-bar-later"
            (click)="dismiss.emit()"
            title="بعداً"
            aria-label="بعداً"
            class="shrink-0 min-w-[40px] min-h-[40px] px-2.5 sm:px-3 rounded-xl border border-line text-fg-muted hover:bg-surface-muted font-bold flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2">
            <svg appIcon="x" class="w-4 h-4 sm:hidden" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
            <span class="hidden sm:inline">بعداً</span>
          </button>
        </div>
      </section>
    }
  `,
})
export class WebUpdateBarComponent {
  readonly downloading = input(false);
  readonly progress = input<number | null>(null);
  readonly ready = input(false);
  readonly dismissed = input(false);
  readonly applying = input(false);

  readonly apply = output<void>();
  readonly dismiss = output<void>();

  /** درصد دریافت با رقم فارسی (۴۵٪)؛ تا معلوم نشدن درصد خالی است */
  readonly progressLabel = computed(() => {
    const p = this.progress();
    return p === null ? '' : `${faNumber(p)}٪`;
  });
}
