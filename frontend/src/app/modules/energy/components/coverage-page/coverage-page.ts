import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { CommandCenterComponent } from '../../../../shared/components/command-center';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { LoadingSkeletonComponent } from '../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { DateInputComponent } from '../../../../shared/components/date-input/date-input.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { Coverage, EnergyApiService, readEnergyError } from '../../api/energy-api.service';
import { ENERGY_ICONS } from '../../energy-icons';
import { faNumber } from '../../energy-format';
import { faPercent } from '../../energy-targets';

/**
 * «پوشش مشترکین»: شاخص ۱ پیوست ۳ قرارداد (تحت پوشش ÷ دامنه‌ی قرارداد) برای کل شرکت، هر قرارداد، هر ناحیه و
 * هر نوع مصرف؛ و ثبت‌شده‌های بیرون از فهرست (در کسر شاخص نیستند). «تا تاریخ» برای گزارش شش‌ماهه.
 */
@Component({
  selector: 'app-energy-coverage-page',
  standalone: true,
  imports: [CommonModule, CommandCenterComponent, ActionButtonComponent, LoadingSkeletonComponent, DateInputComponent,
    SvgIconDirective],
  templateUrl: './coverage-page.html',
})
export class EnergyCoveragePage implements OnInit {
  private api = inject(EnergyApiService);

  readonly icons = ENERGY_ICONS;
  readonly faNumber = faNumber;
  readonly faPercent = faPercent;

  /** تاریخ میلادی YYYY-MM-DD یا null (تا امروز) */
  readonly until = signal<string | null>(null);
  readonly data = signal<Coverage | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly offline = signal(false);

  /** دو جدول تفکیکی داشبورد */
  readonly groups = computed(() => {
    const d = this.data();
    return d ? [
      { id: 'regions', title: 'به تفکیک ناحیه', column: 'ناحیه', rows: d.regions },
      { id: 'usages', title: 'به تفکیک نوع مصرف', column: 'نوع مصرف', rows: d.usages },
    ] : [];
  });

  private requestSeq = 0;

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    const seq = ++this.requestSeq;
    this.loading.set(true);
    this.error.set(null);
    this.api.coverage(this.until()).subscribe({
      next: d => {
        if (seq !== this.requestSeq) return;
        this.data.set(d);
        this.offline.set(false);
        this.loading.set(false);
      },
      error: err => {
        if (seq !== this.requestSeq) return;
        const e = readEnergyError(err, 'دریافت شاخص پوشش انجام نشد.');
        this.offline.set(e.code === 'OFFLINE');
        this.error.set(e.message);
        this.loading.set(false);
      },
    });
  }

  /** هر تاریخ تازه (یا پاک شدن آن) یک بار گزارش را دوباره می‌سازد؛ مقدار تکراری درخواستی نمی‌فرستد */
  onUntil(value: string | null): void {
    const next = value || null;
    if (next === this.until()) return;
    this.until.set(next);
    this.load();
  }

  /** پهنای نوار درصد (۰ تا ۱۰۰) */
  bar(percent: number | null): number {
    return percent === null ? 0 : Math.min(100, Math.max(0, percent));
  }
}
