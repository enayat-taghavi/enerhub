import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  HostListener,
  OnDestroy,
  OnInit,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormsModule, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { OrgStructureApiService } from '../../../../../core/api/org-structure-api.service';
import { AuthService } from '../../../../../core/auth/auth.service';
import { OrgProject, OrgProjectSection } from '../../../../../core/models/company.model';
import { isTouchDevice } from '../../../../../core/platform/platform';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';
import { DraftAttachment, FormDraft } from '../../../../../core/utils/form-draft';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { CommandCenterComponent } from '../../../../../shared/components/command-center/command-center.component';
import { DateInputComponent } from '../../../../../shared/components/date-input/date-input.component';
import { DraftRestoredBarComponent } from '../../../../../shared/components/draft-restored-bar/draft-restored-bar.component';
import { FileUploadComponent } from '../../../../../shared/components/file-upload/file-upload.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { CompanyArchiveApiService } from '../../../../../core/api/company-archive-api.service';
import {
  archiveTypeKey,
  parseArchiveTypeKey,
  typesForLevel,
} from '../../../../../core/models/company-archive.helpers';
import {
  ArchiveDocumentInput,
  ArchiveDocumentType,
  ArchiveLevel,
  ArchiveTypeConflict,
  ArchiveTypeScope,
} from '../../../../../core/models/company-archive.model';
import {
  ARCHIVE_LEVEL_LABELS,
  ARCHIVE_TEXTS,
} from '../../../../../core/models/company-archive.texts';
import {
  ARCHIVE_CONFIDENTIAL_SECTION,
  archiveSectionLevel,
  resolveArchiveCompanyId,
} from '../archive-access';
import { extractApiErrorMessage } from '../archive-helpers';
import { ArchiveDuplicateNoticeComponent, ArchiveNewTypeFormComponent } from '../archive-new-type-form/archive-new-type-form';
import { ArchiveOfflineBannerComponent } from '../archive-offline-banner/archive-offline-banner';

export interface ArchiveCreateFileRow {
  id: string;
  file: File;
  title: string;
  status: 'pending' | 'sending' | 'done' | 'failed';
  errorMessage: string;
}

interface ArchiveCreateDraft {
  level: ArchiveLevel;
  projectId: number | null;
  sectionId: number | null;
  typeKey: string;
  docNumber: string;
  issueDate: string | null;
  expiryDate: string | null;
  expiryToggledOpen: boolean;
  description: string;
  isConfidential: boolean;
}

const LEVELS: readonly ArchiveLevel[] = ['company', 'project', 'section'];
const NEW_TYPE_OPTION = '__new__';
const OFFLINE_QUEUED_TOAST = 'در صف ارسال ماند؛ با برگشت اتصال فرستاده می‌شود.';

function parsePositiveInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return /^\d+$/.test(trimmed) && Number(trimmed) > 0 ? Number(trimmed) : null;
}

