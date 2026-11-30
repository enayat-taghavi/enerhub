import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  ViewChild,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormsModule, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { faDigits, toShamsiDay } from '../../../../../core/utils/date-utils';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { CommandCenterComponent } from '../../../../../shared/components/command-center/command-center.component';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { DateInputComponent } from '../../../../../shared/components/date-input/date-input.component';
import { FileUploadComponent } from '../../../../../shared/components/file-upload/file-upload.component';
import { LoadingSkeletonComponent } from '../../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { ExternalLinkDirective } from '../../../../../shared/directives/external-link.directive';
import { OnlineOnlyDirective } from '../../../../../shared/directives/online-only.directive';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { CompanyArchiveApiService } from '../../../../../core/api/company-archive-api.service';
import { ArchiveDocument } from '../../../../../core/models/company-archive.model';
import {
  ARCHIVE_EXPIRY_LABELS,
  ARCHIVE_TEXTS,
  archiveLevelText,
} from '../../../../../core/models/company-archive.texts';
import { archiveSectionLevel } from '../archive-access';
import { archiveLoadErrorMessage, expiryChipClass, extractApiErrorMessage } from '../archive-helpers';
import { ArchiveOfflineBannerComponent } from '../archive-offline-banner/archive-offline-banner';

/** صفحهٔ جزئیات مدرک، زنجیرهٔ نسخه‌ها، نسخهٔ تازه، حذف و برگرداندن در مسیر `/app/archive/:id`. */
@Component({
  selector: 'app-archive-detail-page',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    RouterLink,
    CommandCenterComponent,
    ActionButtonComponent,
    DateInputComponent,
    FileUploadComponent,
    LoadingSkeletonComponent,
    ExternalLinkDirective,
    OnlineOnlyDirective,
    SvgIconDirective,
    ArchiveOfflineBannerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './archive-detail-page.html',
})
export class ArchiveDetailPageComponent implements OnInit {
  private readonly archiveApi = inject(CompanyArchiveApiService);
  private readonly activeCompanyService = inject(ActiveCompanyService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly navHistory = inject(NavigationHistoryService, { optional: true });
  private readonly toast = inject(ToastService, { optional: true });
  private readonly confirmDialog = inject(ConfirmDialogService, { optional: true });
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  @ViewChild('newVersionSection') newVersionSectionRef?: ElementRef<HTMLElement>;

  readonly texts = ARCHIVE_TEXTS;
  readonly expiryLabels = ARCHIVE_EXPIRY_LABELS;

  docId: number | null = null;
  fallbackCompanyId: number | null = null;
  doc: ArchiveDocument | null = null;
  versionsList: ArchiveDocument[] = [];
  canWrite = false;

  loading = false;
  notFound = false;
  loadError = '';
  versionsLoading = false;
  acting = false;

  newVersionOpen = false;
  newVersionFile: File | null = null;
  readonly newVersionIssueDate = new FormControl<string | null>(null);
  readonly newVersionExpiryDate = new FormControl<string | null>(null);
  newVersionDescription = '';
  submittingNewVersion = false;
  newVersionError = '';

  private loadSeq = 0;

  get canCreateNewVersion(): boolean {
    return !!this.doc && this.canWrite && !this.doc.deleted_at && !this.doc.is_superseded;
  }

  get fileHref(): string | null {
    if (!this.doc) return null;
    return this.doc.file_url || this.doc.file || null;
  }

  get levelDisplayText(): string {
    return this.doc ? archiveLevelText(this.doc) : '—';
  }

  readonly expiryChipClass = expiryChipClass;

  formatDateText(value: string | null | undefined): string {
    if (!value) return '—';
    const shamsi = toShamsiDay(value);
    return faDigits(shamsi || value);
  }

  formatDigits(value: string | number | null | undefined): string {
    if (value === null || value === undefined || value === '') return '—';
    return faDigits(String(value));
  }

  ngOnInit(): void {
    this.route.queryParams
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const raw = params['company'];
        const trimmed = raw !== undefined && raw !== null ? String(raw).trim() : '';
        this.fallbackCompanyId = /^\d+$/.test(trimmed) && Number(trimmed) > 0 ? Number(trimmed) : null;
      });

