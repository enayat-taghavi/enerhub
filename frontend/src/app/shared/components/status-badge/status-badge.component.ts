import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { STATUS_COLOR_CLASSES, StatusColor, statusDef } from '../../../core/modules/status-sets';

/**
 * نشان رنگی وضعیت؛ برچسب و رنگ هر وضعیت از دامنه‌های ماژول‌ها (extension `statusSets`) می‌آید.
 *
 * استفاده:
 *   <app-status-badge [status]="inv.status" domain="invoice" />
 *   <app-status-badge [label]="'سفارشی'" color="purple" />
 */
@Component({
  selector: 'app-status-badge',
  standalone: true,
  imports: [CommonModule],
  template: `
    <span
      class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold leading-relaxed whitespace-nowrap"
      [ngClass]="classes.badge"
      [attr.title]="displayTitle || null"
    >
      <span class="w-1.5 h-1.5 rounded-full shrink-0" [ngClass]="classes.dot" aria-hidden="true"></span>
      {{ displayLabel }}
    </span>
  `,
})
export class StatusBadgeComponent {
  /** کلید وضعیت */
  @Input() status: string | null | undefined = '';
  /** دامنهٔ وضعیت (نامی که ماژول در statusSets ثبت کرده است) */
  @Input() domain = '';
  /** برچسب دلخواه (بر دامنه مقدم است) */
  @Input() label: string | null | undefined = '';
  /** رنگ دلخواه همراه label */
  @Input() color: StatusColor | string = 'slate';
  /** متن کامل دلخواه برای title */
  @Input() title: string | null | undefined = '';

  private get resolved(): { label: string; color: string; title: string } {
    if (this.label) return { label: this.label, color: this.color, title: this.title || '' };
    const def = statusDef(this.domain, this.status);
    if (def) return { label: def.label, color: def.color, title: this.title || def.title || '' };
    return { label: this.status || '—', color: 'slate', title: this.title || '' };
  }

  get displayLabel(): string { return this.resolved.label; }
  get displayTitle(): string { return this.resolved.title; }
  get classes(): { badge: string; dot: string } {
    return STATUS_COLOR_CLASSES[this.resolved.color as StatusColor] ?? STATUS_COLOR_CLASSES.slate;
  }
}
