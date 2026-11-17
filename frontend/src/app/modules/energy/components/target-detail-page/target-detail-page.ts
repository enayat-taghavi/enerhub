import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { CommandCenterComponent } from '../../../../shared/components/command-center';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { StatusBadgeComponent } from '../../../../shared/components/status-badge/status-badge.component';
import { LoadingSkeletonComponent } from '../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { PersianDatePipe } from '../../../../shared/pipes/persian-date.pipe';
import { EnergyApiService, EnrollmentStatus, TargetDetail, readEnergyError } from '../../api/energy-api.service';
import { ENERGY_ICONS } from '../../energy-icons';
import { faNumber } from '../../energy-format';
import { faDigits } from '../../../../core/utils/date-utils';
import { MONTH_NAMES, REGISTRATION_COLORS, REGISTRATION_LABELS } from '../../energy-targets';

/** یک سال مصرف: ۱۲ خانه، null یعنی ماهِ خوانده‌نشده */
export interface ConsumptionYear {
  year: number;
  months: (number | null)[];
  total: number;
}

const REQUEST_COLORS: Record<EnrollmentStatus, 'amber' | 'emerald' | 'slate' | 'rose'> = {
  pending: 'amber',
  verified: 'emerald',
  expired: 'slate',
  voided: 'rose',
};

/** جدول سال × ماه از ردیف‌های مصرف ماهانه (ماه بی‌ردیف null می‌ماند) */
export function consumptionYears(rows: { year: number; month: number; volume_m3: string }[]): ConsumptionYear[] {
  const byYear = new Map<number, (number | null)[]>();
  for (const row of rows) {
    const months = byYear.get(row.year) ?? Array<number | null>(12).fill(null);
    months[row.month - 1] = Number(row.volume_m3);
    byYear.set(row.year, months);
  }
  return [...byYear.entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, months]) => ({ year, months, total: months.reduce<number>((sum, v) => sum + (v ?? 0), 0) }));
}

/**
 * صفحه‌ی کامل یک مشترک هدف: مشخصات فهرست، وضعیت و سابقه‌ی ثبت، و نمودار ستونی مصرف ماهانه با جدول همان
 * اعداد (برای صفحه‌خوان و برای خواندن دقیق). هر بار باز شدن این صفحه در سرور ممیزی می‌شود.
 */
@Component({
  selector: 'app-energy-target-detail-page',
  standalone: true,
  imports: [CommonModule, CommandCenterComponent, ActionButtonComponent, StatusBadgeComponent, LoadingSkeletonComponent,
    SvgIconDirective, PersianDatePipe],
  templateUrl: './target-detail-page.html',
})
export class EnergyTargetDetailPage implements OnInit {
  private api = inject(EnergyApiService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);

  readonly icons = ENERGY_ICONS;
  readonly faNumber = faNumber;
  readonly monthNames = MONTH_NAMES;
  readonly registrationLabels = REGISTRATION_LABELS;
  readonly registrationColors = REGISTRATION_COLORS;

  readonly target = signal<TargetDetail | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly offline = signal(false);

  readonly years = computed(() => consumptionYears(this.target()?.consumptions ?? []));
  /** بیشینه‌ی مصرف ماهانه، مقیاس ستون‌ها */
  readonly maxVolume = computed(() => Math.max(1, ...this.years().flatMap(y => y.months.map(v => v ?? 0))));

  private id = 0;

  ngOnInit(): void {
    this.id = Number(this.route.snapshot.paramMap.get('id'));
    this.load();
  }

  load(): void {
    if (!Number.isInteger(this.id) || this.id <= 0) {
      this.error.set('نشانی این صفحه درست نیست.');
      return;
    }
    this.loading.set(true);
    this.error.set(null);
    this.api.getTarget(this.id).subscribe({
      next: t => {
        this.target.set(t);
        this.offline.set(false);
        this.loading.set(false);
      },
      error: err => {
        const e = readEnergyError(err, 'دریافت مشخصات مشترک انجام نشد.');
        this.offline.set(e.code === 'OFFLINE');
        this.error.set(e.code === 'HTTP_404' ? 'این مشترک در فهرست هدف شرکت شما نیست.' : e.message);
        this.loading.set(false);
      },
    });
  }

  back(): void {
    void this.router.navigate(['/app/energy/targets']);
  }

  barHeight(value: number | null): number {
    return value ? Math.max(2, Math.round(value * 100 / this.maxVolume())) : 0;
  }

  volumeText(value: number | null): string {
    return value === null ? '—' : new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 1 }).format(value);
  }

  faYear(year: number): string {
    return faDigits(String(year));
  }

  requestColor(status: EnrollmentStatus): 'amber' | 'emerald' | 'slate' | 'rose' {
    return REQUEST_COLORS[status] ?? 'slate';
  }
}
