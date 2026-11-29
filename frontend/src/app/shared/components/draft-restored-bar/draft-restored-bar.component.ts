import { ChangeDetectionStrategy, Component, Input, signal } from '@angular/core';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import { FormDraft } from '../../../core/utils/form-draft';

/**
 * نوار کوچک بالای فرم وقتی پیش‌نویس ثبت‌نشدهٔ قبلی برگشته است.
 * «پاک کن» پیش‌نویس را دور می‌ریزد و فرم را به حالت اول برمی‌گرداند؛ ضربدر فقط نوار را می‌بندد (پیش‌نویس می‌ماند).
 * نوار بسته‌شده تا پیش‌نویس تازهٔ دیگری برنگردد دوباره دیده نمی‌شود.
 */
@Component({
  selector: 'app-draft-restored-bar',
  standalone: true,
  imports: [SvgIconDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // نوار پنهان جای خالی در فاصله‌گذاری space-y والد نمی‌سازد
  host: { class: 'block', '[attr.hidden]': 'visible() ? null : ""' },
  template: `
    @if (visible()) {
      <div
        role="status"
        aria-live="polite"
        data-testid="draft-restored-bar"
        class="flex items-center gap-2 rounded-xl border px-2.5 py-1 text-[11px]"
        [class]="draft.stale()
          ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200'
          : 'border-line bg-surface-muted text-fg-muted'">
        <svg appIcon="file-pen" class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
        <p class="flex-1 min-w-0" [class.font-bold]="draft.stale()">
          پیش‌نویس قبلی برگشت
          @if (draft.stale()) {
            <span class="font-normal" title="این رکورد بعد از نوشتن پیش‌نویس تغییر کرده است؛ پیش از ثبت بررسی کنید"> · رکورد بعداً تغییر کرده</span>
          }
        </p>
        <button
          type="button"
          data-testid="draft-discard"
          (click)="draft.discard()"
          title="پاک کردن پیش‌نویس و برگشت به حالت اول"
          aria-label="پاک کردن پیش‌نویس"
          class="shrink-0 min-w-[40px] min-h-[40px] px-2.5 sm:px-3 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 font-bold flex items-center justify-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2">
          <svg appIcon="trash-2" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
          <span class="hidden sm:inline">پاک کن</span>
        </button>
        <button
          type="button"
          data-testid="draft-bar-close"
          (click)="close()"
          title="بستن این نوار (پیش‌نویس می‌ماند)"
          aria-label="بستن نوار پیش‌نویس"
          class="shrink-0 min-w-[40px] min-h-[40px] rounded-xl hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2">
          <svg appIcon="x" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
        </button>
      </div>
    }
  `,
})
export class DraftRestoredBarComponent {
  @Input({ required: true }) draft!: FormDraft<any>;
  /** زمان پیش‌نویسی که کاربر نوارش را بست */
  private readonly closedFor = signal<number | null | undefined>(undefined);

  visible(): boolean {
    return !!this.draft?.restored() && this.closedFor() !== this.draft.savedAt();
  }

  close(): void {
    this.closedFor.set(this.draft?.savedAt() ?? null);
  }
}
