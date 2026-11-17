import { Component, DestroyRef, ElementRef, OnInit, inject, signal, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { CommandCenterComponent } from '../../../../shared/components/command-center';
import { TabBarComponent, TabDef } from '../../../../shared/components/tab-bar';
import { DataTableComponent, PageEvent, TableColumnDirective } from '../../../../shared/components/data-table/data-table.component';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { StatusBadgeComponent } from '../../../../shared/components/status-badge/status-badge.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { ACTION_ICONS } from '../../../../shared/icons/semantic-icons';
import { PermissionService } from '../../../../core/services/permission.service';
import { FileOutputService } from '../../../../core/platform/file-output';
import {
  EnergyApiService, TargetExportJob, TargetFilters, TargetOptions, TargetRegistration, TargetRow, readEnergyError,
} from '../../api/energy-api.service';
import { ENERGY_ICONS, TARGET_REGISTRATION_ICONS } from '../../energy-icons';
import { faNumber } from '../../energy-format';
import { REGISTRATION_COLORS, REGISTRATION_LABELS } from '../../energy-targets';

type RegistrationTab = TargetRegistration | 'all';
const EXPORT_POLL_MS = 2000;
/** سقف تلاش دوباره‌ی پرسیدن وضعیت خروجی هنگام قطع شبکه یا خطای سرور */
const EXPORT_POLL_RETRIES = 30;

/**
 * «مشترکین هدف»: فهرست صفحه‌بندی‌شده‌ی فهرست شرکت گاز با جستجو، فیلتر قرارداد، ناحیه، نوع مصرف، محل و
 * وضعیت ثبت؛ و خروجی اکسل همان فیلترها در پس‌زمینه‌ی سرور. هر بار دیدن فهرست در سرور ممیزی می‌شود.
 */
@Component({
  selector: 'app-energy-targets-page',
  standalone: true,
  imports: [CommonModule, FormsModule, CommandCenterComponent, TabBarComponent, DataTableComponent, TableColumnDirective,
    ActionButtonComponent, StatusBadgeComponent, SvgIconDirective],
  templateUrl: './targets-page.html',
})
export class EnergyTargetsPage implements OnInit {
  private api = inject(EnergyApiService);
  private router = inject(Router);
  private toast = inject(ToastService);
  private permissions = inject(PermissionService);
  private files = inject(FileOutputService);

  readonly icons = ENERGY_ICONS;
  readonly searchIcon = ACTION_ICONS.search;
  readonly faNumber = faNumber;
  readonly pageSize = 20;

  readonly tabs: TabDef[] = [
    { id: 'all', label: 'همه', icon: TARGET_REGISTRATION_ICONS.all },
    { id: 'covered', label: 'تحت پوشش', icon: TARGET_REGISTRATION_ICONS.covered },
    { id: 'pending', label: 'درخواست در جریان', shortLabel: 'در جریان', icon: TARGET_REGISTRATION_ICONS.pending },
    { id: 'none', label: 'ثبت‌نشده', icon: TARGET_REGISTRATION_ICONS.none },
  ];

  readonly registration = signal<RegistrationTab>('all');
  /** فیلترهای فرم (جز وضعیت ثبت که زبانه است) */
  filters: Required<Pick<TargetFilters, 'contract' | 'region' | 'usage' | 'area'>> = {
    contract: '', region: '', usage: '', area: '',
  };
  readonly search = signal('');
  readonly page = signal(1);
  readonly rows = signal<TargetRow[]>([]);
  readonly total = signal(0);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly offline = signal(false);
  readonly options = signal<TargetOptions>({ regions: [], usages: [] });
  readonly optionsFailed = signal(false);
  private readonly searchBox = viewChild<ElementRef<HTMLInputElement>>('searchBox');

  readonly exportJob = signal<TargetExportJob | null>(null);
  readonly exporting = signal(false);

  readonly canExport = () => this.permissions.can('export_energy_targets');

  private requestSeq = 0;
  private optionsLoaded = false;
  private pollRetries = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      if (this.searchTimer) clearTimeout(this.searchTimer);
      if (this.pollTimer) clearTimeout(this.pollTimer);
    });
  }

  ngOnInit(): void {
    this.load();
    this.loadOptions();
  }

  /** ناحیه‌ها و نوع‌های مصرف فیلترها؛ اگر نیامد، با هر بار تازه شدن فهرست دوباره پرسیده می‌شود */
  private loadOptions(): void {
    this.api.targetOptions().subscribe({
      next: o => {
        this.options.set(o);
        this.optionsLoaded = true;
        this.optionsFailed.set(false);
      },
      error: () => this.optionsFailed.set(true),
    });
  }

  /** همه‌ی فیلترهای جاری، همان که فهرست و خروجی می‌فرستند */
  currentFilters(): TargetFilters {
    const registration = this.registration();
    return { ...this.filters, search: this.search().trim(), registration: registration === 'all' ? '' : registration };
  }

  hasFilters(): boolean {
    return Object.values(this.currentFilters()).some(v => !!v);
  }

  load(): void {
    const seq = ++this.requestSeq;
    this.loading.set(true);
    this.error.set(null);
    this.api.listTargets(this.page(), this.pageSize, this.currentFilters()).subscribe({
      next: res => {
        if (seq !== this.requestSeq) return;
        this.rows.set(res.results);
        this.total.set(res.count);
        this.offline.set(false);
        this.loading.set(false);
        if (!this.optionsLoaded && this.optionsFailed()) this.loadOptions();
      },
      error: err => {
        if (seq !== this.requestSeq) return;
        const e = readEnergyError(err, 'دریافت فهرست مشترکین هدف انجام نشد.');
        this.offline.set(e.code === 'OFFLINE');
        this.error.set(e.message);
        this.loading.set(false);
      },
    });
  }

  /** جستجوی سمت سرور با مکث ۴۰۰ میلی‌ثانیه پس از آخرین تایپ */
  onSearchInput(text: string): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.search.set(text || '');
      this.reload();
    }, 400);
  }

  onTab(id: string): void {
    this.registration.set(id as RegistrationTab);
    this.reload();
  }

  reload(): void {
    this.page.set(1);
    this.load();
  }

  clearFilters(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.filters = { contract: '', region: '', usage: '', area: '' };
    this.search.set('');
    const box = this.searchBox()?.nativeElement;
    if (box) box.value = '';
    this.registration.set('all');
    this.reload();
  }

  onPage(event: PageEvent): void {
    this.page.set(event.page);
    this.load();
  }

  open(row: TargetRow): void {
    void this.router.navigate(['/app/energy/targets', row.id]);
  }

  registrationLabel(row: TargetRow): string {
    return REGISTRATION_LABELS[row.registration] ?? '';
  }

  registrationColor(row: TargetRow): 'emerald' | 'amber' | 'slate' {
    return REGISTRATION_COLORS[row.registration] ?? 'slate';
  }

  // ---------------------------------------------------------------- خروجی اکسل در پس‌زمینه

  startExport(): void {
    if (this.exporting()) return;
    this.exporting.set(true);
    this.api.startTargetExport(this.currentFilters()).subscribe({
      next: job => {
        this.exportJob.set(job);
        this.toast.info(`ساخت فایل ${faNumber(job.total_rows)} ردیف شروع شد.`);
        this.pollRetries = 0;
        this.pollExport(job.id);
      },
      error: err => {
        this.exporting.set(false);
        this.toast.error(readEnergyError(err, 'شروع خروجی اکسل انجام نشد.').message);
      },
    });
  }

  private pollExport(id: number): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (this.destroyed) return;
      this.api.getTargetExport(id).subscribe({
        next: job => {
          this.pollRetries = 0;
          this.exportJob.set(job);
          if (job.status === 'done') {
            this.exporting.set(false);
            this.downloadExport();
          } else if (job.status === 'failed') {
            this.exporting.set(false);
            this.toast.error(job.error_message || 'ساخت فایل خروجی انجام نشد.');
          } else {
            this.pollExport(id);
          }
        },
        error: err => {
          const e = readEnergyError(err, 'وضعیت خروجی دریافت نشد.');
          // قطع شبکه یا خطای سرور: کار در سرور ادامه دارد، پس با سقف دوباره می‌پرسد؛ خطای ۴xx یعنی پایان
          const transient = e.code === 'OFFLINE' || /^HTTP_5\d\d$/.test(e.code);
          if (transient && ++this.pollRetries <= EXPORT_POLL_RETRIES) {
            this.pollExport(id);
            return;
          }
          this.exporting.set(false);
          this.toast.error(e.message);
        },
      });
    }, EXPORT_POLL_MS);
  }

  downloadExport(): void {
    const job = this.exportJob();
    if (!job?.file_available) return;
    this.api.downloadTargetExport(job.id).subscribe({
      next: blob => {
        void this.files.saveBlob(blob, `energy_targets_${job.id}.xlsx`);
        this.toast.success('فایل خروجی آماده شد.');
      },
      error: err => this.toast.error(readEnergyError(err, 'دریافت فایل خروجی انجام نشد؛ دوباره خروجی بگیرید.').message),
    });
  }
}
