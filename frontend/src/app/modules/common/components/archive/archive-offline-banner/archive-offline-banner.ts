import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, Input, OnInit, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';

/** نوار «آفلاین هستید» مشترک صفحه‌های بایگانی؛ فقط وقتی دستگاه آفلاین است دیده می‌شود. */
@Component({
  selector: 'app-archive-offline-banner',
  standalone: true,
  imports: [SvgIconDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!isOnline) {
      <div
        role="status"
        class="rounded-2xl border border-amber-200 bg-amber-50 text-amber-800 text-xs font-bold px-3 py-2.5 flex items-center gap-2"
        [attr.data-testid]="testId"
      >
        <svg appIcon="wifi-off" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="shrink-0 text-amber-600" aria-hidden="true"></svg>
        <span>{{ message }}</span>
      </div>
    }
  `,
})
export class ArchiveOfflineBannerComponent implements OnInit {
  @Input() message = 'آفلاین هستید؛ داده‌های ذخیره‌شده نمایش داده می‌شوند.';
  @Input() testId = 'archive-offline';

  private readonly network = inject(NetworkStatusService, { optional: true }) ?? NetworkStatusService.getInstance();
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  isOnline = true;

  ngOnInit(): void {
    this.isOnline = this.network.isOnline;
    this.network.state$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((state) => {
      this.isOnline = state === 'online';
      this.cdr.markForCheck();
    });
  }
}
