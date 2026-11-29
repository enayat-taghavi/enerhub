import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { ActionButtonComponent } from '../action-button/action-button.component';
import { SvgIconDirective } from '../../icons/svg-icon.directive';

/**
 * نوار «این سند جای دیگری عوض شد» برای صفحه‌های فرم باز (تصحیح، ویرایش، دستور گروهی، پرداخت تکراری).
 * نوشتهٔ نیمه‌کارهٔ کاربر دست نمی‌خورد؛ فقط با دکمهٔ «تازه‌سازی» نسخهٔ تازه بار می‌شود.
 */
@Component({
  selector: 'app-remote-change-notice',
  standalone: true,
  imports: [ActionButtonComponent, SvgIconDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div role="alert" class="p-3 bg-amber-50 border border-amber-300 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-amber-900 text-xs font-bold">
      <div class="flex items-center gap-2 min-w-0">
        <svg appIcon="alert-triangle" class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
        <span>{{ message }}</span>
      </div>
      <button type="button" appAction="refresh" label="تازه‌سازی" size="sm" (click)="reload.emit()"></button>
    </div>
  `,
})
export class RemoteChangeNoticeComponent {
  @Input() message = 'این سند جای دیگری تغییر کرد. برای دیدن نسخهٔ تازه، تازه‌سازی کنید؛ تغییرهای ذخیره‌نشدهٔ شما از بین می‌رود.';
  @Output() reload = new EventEmitter<void>();
}
