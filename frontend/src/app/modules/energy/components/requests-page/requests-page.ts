import { Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { CommandCenterComponent } from '../../../../shared/components/command-center';
import { TabBarComponent, TabDef } from '../../../../shared/components/tab-bar';
import { DataTableComponent, PageEvent, TableColumnDirective } from '../../../../shared/components/data-table/data-table.component';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { StatusBadgeComponent } from '../../../../shared/components/status-badge/status-badge.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { ACTION_ICONS } from '../../../../shared/icons/semantic-icons';
import { PersianDatePipe } from '../../../../shared/pipes/persian-date.pipe';
import { PermissionService } from '../../../../core/services/permission.service';
import { EnergyApiService, EnrollmentRequest, EnrollmentStatus, readEnergyError } from '../../api/energy-api.service';
import { ENERGY_ICONS, ENROLLMENT_STATUS_ICONS } from '../../energy-icons';
import { faNumber } from '../../energy-format';

type StatusTab = EnrollmentStatus | 'all';

const STATUS_COLORS: Record<EnrollmentStatus, 'amber' | 'emerald' | 'slate' | 'rose'> = {
  pending: 'amber',
  verified: 'emerald',
  expired: 'slate',
  voided: 'rose',
};

/** «درخواست‌ها»: فهرست صفحه‌بندی‌شده‌ی درخواست‌های ثبت با فیلتر وضعیت، جستجو و به‌روزرسانی از کاروران */
@Component({
  selector: 'app-energy-requests-page',
  standalone: true,
  imports: [CommonModule, CommandCenterComponent, TabBarComponent, DataTableComponent, TableColumnDirective,
    ActionButtonComponent, StatusBadgeComponent, SvgIconDirective, PersianDatePipe],
  templateUrl: './requests-page.html',
})
export class EnergyRequestsPage implements OnInit {
  private api = inject(EnergyApiService);
  private router = inject(Router);
  private toast = inject(ToastService);
  private permissions = inject(PermissionService);

  readonly icons = ENERGY_ICONS;
  readonly faNumber = faNumber;
  readonly pageSize = 20;

  readonly tabs: TabDef[] = [
    { id: 'all', label: 'همه', icon: ENROLLMENT_STATUS_ICONS.all },
    { id: 'pending', label: 'در انتظار تأیید', shortLabel: 'در انتظار', icon: ENROLLMENT_STATUS_ICONS.pending },
    { id: 'verified', label: 'تأییدشده', icon: ENROLLMENT_STATUS_ICONS.verified },
    { id: 'expired', label: 'منقضی', icon: ENROLLMENT_STATUS_ICONS.expired },
    { id: 'voided', label: 'باطل‌شده', icon: ENROLLMENT_STATUS_ICONS.voided },
  ];

  readonly status = signal<StatusTab>('all');
  readonly search = signal('');
  readonly page = signal(1);
  readonly rows = signal<EnrollmentRequest[]>([]);
  readonly total = signal(0);
  readonly loading = signal(false);
  readonly syncing = signal(false);
  readonly error = signal<string | null>(null);
  readonly offline = signal(false);

  readonly canRegister = () => this.permissions.can('register_energy_subscription');

  readonly searchIcon = ACTION_ICONS.search;

  private requestSeq = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => { if (this.searchTimer) clearTimeout(this.searchTimer); });
  }

  ngOnInit(): void {
    this.load();
  }

  /** جستجوی سمت سرور با مکث ۴۰۰ میلی‌ثانیه پس از آخرین تایپ */
  onSearchInput(text: string): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.onSearch(text);
    }, 400);
  }

  load(): void {
    const seq = ++this.requestSeq;
    this.loading.set(true);
    this.error.set(null);
    const status = this.status();
    this.api.listEnrollments({
      page: this.page(),
      page_size: this.pageSize,
      status: status === 'all' ? '' : status,
      search: this.search().trim(),
    }).subscribe({
      next: res => {
        if (seq !== this.requestSeq) return;
        this.rows.set(res.results);
        this.total.set(res.count);
        this.offline.set(false);
        this.loading.set(false);
      },
      error: err => {
        if (seq !== this.requestSeq) return;
        const e = readEnergyError(err, 'دریافت فهرست درخواست‌ها انجام نشد.');
        this.offline.set(e.code === 'OFFLINE');
        this.error.set(e.message);
        this.loading.set(false);
      },
    });
  }

  onTab(id: string): void {
    this.status.set(id as StatusTab);
    this.page.set(1);
    this.load();
  }

  onSearch(text: string): void {
    this.search.set(text || '');
    this.page.set(1);
    this.load();
  }

  onPage(event: PageEvent): void {
    this.page.set(event.page);
    this.load();
  }

  /** وضعیت درخواست‌ها و اشتراک‌های کاروران را می‌خواند (فقط خواندن) و فهرست را تازه می‌کند */
  syncFromKarvar(): void {
    if (this.syncing()) return;
    this.syncing.set(true);
    this.api.syncStatuses().subscribe({
      next: res => {
        this.syncing.set(false);
        if (res.skipped) this.toast.info('وضعیت‌ها کمتر از یک دقیقه پیش به‌روز شده‌اند.');
        else this.toast.success(res.changed ? `${faNumber(res.changed)} درخواست به‌روز شد.` : 'تغییری در وضعیت‌ها نبود.');
        this.load();
      },
      error: err => {
        this.syncing.set(false);
        this.toast.error(readEnergyError(err, 'به‌روزرسانی وضعیت‌ها انجام نشد.').message);
      },
    });
  }

  statusColor(row: EnrollmentRequest): 'amber' | 'emerald' | 'slate' | 'rose' {
    return STATUS_COLORS[row.status] ?? 'slate';
  }

  openEnroll(row?: EnrollmentRequest): void {
    void this.router.navigate(['/app/energy/enroll'], row ? { queryParams: { request: row.id } } : {});
  }
}