    this.route.paramMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const rawId = params.get('id');
        const trimmed = rawId ? rawId.trim() : '';
        if (!/^\d+$/.test(trimmed) || Number(trimmed) <= 0) {
          this.docId = null;
          this.doc = null;
          this.loading = false;
          this.notFound = true;
          this.loadError = '';
          this.cdr.markForCheck();
          return;
        }
        const nextId = Number(trimmed);
        this.docId = nextId;
        this.resetNewVersionForm();
        this.loadDocument(nextId);
      });
  }

  retry(): void {
    if (this.docId !== null) {
      this.loadDocument(this.docId);
    }
  }

  loadDocument(id: number): void {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.notFound = false;
    this.loadError = '';
    this.versionsList = [];
    this.cdr.markForCheck();

    this.archiveApi
      .get(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (doc) => {
          if (seq !== this.loadSeq) return;
          this.doc = doc;
          this.canWrite = archiveSectionLevel(this.activeCompanyService, doc.company) === 'write';
          this.loading = false;
          this.cdr.markForCheck();
          this.loadVersions(doc.id, seq);
        },
        error: (err) => {
          if (seq !== this.loadSeq) return;
          this.doc = null;
          this.canWrite = false;
          this.loading = false;
          if (err?.status === 404) {
            this.notFound = true;
          } else {
            this.loadError = archiveLoadErrorMessage(err, 'بارگذاری جزئیات مدرک انجام نشد.');
          }
          this.cdr.markForCheck();
        },
      });
  }

  openNewVersionBox(): void {
    if (!this.canCreateNewVersion) return;
    this.newVersionOpen = true;
    this.newVersionError = '';
    this.cdr.markForCheck();
    setTimeout(() => {
      this.newVersionSectionRef?.nativeElement?.scrollIntoView?.({
        behavior: 'smooth',
        block: 'start',
      });
    }, 0);
  }

  cancelNewVersion(): void {
    this.resetNewVersionForm();
    this.cdr.markForCheck();
  }

  onNewVersionFileSelected(file: File): void {
    this.newVersionFile = file;
    this.newVersionError = '';
    this.cdr.markForCheck();
  }

  async submitNewVersion(): Promise<void> {
    if (!this.doc || !this.canCreateNewVersion || this.submittingNewVersion) return;

    this.newVersionError = '';
    if (!this.newVersionFile) {
      this.newVersionError = 'لطفاً فایل نسخهٔ تازه را انتخاب کنید.';
      this.cdr.markForCheck();
      return;
    }
    if (this.newVersionIssueDate.errors?.['dateInvalid'] || this.newVersionExpiryDate.errors?.['dateInvalid']) {
      this.newVersionError = 'تاریخ واردشده معتبر نیست.';
      this.cdr.markForCheck();
      return;
    }

    const issueDate = this.newVersionIssueDate.value;
    const expiryDate = this.newVersionExpiryDate.value;
    if (issueDate && expiryDate && issueDate > expiryDate) {
      this.newVersionError = 'تاریخ صدور نمی‌تواند پس از تاریخ انقضا باشد.';
      this.cdr.markForCheck();
      return;
    }

    this.submittingNewVersion = true;
    this.cdr.markForCheck();

    try {
      const created = await firstValueFrom(
        this.archiveApi.newVersion(this.doc.id, {
          file: this.newVersionFile,
          issue_date: issueDate || null,
          expiry_date: expiryDate || null,
          description: this.newVersionDescription.trim() || undefined,
        }),
      );
      this.toast?.success('نسخهٔ تازه با موفقیت ثبت شد.');
      void this.router.navigate(['/app/archive', created.id], {
        queryParams: { company: created.company },
      });
    } catch (err: any) {
      this.newVersionError = extractApiErrorMessage(err, 'ثبت نسخهٔ تازه انجام نشد.');
    } finally {
      this.submittingNewVersion = false;
      this.cdr.markForCheck();
    }
  }

  async onDelete(): Promise<void> {
    if (!this.doc || !this.canWrite || this.doc.deleted_at || this.acting) return;
    if (!this.confirmDialog) return;

    const target = this.doc;
    const confirmed = await this.confirmDialog.open({
      title: 'حذف مدرک',
      message: ARCHIVE_TEXTS.confirmDelete(target.title),
      type: 'danger',
      confirmText: ARCHIVE_TEXTS.remove,
      cancelText: 'انصراف',
    });
    if (confirmed !== true) return;

    this.acting = true;
    this.cdr.markForCheck();
    try {
      await firstValueFrom(this.archiveApi.remove(target.id));
      this.toast?.success('مدرک به حذف‌شده‌ها منتقل شد.');
      void this.router.navigate(['/app/archive'], {
        queryParams: { company: target.company },
      });
    } catch (err: any) {
      this.toast?.error(extractApiErrorMessage(err, 'حذف مدرک انجام نشد.'));
    } finally {
      this.acting = false;
      this.cdr.markForCheck();
    }
  }

  async onRestore(): Promise<void> {
    if (!this.doc || !this.canWrite || !this.doc.deleted_at || this.acting) return;

    const targetId = this.doc.id;
    this.acting = true;
    this.cdr.markForCheck();
    try {
      await firstValueFrom(this.archiveApi.restore(targetId));
      this.toast?.success('مدرک برگردانده شد.');
      this.loadDocument(targetId);
    } catch (err: any) {
      this.toast?.error(extractApiErrorMessage(err, 'برگرداندن مدرک انجام نشد.'));
    } finally {
      this.acting = false;
      this.cdr.markForCheck();
    }
  }

  goBack(): void {
    if (this.navHistory && (typeof this.navHistory.canGoBack !== 'function' || this.navHistory.canGoBack())) {
      this.navHistory.back();
    } else {
      const company = this.doc?.company ?? this.fallbackCompanyId;
      void this.router.navigate(['/app/archive'], {
        queryParams: company !== null ? { company } : {},
      });
    }
  }

  private loadVersions(id: number, seq: number): void {
    this.versionsLoading = true;
    this.cdr.markForCheck();
    this.archiveApi
      .versions(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (list) => {
          if (seq !== this.loadSeq) return;
          const items = Array.isArray(list) ? list : [];
          this.versionsList = [...items].sort(
            (a, b) => (b.version ?? 0) - (a.version ?? 0) || (b.id ?? 0) - (a.id ?? 0),
          );
          this.versionsLoading = false;
          this.cdr.markForCheck();
        },
        error: () => {
          if (seq !== this.loadSeq) return;
          this.versionsList = [];
          this.versionsLoading = false;
          this.cdr.markForCheck();
        },
      });
  }

  private resetNewVersionForm(): void {
    this.newVersionOpen = false;
    this.newVersionFile = null;
    this.newVersionIssueDate.setValue(null, { emitEvent: false });
    this.newVersionExpiryDate.setValue(null, { emitEvent: false });
    this.newVersionDescription = '';
    this.newVersionError = '';
  }
}
