import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  OnInit,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { CommandCenterComponent } from '../../../../../shared/components/command-center/command-center.component';
import { DataTableComponent, TableColumnDirective } from '../../../../../shared/components/data-table/data-table.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { OnlineOnlyDirective } from '../../../../../shared/directives/online-only.directive';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { CompanyArchiveApiService } from '../../../../../core/api/company-archive-api.service';
import { archiveTypeKey, findSimilarTypes } from '../../../../../core/models/company-archive.helpers';
import {
  ArchiveDocumentType,
  ArchiveLevel,
  ArchiveTypeConflict,
  ArchiveTypeScope,
} from '../../../../../core/models/company-archive.model';
import {
  ARCHIVE_LEVEL_LABELS,
  ARCHIVE_TEXTS,
  ARCHIVE_TYPE_SCOPE_LABELS,
} from '../../../../../core/models/company-archive.texts';
import { archiveSectionLevel, resolveArchiveCompanyId } from '../archive-access';
import { archiveLoadErrorMessage, extractApiErrorMessage } from '../archive-helpers';
import { ArchiveNewTypeFormComponent } from '../archive-new-type-form/archive-new-type-form';
import { ArchiveOfflineBannerComponent } from '../archive-offline-banner/archive-offline-banner';

/** ردیف جدول نوع‌ها: نوع به‌همراه کلید یکتا (نوع‌های ثابت شناسه ندارند). */
export type ArchiveTypeRow = ArchiveDocumentType & { key: string };

function parsePositiveInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return /^\d+$/.test(trimmed) && Number(trimmed) > 0 ? Number(trimmed) : null;
}

