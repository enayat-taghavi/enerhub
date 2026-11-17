import { Component, computed, input } from '@angular/core';
import { SvgIconDirective } from '../../../shared/icons/svg-icon.directive';
import type { EnrollmentStatus } from '../api/enrollment-status';
import { ENROLLMENT_STATUS_ICONS } from '../energy-icons';

const TONES: Record<EnrollmentStatus, string> = {
  pending: 'bg-amber-50 text-amber-800 border-amber-200',
  verified: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  expired: 'bg-slate-100 text-slate-700 border-slate-200',
  voided: 'bg-rose-50 text-rose-800 border-rose-200',
};

/** برچسب وضعیت درخواست ثبت در پرتال (نماد و رنگ از فرهنگ وضعیت‌های ماژول) */
@Component({
  selector: 'portal-status-chip',
  imports: [SvgIconDirective],
  template: `
    <span class="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-bold whitespace-nowrap" [class]="tone()">
      <svg [appIcon]="icon()" class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
      {{ label() }}
    </span>
  `,
})
export class PortalStatusChip {
  readonly status = input.required<EnrollmentStatus>();
  readonly label = input.required<string>();

  protected readonly tone = computed(() => TONES[this.status()] ?? TONES.expired);
  protected readonly icon = computed(() => ENROLLMENT_STATUS_ICONS[this.status()] ?? ENROLLMENT_STATUS_ICONS.all);
}
