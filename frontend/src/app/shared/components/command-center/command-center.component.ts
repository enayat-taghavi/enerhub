import { Component, ChangeDetectionStrategy, computed, input } from '@angular/core';

const ROW_CONTAINER_CLASSES: Record<'md' | 'lg' | 'all', string> = {
  md: 'bg-white p-2.5 md:p-3 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row md:flex-wrap md:items-center justify-between gap-3',
  lg: 'bg-white p-2.5 md:p-3 rounded-2xl border border-slate-200 shadow-sm flex flex-col lg:flex-row lg:flex-wrap lg:items-center justify-between gap-3',
  all: 'bg-white p-2.5 md:p-3 rounded-2xl border border-slate-200 shadow-sm flex flex-row flex-wrap items-center justify-between gap-2',
};

const CENTER_SLOT_CLASSES: Record<'md' | 'lg' | 'all', string> = {
  md: 'w-full md:w-auto md:flex-1',
  lg: 'w-full lg:w-auto lg:flex-1',
  all: 'w-auto flex-1',
};

const ROW_SLOT_CLASSES: Record<'md' | 'lg' | 'all', string> = {
  md: 'w-full md:w-auto',
  lg: 'w-full lg:w-auto',
  all: 'w-auto',
};

/**
 * سربرگ چسبان فرماندهی استاندارد پروژه (AGENTS §7).
 * دارای دو جایگاه مجزا:
 * - [cc-tabs]: تب‌ها یا فیلترهای زیرمجموعه در سمت راست (RTL)
 * - [cc-actions]: دکمه‌های اقدام و ابزارها در سمت چپ (RTL)
 * - [cc-center] (اختیاری): خلاصهٔ میانی (مثلاً مبلغ‌های سند) میان دو جایگاه؛ در موبایل سطر جدا، بی محتوا پنهان
 * در موبایل به دو سطر مجزا بدون اسکرول افقی (Zero-Scroll) تبدیل می‌شود.
 * اگر تب‌ها و اکشن‌ها در یک سطر جا نشوند، اکشن‌ها به سطر دوم (سمت چپ) می‌روند.
 */
@Component({
  selector: 'app-command-center',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="sticky top-0 z-30 bg-slate-50/95 backdrop-blur-md pt-1 pb-2" style="padding-top: max(0.25rem, calc(0.25rem + env(safe-area-inset-top, 0px))); padding-inline-start: max(0px, env(safe-area-inset-right, 0px)); padding-inline-end: max(0px, env(safe-area-inset-left, 0px));">
      <div [class]="containerClasses()">
        <div class="flex items-center overflow-x-auto min-w-0 max-w-full" [class]="slotClasses()">
          <ng-content select="[cc-tabs]" />
        </div>
        <div class="flex justify-center min-w-0 empty:hidden" [class]="centerClasses()"><ng-content select="[cc-center]" /></div>
        <div class="flex flex-wrap items-center gap-2 justify-end ms-auto" [class]="slotClasses()">
          <ng-content select="[cc-actions]" />
        </div>
      </div>
    </header>
  `,
  host: {
    // contents: والد واقعی header باید ظرف بلند صفحه باشد؛ با host بلوکی هم‌قد header، sticky هرگز نمی‌چسبد.
    class: 'contents',
  },
})
export class CommandCenterComponent {
  /** نقطه شکست تبدیل به تک‌سطری (پیش‌فرض md؛ برای صفحات با فیلتر پهن یا اکشن‌های متعدد lg؛ برای تک‌سطری دائمی در موبایل all) */
  readonly rowFrom = input<'md' | 'lg' | 'all'>('md');

  readonly containerClasses = computed(() => ROW_CONTAINER_CLASSES[this.rowFrom()] ?? ROW_CONTAINER_CLASSES.md);
  readonly centerClasses = computed(() => CENTER_SLOT_CLASSES[this.rowFrom()] ?? CENTER_SLOT_CLASSES.md);
  readonly slotClasses = computed(() => ROW_SLOT_CLASSES[this.rowFrom()] ?? ROW_SLOT_CLASSES.md);
}