/** صفحهٔ مدیریت «نوع‌های مدرک» شرکت در مسیر `/app/archive/types`. */
@Component({
  selector: 'app-archive-types-page',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    CommandCenterComponent,
    ActionButtonComponent,
    DataTableComponent,
    TableColumnDirective,
    OnlineOnlyDirective,
    SvgIconDirective,
    ArchiveNewTypeFormComponent,
    ArchiveOfflineBannerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './archive-types-page.html',
})
export class ArchiveTypesPageComponent implements OnInit {
  private readonly archiveApi = inject(CompanyArchiveApiService);
  private readonly activeCompanyService = inject(ActiveCompanyService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly navHistory = inject(NavigationHistoryService, { optional: true });
  private readonly toast = inject(ToastService, { optional: true });
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  readonly texts = ARCHIVE_TEXTS;
  readonly scopeLabels = ARCHIVE_TYPE_SCOPE_LABELS;
  readonly levelLabels = ARCHIVE_LEVEL_LABELS;
  private readonly network = inject(NetworkStatusService, { optional: true }) ?? NetworkStatusService.getInstance();

  companyId: number | null = null;
  companyName = '';
  canRead = false;
  canWrite = false;

  /** نوع‌ها به‌ترتیب نمایش (ثابت‌ها نخست) با کلید ردیف؛ با هر تغییر `allTypes` ساخته می‌شود. */
  typeRows: ArchiveTypeRow[] = [];
  highlightKeys: ReadonlySet<string> | null = null;
  loading = false;
  loadError = '';

  newTitle = '';
  newScope: ArchiveTypeScope = 'all';
  newHasExpiry = false;
  creating = false;
  createError = '';
  duplicateMessage = '';

  editingTypeId: number | null = null;
  editingTitle = '';
  renameError = '';
  savingTypeId: number | null = null;

  private loadSeq = 0;

  private allTypesValue: ArchiveDocumentType[] = [];
  private highlightedKey = '';

  get allTypes(): ArchiveDocumentType[] {
    return this.allTypesValue;
  }

  set allTypes(types: ArchiveDocumentType[]) {
    this.allTypesValue = types;
    const ordered = [...types.filter((t) => t.is_builtin), ...types.filter((t) => !t.is_builtin)];
    this.typeRows = ordered.map((t) => ({ ...t, key: archiveTypeKey(t) }));
  }

  get highlightedTypeKey(): string {
    return this.highlightedKey;
  }

  set highlightedTypeKey(key: string) {
    this.highlightedKey = key;
    this.highlightKeys = key ? new Set([key]) : null;
  }

  get isOffline(): boolean {
    return !this.network.isOnline;
  }

  scopeLabel(levels: ArchiveLevel[]): string {
    if (!levels || levels.length === 0) return '—';
    const hasCompany = levels.includes('company');
    const hasProject = levels.includes('project');
    const hasSection = levels.includes('section');
    if (hasCompany && hasProject && hasSection) return this.scopeLabels.all;
    if (hasCompany && hasProject && !hasSection) {
      return `${this.levelLabels.company} و ${this.levelLabels.project}`;
    }
    if (hasCompany && !hasProject && !hasSection) return this.scopeLabels.company;
    if (!hasCompany && (hasProject || hasSection)) return this.scopeLabels.project;
    return levels.map((lvl) => this.levelLabels[lvl]).join('، ');
  }

  ngOnInit(): void {
    this.route.queryParams
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const requested = parsePositiveInt(params['company']);
        const resolved = resolveArchiveCompanyId(this.activeCompanyService, requested);
        this.companyId = resolved;
        this.companyName = this.resolveCompanyName(resolved);
        const access = archiveSectionLevel(this.activeCompanyService, resolved);
        this.canRead = resolved !== null && access !== 'none';
        this.canWrite = resolved !== null && access === 'write';
        this.editingTypeId = null;
        this.editingTitle = '';
        this.duplicateMessage = '';
        this.createError = '';
        this.highlightedTypeKey = '';

        if (this.canRead && resolved !== null) {
          this.loadTypes(resolved);
        } else {
          this.allTypes = [];
          this.loading = false;
          this.loadError = '';
          this.cdr.markForCheck();
        }
      });
  }

  retry(): void {
    if (this.companyId !== null && this.canRead) {
      this.loadTypes(this.companyId);
    }
  }

  onNewTitleInput(): void {
    this.createError = '';
    this.duplicateMessage = '';
    this.highlightedTypeKey = '';
  }

  focusExistingType(type: ArchiveDocumentType): void {
    this.highlightedTypeKey = archiveTypeKey(type);
    if (findSimilarTypes([type], this.newTitle).exact) {
      this.duplicateMessage = ARCHIVE_TEXTS.duplicateType(type.title);
    }
    this.cdr.markForCheck();
  }

  async createType(): Promise<void> {
    if (!this.canWrite || this.companyId === null || this.creating) return;

    const title = this.newTitle.trim();
    this.createError = '';
    this.duplicateMessage = '';
    if (!title) {
      this.createError = 'عنوان نوع مدرک را وارد کنید.';
      this.cdr.markForCheck();
      return;
    }

    this.creating = true;
    this.cdr.markForCheck();

    try {
      const created = await firstValueFrom(
        this.archiveApi.createType({
          company: this.companyId,
          title,
          level_scope: this.newScope,
          has_expiry: this.newHasExpiry,
        }),
      );
      this.ensureTypeInList(created);
      this.highlightedTypeKey = archiveTypeKey(created);
      this.newTitle = '';
      this.newScope = 'all';
      this.newHasExpiry = false;
      this.toast?.success(`نوع «${created.title}» ساخته شد.`);
    } catch (err: any) {
      const conflict = err?.error as ArchiveTypeConflict | undefined;
      if (err?.status === 409 && conflict?.existing) {
        const existing = conflict.existing;
        this.ensureTypeInList(existing);
        this.highlightedTypeKey = archiveTypeKey(existing);
        this.duplicateMessage = ARCHIVE_TEXTS.duplicateType(existing.title);
        this.toast?.warning(this.duplicateMessage);
      } else {
        this.createError = extractApiErrorMessage(err, 'ساخت نوع تازه انجام نشد.');
      }
    } finally {
      this.creating = false;
      this.cdr.markForCheck();
    }
  }

  startRename(type: ArchiveDocumentType): void {
    if (!this.canWrite || type.is_builtin || type.id === null) return;
    this.editingTypeId = type.id;
    this.editingTitle = type.title;
    this.renameError = '';
    this.cdr.markForCheck();
  }

  cancelRename(): void {
    this.editingTypeId = null;
    this.editingTitle = '';
    this.renameError = '';
    this.cdr.markForCheck();
  }

  async saveRename(type: ArchiveDocumentType): Promise<void> {
    if (!this.canWrite || type.is_builtin || type.id === null || this.savingTypeId === type.id) return;

    const trimmed = this.editingTitle.trim();
    if (!trimmed) {
      this.renameError = 'عنوان نمی‌تواند خالی باشد.';
      this.cdr.markForCheck();
      return;
    }
    if (trimmed === type.title) {
      this.cancelRename();
      return;
    }

    this.savingTypeId = type.id;
    this.renameError = '';
    this.cdr.markForCheck();

    try {
      const updated = await firstValueFrom(
        this.archiveApi.updateType(type.id, { title: trimmed }),
      );
      this.replaceType(type.id, updated);
      this.editingTypeId = null;
      this.editingTitle = '';
      this.toast?.success('نام نوع به‌روزرسانی شد.');
    } catch (err: any) {
      const conflict = err?.error as ArchiveTypeConflict | undefined;
      if (err?.status === 409 && conflict?.existing) {
        this.renameError = ARCHIVE_TEXTS.duplicateType(conflict.existing.title);
      } else {
        this.renameError = extractApiErrorMessage(err, 'تغییر نام نوع انجام نشد.');
      }
    } finally {
      this.savingTypeId = null;
      this.cdr.markForCheck();
    }
  }

  async toggleActive(type: ArchiveDocumentType): Promise<void> {
    if (!this.canWrite || type.is_builtin || type.id === null || this.savingTypeId === type.id) return;

    this.savingTypeId = type.id;
    this.cdr.markForCheck();
    try {
      const updated = await firstValueFrom(
        this.archiveApi.updateType(type.id, { is_active: !type.is_active }),
      );
      this.replaceType(type.id, updated);
      this.toast?.success(updated.is_active ? 'نوع فعال شد.' : 'نوع غیرفعال شد.');
    } catch (err: any) {
      this.toast?.error(extractApiErrorMessage(err, 'تغییر وضعیت نوع انجام نشد.'));
    } finally {
      this.savingTypeId = null;
      this.cdr.markForCheck();
    }
  }

  goBack(): void {
    if (this.navHistory && (typeof this.navHistory.canGoBack !== 'function' || this.navHistory.canGoBack())) {
      this.navHistory.back();
    } else {
      void this.router.navigate(['/app/archive'], {
        queryParams: this.companyId !== null ? { company: this.companyId } : {},
      });
    }
  }

  private loadTypes(companyId: number): void {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.loadError = '';
    this.cdr.markForCheck();

    this.archiveApi
      .listTypes(companyId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (list) => {
          if (seq !== this.loadSeq) return;
          this.allTypes = Array.isArray(list) ? list : [];
          this.loading = false;
          this.cdr.markForCheck();
        },
        error: (err) => {
          if (seq !== this.loadSeq) return;
          this.allTypes = [];
          this.loading = false;
          this.loadError = archiveLoadErrorMessage(err, 'بارگذاری فهرست نوع‌های مدرک انجام نشد.');
          this.cdr.markForCheck();
        },
      });
  }

  private ensureTypeInList(type: ArchiveDocumentType): void {
    const key = archiveTypeKey(type);
    const idx = this.allTypes.findIndex((t) => archiveTypeKey(t) === key);
    if (idx >= 0) {
      const copy = [...this.allTypes];
      copy[idx] = type;
      this.allTypes = copy;
    } else {
      this.allTypes = [...this.allTypes, type];
    }
  }

  private replaceType(id: number, updated: ArchiveDocumentType): void {
    this.allTypes = this.allTypes.map((t) => (!t.is_builtin && t.id === id ? updated : t));
  }

  private resolveCompanyName(companyId: number | null): string {
    if (companyId === null) return '';
    const manageable = this.activeCompanyService.manageableCompanies?.() ?? [];
    const fromManageable = manageable.find((c) => c.id === companyId);
    if (fromManageable?.name) return fromManageable.name;
    const fromAvailable = this.activeCompanyService.availableCompanies?.find((c) => c.id === companyId);
    if (fromAvailable?.name) return fromAvailable.name;
    const active = this.activeCompanyService.activeCompany;
    return active?.id === companyId ? active.name : '';
  }
}
