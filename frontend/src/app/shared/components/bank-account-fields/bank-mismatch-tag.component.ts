import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { SvgIconDirective } from '../../icons/svg-icon.directive';

/** برچسب کوتاه «ناسازگار» روی حساب بانکی؛ متن کامل هشدارها در title و زیر آن (showText) */
@Component({
  selector: 'app-bank-mismatch-tag',
  standalone: true,
  imports: [SvgIconDirective],
  host: { class: 'contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (warnings?.length) {
      <span data-mismatch-badge tabindex="0"
        class="inline-flex items-center gap-1 text-[10px] font-black text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded-md"
        [title]="text" [attr.aria-label]="'ناسازگار: ' + warnings!.join('، ')">
        <svg appIcon="alert-triangle" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
        ناسازگار
      </span>
      @if (showText) {
        <p data-mismatch-text class="basis-full w-full text-[10px] font-bold text-amber-800 leading-5">{{ text }}</p>
      }
    }
  `
})
export class BankMismatchTagComponent {
  /** متن کامل هشدارها زیر برچسب (در سطر flex-wrap والد) */
  @Input() showText = false;
  @Input() warnings: string[] | null | undefined;
  get text(): string { return (this.warnings || []).join(' · '); }
}