function defaultTitleFromFilename(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function unwrapArray<T>(response: T[] | { results?: T[] } | null | undefined): T[] {
  if (Array.isArray(response)) return response;
  if (response && Array.isArray(response.results)) return response.results;
  return [];
}

/** صفحهٔ «افزودن مدرک» در مسیر `/app/archive/new`. */
@Component({
  selector: 'app-archive-create-page',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    CommandCenterComponent,
    ActionButtonComponent,
    DateInputComponent,
    DraftRestoredBarComponent,
    FileUploadComponent,
    SvgIconDirective,
    ArchiveNewTypeFormComponent,
    ArchiveDuplicateNoticeComponent,
    ArchiveOfflineBannerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './archive-create-page.html',
})
export class ArchiveCreatePageComponent implements OnInit, OnDestroy {
  private readonly archiveApi = inject(CompanyArchiveApiService);
  private readonly orgApi = inject(OrgStructureApiService);
  private readonly activeCompanyService = inject(ActiveCompanyService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly navHistory = inject(NavigationHistoryService, { optional: true });
  private readonly toast = inject(ToastService, { optional: true });
  private readonly auth = inject(AuthService, { optional: true });
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly network = inject(NetworkStatusService, { optional: true }) ?? NetworkStatusService.getInstance();

  readonly texts = ARCHIVE_TEXTS;
  readonly levelLabels = ARCHIVE_LEVEL_LABELS;
  readonly levels = LEVELS;
  readonly newTypeOptionValue = NEW_TYPE_OPTION;

  companyId: number | null = null;
  companyName = '';
  canWrite = false;
  canWriteConfidential = false;

  level: ArchiveLevel = 'company';
  projectId: number | null = null;
  sectionId: number | null = null;
  selectedTypeKey = '';
  docNumber = '';
  description = '';
  isConfidential = false;
  expiryToggledOpen = false;

  readonly issueDateControl = new FormControl<string | null>(null);
  readonly expiryDateControl = new FormControl<string | null>(null);

  allTypes: ArchiveDocumentType[] = [];
  typesLoading = false;
  projects: OrgProject[] = [];
  projectsLoading = false;
  sections: OrgProjectSection[] = [];
  sectionsLoading = false;

  showNewTypeBox = false;
  newTypeTitle = '';
  newTypeScope: ArchiveTypeScope = 'all';
  newTypeHasExpiry = false;
  creatingType = false;
  newTypeError = '';
  typeDuplicateNotice = '';
  private previousTypeKey = '';

  fileRows: ArchiveCreateFileRow[] = [];
  validationError = '';
  submitting = false;

  private fileRowSeq = 0;
  private sectionsRequestSeq = 0;
  private lastRouteKey: string | null = null;

  readonly draft = new FormDraft<ArchiveCreateDraft>({
    form: 'archive-create',
    recordId: () => this.companyId,
    userId: () => this.auth?.user?.()?.id,
    snapshot: () => ({
      level: this.level,
      projectId: this.projectId,
      sectionId: this.sectionId,
      typeKey: this.selectedTypeKey === NEW_TYPE_OPTION ? this.previousTypeKey : this.selectedTypeKey,
      docNumber: this.docNumber,
      issueDate: this.issueDateControl.value,
      expiryDate: this.expiryDateControl.value,
      expiryToggledOpen: this.expiryToggledOpen,
      description: this.description,
      isConfidential: this.isConfidential,
    }),
    apply: (value) => {
      this.level = value.level || 'company';
      this.projectId = value.projectId ?? null;
      this.sectionId = value.sectionId ?? null;
      this.selectedTypeKey = value.typeKey || '';
      this.docNumber = value.docNumber || '';
      this.issueDateControl.setValue(value.issueDate ?? null, { emitEvent: false });
      this.expiryDateControl.setValue(value.expiryDate ?? null, { emitEvent: false });
      this.expiryToggledOpen = !!value.expiryToggledOpen;
      this.description = value.description || '';
      this.isConfidential = this.canWriteConfidential ? !!value.isConfidential : false;
      if (this.companyId && this.projectId && (this.level === 'project' || this.level === 'section')) {
        this.loadSections(this.projectId, true);
      }
      this.cdr.markForCheck();
    },
    reset: () => {
      this.resetFormFields();
      this.fileRows = [];
      this.validationError = '';
      this.typeDuplicateNotice = '';
      this.showNewTypeBox = false;
      this.cdr.markForCheck();
      if (this.companyId && this.canWrite) {
        this.draft.start();
      }
    },
    attachments: {
      snapshot: (): DraftAttachment[] =>
        this.fileRows
          .filter((row) => row.status !== 'done')
          .map((row) => ({
            id: row.id,
            name: row.file.name,
            type: row.file.type,
            blob: row.file,
            meta: { title: row.title },
          })),
      apply: (items: DraftAttachment[]) => {
        this.fileRows = items.map((item) => {
          const file = new File([item.blob], item.name, { type: item.type });
          const savedTitle = (item.meta as { title?: string } | null)?.title;
          return {
            id: item.id,
            file,
            title: typeof savedTitle === 'string' ? savedTitle : defaultTitleFromFilename(item.name),
            status: 'pending',
            errorMessage: '',
          };
        });
        this.cdr.markForCheck();
      },
    },
  });

  get isTouch(): boolean {
    return isTouchDevice();
  }

  get availableTypes(): ArchiveDocumentType[] {
    return typesForLevel(this.allTypes, this.level);
  }

  get selectedType(): ArchiveDocumentType | null {
    if (!this.selectedTypeKey || this.selectedTypeKey === NEW_TYPE_OPTION) return null;
    return this.availableTypes.find((t) => archiveTypeKey(t) === this.selectedTypeKey) ?? null;
  }

  get isExpiryVisible(): boolean {
    return !!this.selectedType?.has_expiry || this.expiryToggledOpen || !!this.expiryDateControl.value;
  }

  readonly typeOptionKey = archiveTypeKey;

  ngOnInit(): void {
    this.route.queryParams
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const requestedCompany = parsePositiveInt(params['company']);
        const resolvedCompany = resolveArchiveCompanyId(this.activeCompanyService, requestedCompany);
        const rawLevel = params['level'];
        const requestedProject = parsePositiveInt(params['project']);
        const requestedSection = parsePositiveInt(params['section']);
        const nextLevel: ArchiveLevel =
          rawLevel === 'company' || rawLevel === 'project' || rawLevel === 'section'
            ? rawLevel
            : requestedSection
              ? 'section'
              : requestedProject
                ? 'project'
                : 'company';

        const routeKey = `${resolvedCompany ?? ''}:${nextLevel}:${requestedProject ?? ''}:${requestedSection ?? ''}`;
        if (routeKey === this.lastRouteKey) {
          return;
        }
        this.lastRouteKey = routeKey;

        this.companyId = resolvedCompany;
        this.companyName = this.resolveCompanyName(resolvedCompany);
        this.canWrite =
          resolvedCompany !== null &&
          archiveSectionLevel(this.activeCompanyService, resolvedCompany) === 'write';
        this.canWriteConfidential =
          resolvedCompany !== null &&
          archiveSectionLevel(this.activeCompanyService, resolvedCompany, ARCHIVE_CONFIDENTIAL_SECTION) === 'write';

        this.resetFormFields();
        this.level = nextLevel;
        this.projectId = nextLevel === 'project' || nextLevel === 'section' ? requestedProject : null;
        this.sectionId = nextLevel === 'section' ? requestedSection : null;
        this.fileRows = [];
        this.validationError = '';
        this.typeDuplicateNotice = '';
        this.showNewTypeBox = false;
        this.sections = [];

        if (this.canWrite && this.companyId !== null) {
          this.loadTypes(this.companyId);
          this.loadProjects(this.companyId);
          if (this.projectId !== null) {
            this.loadSections(this.projectId, true);
          } else if (this.sectionId !== null) {
            this.resolveProjectFromSection(this.companyId, this.sectionId);
          }
          const restored = this.draft.start();
          if (!restored && !rawLevel && requestedProject === null && requestedSection === null) {
            this.prefillFromMySections(this.companyId, routeKey);
          }
        }
        this.cdr.markForCheck();
      });
  }

  @HostListener('input')
  @HostListener('change')
  @HostListener('click')
  onDraftActivity(): void {
    this.draft.touch();
  }

  ngOnDestroy(): void {
    this.draft.destroy();
  }

  setLevel(level: ArchiveLevel): void {
    if (this.level === level) return;
    this.level = level;
    if (level === 'company') {
      this.projectId = null;
      this.sectionId = null;
      this.sections = [];
    } else if (level === 'project') {
      this.sectionId = null;
    } else if (level === 'section' && this.projectId !== null && this.sections.length === 0) {
      this.loadSections(this.projectId, true);
    }

    if (
      this.selectedTypeKey &&
      this.selectedTypeKey !== NEW_TYPE_OPTION &&
      !this.availableTypes.some((t) => archiveTypeKey(t) === this.selectedTypeKey)
    ) {
      this.selectedTypeKey = '';
    }
    this.validationError = '';
    this.draft.touch();
    this.cdr.markForCheck();
  }

  onProjectChange(rawProjectId: unknown): void {
    const nextProjectId = parsePositiveInt(rawProjectId);
    this.projectId = nextProjectId;
    this.sectionId = null;
    this.sections = [];
    if (nextProjectId !== null && this.companyId !== null) {
      this.loadSections(nextProjectId, false);
    }
    this.validationError = '';
    this.draft.touch();
    this.cdr.markForCheck();
  }

  onSectionChange(rawSectionId: unknown): void {
    this.sectionId = parsePositiveInt(rawSectionId);
    this.validationError = '';
    this.draft.touch();
    this.cdr.markForCheck();
  }

  onTypeSelectChange(nextKey: string): void {
    this.typeDuplicateNotice = '';
    this.validationError = '';
    if (nextKey === NEW_TYPE_OPTION) {
      this.openNewTypeBox();
      return;
    }
    this.selectedTypeKey = nextKey;
    this.previousTypeKey = nextKey;
    this.showNewTypeBox = false;
    this.draft.touch();
    this.cdr.markForCheck();
  }

  openNewTypeBox(): void {
    if (this.selectedTypeKey && this.selectedTypeKey !== NEW_TYPE_OPTION) {
      this.previousTypeKey = this.selectedTypeKey;
    }
    this.selectedTypeKey = NEW_TYPE_OPTION;
    this.showNewTypeBox = true;
    this.newTypeTitle = '';
    this.newTypeScope = 'all';
    this.newTypeHasExpiry = false;
    this.newTypeError = '';
    this.typeDuplicateNotice = '';
    this.cdr.markForCheck();
  }

  cancelNewTypeBox(): void {
    this.showNewTypeBox = false;
    this.newTypeError = '';
    this.selectedTypeKey = this.previousTypeKey || '';
    this.cdr.markForCheck();
  }

  selectExistingType(type: ArchiveDocumentType): void {
    if (!type.is_active) return;
    this.ensureTypeInList(type);
    if (type.levels.length > 0 && !type.levels.includes(this.level)) {
      this.level = type.levels[0];
      if (this.level === 'company') {
        this.projectId = null;
        this.sectionId = null;
        this.sections = [];
      } else if (this.level === 'project') {
        this.sectionId = null;
      }
    }
    const key = archiveTypeKey(type);
    this.selectedTypeKey = key;
    this.previousTypeKey = key;
    this.showNewTypeBox = false;
    this.newTypeError = '';
    this.typeDuplicateNotice = '';
    this.draft.touch();
    this.cdr.markForCheck();
  }

  async createInlineType(): Promise<void> {
    if (this.creatingType || this.companyId === null) return;
    const title = this.newTypeTitle.trim();
    if (!title) {
      this.newTypeError = 'عنوان نوع مدرک را وارد کنید.';
      this.cdr.markForCheck();
      return;
    }

    this.creatingType = true;
    this.newTypeError = '';
    this.typeDuplicateNotice = '';
    this.cdr.markForCheck();

    try {
      const created = await firstValueFrom(
        this.archiveApi.createType({
          company: this.companyId,
          title,
          level_scope: this.newTypeScope,
          has_expiry: this.newTypeHasExpiry,
        }),
      );
      this.selectCreatedOrExistingType(created);
      this.toast?.success(`نوع «${created.title}» ساخته شد.`);
    } catch (err: any) {
      const conflict = err?.error as ArchiveTypeConflict | undefined;
      if (err?.status === 409 && conflict?.existing) {
        const existing = conflict.existing;
        this.selectCreatedOrExistingType(existing);
        this.typeDuplicateNotice = ARCHIVE_TEXTS.duplicateType(existing.title);
        this.toast?.warning(this.typeDuplicateNotice);
      } else {
        this.newTypeError = extractApiErrorMessage(err, 'ساخت نوع تازه انجام نشد.');
      }
    } finally {
      this.creatingType = false;
      this.cdr.markForCheck();
    }
  }

  toggleExpiryField(): void {
    this.expiryToggledOpen = !this.expiryToggledOpen;
    if (!this.expiryToggledOpen) {
      this.expiryDateControl.setValue(null);
    }
    this.draft.touch();
    this.cdr.markForCheck();
  }

  onFilesAdded(files: File[]): void {
    if (!files?.length) return;
    const newRows: ArchiveCreateFileRow[] = files.map((file) => ({
      id: `f_${++this.fileRowSeq}_${Date.now()}`,
      file,
      title: defaultTitleFromFilename(file.name),
      status: 'pending',
      errorMessage: '',
    }));
    this.fileRows = [...this.fileRows, ...newRows];
    this.validationError = '';
    this.draft.touch();
    this.cdr.markForCheck();
  }

  onSingleFileAdded(file: File | null): void {
    if (!file) return;
    this.onFilesAdded([file]);
  }

  removeFileRow(rowId: string): void {
    this.fileRows = this.fileRows.filter((r) => r.id !== rowId);
    this.draft.touch();
    this.cdr.markForCheck();
  }

  onRowTitleChange(): void {
    this.validationError = '';
    this.draft.touch();
  }

  async submit(): Promise<void> {
    if (this.submitting || !this.canWrite || this.companyId === null) return;

    this.validationError = '';

    if (!this.selectedTypeKey || this.selectedTypeKey === NEW_TYPE_OPTION) {
      this.validationError = 'لطفاً نوع مدرک را انتخاب کنید.';
      this.cdr.markForCheck();
      return;
    }
    if ((this.level === 'project' || this.level === 'section') && !this.projectId) {
      this.validationError = 'برای این سطح، انتخاب پروژه الزامی است.';
      this.cdr.markForCheck();
      return;
    }
    if (this.level === 'section' && !this.sectionId) {
      this.validationError = 'برای سطح بخش، انتخاب بخش الزامی است.';
      this.cdr.markForCheck();
      return;
    }
    if (this.issueDateControl.errors?.['dateInvalid'] || this.expiryDateControl.errors?.['dateInvalid']) {
      this.validationError = 'تاریخ واردشده معتبر نیست.';
      this.cdr.markForCheck();
      return;
    }

    const issueDate = this.issueDateControl.value;
    const expiryDate = this.expiryDateControl.value;
    if (issueDate && expiryDate && issueDate > expiryDate) {
      this.validationError = 'تاریخ صدور نمی‌تواند پس از تاریخ انقضا باشد.';
      this.cdr.markForCheck();
      return;
    }

    if (this.fileRows.length === 0) {
      this.validationError = 'دست‌کم یک فایل برای ثبت مدرک انتخاب کنید.';
      this.cdr.markForCheck();
      return;
    }

    const emptyTitleRow = this.fileRows.find((r) => r.status !== 'done' && !r.title.trim());
    if (emptyTitleRow) {
      this.validationError = 'عنوان همهٔ فایل‌ها باید پر باشد.';
      this.cdr.markForCheck();
      return;
    }

    const { document_type, custom_type } = parseArchiveTypeKey(this.selectedTypeKey);
    const sharedFields = {
      company: this.companyId,
      document_type,
      custom_type,
      project: this.level === 'project' || this.level === 'section' ? this.projectId : null,
      section: this.level === 'section' ? this.sectionId : null,
      doc_number: this.docNumber.trim() || undefined,
      issue_date: issueDate || null,
      expiry_date: expiryDate || null,
      is_confidential: this.canWriteConfidential ? this.isConfidential : false,
      description: this.description.trim() || undefined,
    };

    this.submitting = true;
    let anyQueued = !this.network.isOnline;
    this.cdr.markForCheck();

    try {
      for (const row of this.fileRows) {
        if (row.status === 'done') continue;
        row.status = 'sending';
        row.errorMessage = '';
        this.cdr.markForCheck();

        const payload: ArchiveDocumentInput = {
          ...sharedFields,
          title: row.title.trim(),
          file: row.file,
        };

        try {
          const created = await firstValueFrom(this.archiveApi.create(payload));
          if (created?._offlinePending) {
            anyQueued = true;
          }
          row.status = 'done';
        } catch (err: any) {
          row.status = 'failed';
          row.errorMessage = extractApiErrorMessage(err, 'ثبت این فایل انجام نشد.');
        }
        this.cdr.markForCheck();
      }

      const allDone = this.fileRows.every((r) => r.status === 'done');
      if (allDone) {
        this.draft.finish();
        if (anyQueued || !this.network.isOnline) {
          this.toast?.info(OFFLINE_QUEUED_TOAST);
        } else {
          this.toast?.success(
            this.fileRows.length > 1 ? 'مدارک با موفقیت ثبت شدند.' : 'مدرک با موفقیت ثبت شد.',
          );
        }
        this.navigateToList();
      } else {
        this.draft.touch();
      }
    } finally {
      this.submitting = false;
      this.cdr.markForCheck();
    }
  }

  goBack(): void {
    if (this.navHistory && (typeof this.navHistory.canGoBack !== 'function' || this.navHistory.canGoBack())) {
      this.navHistory.back();
    } else {
      this.navigateToList();
    }
  }

  private navigateToList(): void {
    void this.router.navigate(['/app/archive'], {
      queryParams: this.companyId !== null ? { company: this.companyId } : {},
    });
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

  private loadTypes(companyId: number): void {
    this.typesLoading = true;
    this.cdr.markForCheck();
    this.archiveApi
      .listTypes(companyId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (types) => {
          this.allTypes = unwrapArray(types);
          this.typesLoading = false;
          this.cdr.markForCheck();
        },
        error: () => {
          this.typesLoading = false;
          this.cdr.markForCheck();
        },
      });
  }

  private loadProjects(companyId: number): void {
    this.projectsLoading = true;
    this.cdr.markForCheck();
    this.archiveApi
      .getProjects({ is_active: true }, companyId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (projects) => {
          this.projects = unwrapArray(projects);
          this.projectsLoading = false;
          this.cdr.markForCheck();
        },
        error: () => {
          this.projectsLoading = false;
          this.cdr.markForCheck();
        },
      });
  }

  private loadSections(projectId: number, preserveSelection: boolean): void {
    const seq = ++this.sectionsRequestSeq;
    this.sectionsLoading = true;
    if (!preserveSelection) {
      this.sectionId = null;
    }
    this.cdr.markForCheck();
    this.archiveApi
      .getSections({ project_id: projectId, is_active: true }, this.companyId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (sections) => {
          if (seq !== this.sectionsRequestSeq) return;
          this.sections = unwrapArray(sections);
          this.sectionsLoading = false;
          this.cdr.markForCheck();
        },
        error: () => {
          if (seq !== this.sectionsRequestSeq) return;
          this.sections = [];
          this.sectionsLoading = false;
          this.cdr.markForCheck();
        },
      });
  }

  /**
   * طرح ۴.۷: پروژه و بخش از انتساب فعال کاربر، فقط اگر یکی باشد. یک بخش ⇒ سطح بخش؛
   * چند بخش در یک پروژه ⇒ سطح پروژه؛ بیشتر ⇒ دست نمی‌خورد. پیش‌نویس یا انتخاب کاربر بر آن برتری دارد.
   */
  private prefillFromMySections(companyId: number, routeKey: string): void {
    this.orgApi
      .getMySections(companyId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          const untouched =
            routeKey === this.lastRouteKey && this.level === 'company' && this.projectId === null && !this.draft.restored();
          if (!untouched) return;
          const mine = unwrapArray(res);
          const projects = new Set(mine.map((s) => s.project_id ?? s.project).filter((p): p is number => !!p));
          if (projects.size !== 1) return;
          const projectId = projects.values().next().value as number;
          this.projectId = projectId;
          if (mine.length === 1) {
            this.level = 'section';
            this.sectionId = mine[0].id ?? null;
          } else {
            this.level = 'project';
          }
          this.loadSections(projectId, true);
          this.cdr.markForCheck();
        },
        error: () => {},
      });
  }

  private resolveProjectFromSection(companyId: number, sectionId: number): void {
    this.archiveApi
      .getSections({ is_active: true }, companyId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (sections) => {
          const all = unwrapArray(sections);
          const match = all.find((s) => s.id === sectionId);
          if (match) {
            const parentProject = match.project_id ?? match.project;
            this.projectId = parentProject ?? null;
            this.sections = parentProject ? all.filter((s) => (s.project_id ?? s.project) === parentProject) : all;
            this.cdr.markForCheck();
          }
        },
        error: () => {},
      });
  }

  private ensureTypeInList(type: ArchiveDocumentType): void {
    const key = archiveTypeKey(type);
    const exists = this.allTypes.some((t) => archiveTypeKey(t) === key);
    if (!exists) {
      this.allTypes = [...this.allTypes, type];
    }
  }

  private selectCreatedOrExistingType(type: ArchiveDocumentType): void {
    this.ensureTypeInList(type);
    if (type.levels.length > 0 && !type.levels.includes(this.level)) {
      this.level = type.levels[0];
      if (this.level === 'company') {
        this.projectId = null;
        this.sectionId = null;
        this.sections = [];
      } else if (this.level === 'project') {
        this.sectionId = null;
      }
    }
    const key = archiveTypeKey(type);
    this.selectedTypeKey = key;
    this.previousTypeKey = key;
    this.showNewTypeBox = false;
    this.newTypeError = '';
    this.draft.touch();
  }

  private resetFormFields(): void {
    this.selectedTypeKey = '';
    this.previousTypeKey = '';
    this.docNumber = '';
    this.description = '';
    this.isConfidential = false;
    this.expiryToggledOpen = false;
    this.issueDateControl.setValue(null, { emitEvent: false });
    this.expiryDateControl.setValue(null, { emitEvent: false });
  }
}
