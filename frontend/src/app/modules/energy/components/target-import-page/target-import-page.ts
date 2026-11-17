import { Component, DestroyRef, ElementRef, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { CommandCenterComponent } from '../../../../shared/components/command-center';
import { DataTableComponent, PageEvent, TableColumnDirective } from '../../../../shared/components/data-table/data-table.component';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { StatusBadgeComponent } from '../../../../shared/components/status-badge/status-badge.component';
import { FileUploadComponent } from '../../../../shared/components/file-upload/file-upload.component';
import { LoadingSkeletonComponent } from '../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { STATUS_ICONS } from '../../../../shared/icons/semantic-icons';
import { PersianDatePipe } from '../../../../shared/pipes/persian-date.pipe';
import {
  EnergyApiService, ImportStatus, TargetContract, TargetImportBatch, TargetImportDetail, readEnergyError,
} from '../../api/energy-api.service';
import { ENERGY_ICONS } from '../../energy-icons';
import { faNumber } from '../../energy-format';

const STATUS_COLORS: Record<ImportStatus, 'amber' | 'blue' | 'emerald' | 'rose'> = {
  pending: 'amber',
  running: 'blue',
  done: 'emerald',
  failed: 'rose',
};

/** سقف بارگذاری از مرورگر؛ برابر MAX_UPLOAD_BYTES بک‌اند (energy/targets.py) */
export const TARGET_UPLOAD_MAX_MB = 100;
const POLL_MS = 3000;

/**
 * «ورود فهرست هدف»: بارگذاری فایل اکسل فهرست مشترکین هدف شرکت گاز، پیشرفت زنده‌ی پردازش در سرور،
 * سابقه‌ی دسته‌ها و ردیف‌های خطادار هر دسته.
 */
@Component({
  selector: 'app-energy-target-import-page',
  standalone: true,
  imports: [CommonModule, FormsModule, CommandCenterComponent, DataTableComponent, TableColumnDirective,
    ActionButtonComponent, StatusBadgeComponent, FileUploadComponent, LoadingSkeletonComponent, SvgIconDirective,
    PersianDatePipe],
  templateUrl: './target-import-page.html',
})
export class EnergyTargetImportPage implements OnInit {
  private api = inject(EnergyApiService);
  private toast = inject(ToastService);

  readonly icons = ENERGY_ICONS;
  readonly statusIcons = STATUS_ICONS;
  readonly faNumber = faNumber;
  readonly maxMb = TARGET_UPLOAD_MAX_MB;
  readonly pageSize = 10;
  readonly contracts: { id: TargetContract; label: string }[] = [
    { id: 'residential', label: 'طرح بهینه‌سازی ۱۵۰ هزار مشترک' },
    { id: 'greenhouse', label: 'گلخانه و صنایع کوچک' },
  ];

  contract: TargetContract = 'residential';
  readonly file = signal<File | null>(null);
  readonly uploading = signal(false);
  readonly fieldErrors = signal<Record<string, string>>({});
  readonly uploadError = signal<string | null>(null);

  readonly page = signal(1);
  readonly rows = signal<TargetImportBatch[]>([]);
  readonly total = signal(0);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly offline = signal(false);

  readonly detail = signal<TargetImportDetail | null>(null);
  readonly detailLoading = signal(false);
  readonly detailError = signal<string | null>(null);

  /** دسته‌ی در صف یا در حال پردازش شرکت (حداکثر یکی)؛ از پاسخ سرور، جدا از صفحه‌ی سابقه */
  readonly active = signal<TargetImportBatch | null>(null);
  /** با هر بارگذاری موفق عوض می‌شود تا انتخابگر فایل از نو ساخته شود و همان فایل دوباره انتخاب‌شدنی باشد */
  readonly fileInputKey = signal(0);

  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private requestSeq = 0;
  private detailSeq = 0;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.stopPolling();
    });
  }

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    const seq = ++this.requestSeq;
    this.loading.set(true);
    this.error.set(null);
    this.api.listTargetImports(this.page(), this.pageSize).subscribe({
      next: res => {
        if (seq !== this.requestSeq) return;
        const wasActive = this.active();
        this.rows.set(res.results);
        this.total.set(res.count);
        this.active.set(res.active ?? null);
        this.offline.set(false);
        this.loading.set(false);
        this.afterRefresh(wasActive);
      },
      error: err => {
        if (seq !== this.requestSeq) return;
        const e = readEnergyError(err, 'دریافت سابقه‌ی ورود انجام نشد.');
        this.offline.set(e.code === 'OFFLINE');
        this.error.set(e.message);
        this.loading.set(false);
        this.schedulePoll();
      },
    });
  }

  /** پایان دسته‌ی در جریان را اعلام و تا وقتی دسته‌ای در جریان است فهرست را هر چند ثانیه تازه می‌کند */
  private afterRefresh(wasActive: TargetImportBatch | null): void {
    if (wasActive && !this.active()) {
      const finished = this.rows().find(r => r.id === wasActive.id);
      if (finished?.status === 'failed') this.toast.error(finished.error_message || 'ورود فایل ناموفق بود.');
      else if (finished?.status === 'done' || !finished) this.toast.success('ورود فایل به پایان رسید؛ نتیجه در سابقه‌ی ورود آمده است.');
      if (finished && this.detail()?.id === finished.id) this.openDetail(finished, false);
    }
    this.schedulePoll();
  }

  private schedulePoll(): void {
    this.stopPolling();
    if (this.destroyed || !this.active()) return;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      this.load();
    }, POLL_MS);
  }

  private stopPolling(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  onFile(file: File): void {
    this.file.set(file);
    this.fieldErrors.set({});
    this.uploadError.set(null);
  }

  onFileRemoved(): void {
    this.file.set(null);
  }

  upload(): void {
    const file = this.file();
    if (this.uploading()) return;
    if (!file) {
      this.fieldErrors.set({ file: 'فایل اکسل را انتخاب کنید.' });
      return;
    }
    this.uploading.set(true);
    this.fieldErrors.set({});
    this.uploadError.set(null);
    this.api.uploadTargets(this.contract, file).subscribe({
      next: batch => {
        this.uploading.set(false);
        this.file.set(null);
        this.fileInputKey.update(k => k + 1);
        this.toast.success(batch.same_file_batch
          ? 'این فایل پیش‌تر هم وارد شده است؛ ورود دوباره ردیف تکراری نمی‌سازد.'
          : 'فایل دریافت شد و پردازش آن شروع شد.');
        this.page.set(1);
        this.load();
      },
      error: err => {
        this.uploading.set(false);
        const e = readEnergyError(err, 'بارگذاری فایل انجام نشد.');
        if (e.fields['file'] || e.fields['contract']) this.fieldErrors.set(e.fields);
        else this.uploadError.set(e.message);
        if (e.code === 'IMPORT_IN_PROGRESS') this.load();
      },
    });
  }

  onPage(event: PageEvent): void {
    this.page.set(event.page);
    this.load();
  }

  /** جزئیات زیر جدول باز می‌شود؛ تمرکز به عنوان آن می‌رود تا روی موبایل و صفحه‌خوان دیده و شنیده شود */
  openDetail(row: TargetImportBatch, moveFocus = true): void {
    const seq = ++this.detailSeq;
    this.detailLoading.set(true);
    this.detailError.set(null);
    this.api.getTargetImport(row.id).subscribe({
      next: d => {
        if (seq !== this.detailSeq) return;
        this.detail.set(d);
        this.detailLoading.set(false);
        if (moveFocus) this.focusDetail('import-detail-title');
      },
      error: err => {
        if (seq !== this.detailSeq) return;
        this.detailError.set(readEnergyError(err, 'دریافت جزئیات انجام نشد.').message);
        this.detailLoading.set(false);
        if (moveFocus) this.focusDetail('import-detail-error');
      },
    });
  }

  private focusDetail(id: string): void {
    setTimeout(() => {
      const el = this.host.nativeElement.querySelector<HTMLElement>(`#${id}`);
      el?.scrollIntoView?.({ block: 'start' });
      el?.focus({ preventScroll: true });
    });
  }

  closeDetail(): void {
    this.detailSeq++;
    this.detail.set(null);
    this.detailError.set(null);
  }

  statusColor(row: TargetImportBatch): 'amber' | 'blue' | 'emerald' | 'rose' {
    return STATUS_COLORS[row.status] ?? 'amber';
  }

  sizeText(bytes: number): string {
    return `${faNumber(Math.max(0.1, Math.round(bytes / 104857.6) / 10))} مگابایت`;
  }
}
