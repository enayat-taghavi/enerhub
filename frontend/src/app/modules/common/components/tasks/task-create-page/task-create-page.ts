import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../../../../core/auth/auth.service';
import { OrgStructureApiService } from '../../../../../core/api/org-structure-api.service';
import { Company, OrgProjectSection } from '../../../../../core/models/company.model';
import {
  TASK_MESSAGES,
  TASK_PRIORITY_LABELS,
  TaskMessagePreview,
  TaskPerson,
  TaskPriority,
} from '../../../../../core/models/tasks.model';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';
import { TasksService } from '../../../../../core/services/tasks.service';
import { toGregorianDay } from '../../../../../core/utils/date-utils';
import { FormDraft } from '../../../../../core/utils/form-draft';
import { DraftRestoredBarComponent } from '../../../../../shared/components/draft-restored-bar/draft-restored-bar.component';
import { faNumber } from '../../../../../core/utils/fa-number';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { CommandCenterComponent } from '../../../../../shared/components/command-center/command-center.component';
import { DateInputComponent } from '../../../../../shared/components/date-input/date-input.component';
import { FileUploadComponent } from '../../../../../shared/components/file-upload/file-upload.component';
import { LoadingSkeletonComponent } from '../../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { ToggleSwitchComponent } from '../../../../../shared/components/toggle-switch/toggle-switch.component';
import { VoiceRecorderComponent } from '../../../../../shared/components/voice-recorder/voice-recorder.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { pickedDateTime } from '../../communications/chat-drawer/chat-reminder-presets';

const MAX_ASSIGNEES = 20;
const MAX_FILES = 10;
const MAX_FILE_SIZE_MB = 10;
const TITLE_MAX_LENGTH = 200;
const DESCRIPTION_MAX_LENGTH = 4000;

interface TaskCreateDraft {
  form: {
    companyId: number | null;
    sectionId: number | null;
    title: string;
    description: string;
    priority: TaskPriority;
    dueDate: string | null;
    dueTime: string;
    needsApproval: boolean;
  };
  assignees: TaskPerson[];
}

export interface TaskDuePreset {
  key: 'today' | 'tomorrow' | 'plus3d';
  label: string;
  offsetDays: number;
}

/**
 * صفحهٔ ساخت کار تازه (از منو یا از پیام چت با `fromMessage`).
 */
@Component({
  selector: 'app-task-create-page',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    CommandCenterComponent,
    ActionButtonComponent,
    DateInputComponent,
    VoiceRecorderComponent,
    FileUploadComponent,
    ToggleSwitchComponent,
    LoadingSkeletonComponent,
    SvgIconDirective,
    DraftRestoredBarComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './task-create-page.html',
})
export class TaskCreatePageComponent implements OnInit, OnDestroy {
  private readonly tasksService = inject(TasksService);
  private readonly activeCompany = inject(ActiveCompanyService);
  private readonly orgApi = inject(OrgStructureApiService, { optional: true });
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly navHistory = inject(NavigationHistoryService, { optional: true });
  private readonly toast = inject(ToastService, { optional: true });
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly hostEl = inject(ElementRef<HTMLElement>);

  @ViewChild(VoiceRecorderComponent) voiceRecorder?: VoiceRecorderComponent;
  @ViewChild(DateInputComponent) dueDateInput?: DateInputComponent;
  @ViewChild('assigneePickerRef') assigneePickerRef?: ElementRef<HTMLElement>;

  readonly TASK_PRIORITY_LABELS = TASK_PRIORITY_LABELS;
  readonly maxAssignees = MAX_ASSIGNEES;
  readonly maxFiles = MAX_FILES;
  readonly maxFileSizeMb = MAX_FILE_SIZE_MB;
  readonly titleMaxLength = TITLE_MAX_LENGTH;
  readonly descriptionMaxLength = DESCRIPTION_MAX_LENGTH;
  readonly duePresets: readonly TaskDuePreset[] = [
    { key: 'today', label: 'امروز', offsetDays: 0 },
    { key: 'tomorrow', label: 'فردا', offsetDays: 1 },
    { key: 'plus3d', label: '۳ روز دیگر', offsetDays: 3 },
  ];

  readonly form = new FormGroup({
    companyId: new FormControl<number | null>(null),
    sectionId: new FormControl<number | null>(null),
    title: new FormControl<string>('', { nonNullable: true }),
    description: new FormControl<string>('', { nonNullable: true }),
    priority: new FormControl<TaskPriority>('normal', { nonNullable: true }),
    dueDate: new FormControl<string | null>(null),
    dueTime: new FormControl<string>('17:00', { nonNullable: true }),
    needsApproval: new FormControl<boolean>(true, { nonNullable: true }),
  });

  readonly assigneeSearch = new FormControl<string>('', { nonNullable: true });

  companies: Company[] = [];
  sections: OrgProjectSection[] = [];
  sectionsLoading = false;

  assignableCandidates: TaskPerson[] = [];
  assignableLoading = false;
  assignableError = '';
  selectedAssignees: TaskPerson[] = [];
  assigneeListExpanded = false;
  mobileSettingsOpen = false;

  fromMessageId: string | null = null;
  messagePreview: TaskMessagePreview | null = null;
  previewLoading = false;
  previewError = '';

  voiceFile: File | null = null;
  attachedFiles: File[] = [];

  isOnline = true;
  submitting = false;
  companyError = '';
  titleError = '';
  assigneeError = '';
  dueError = '';
  errorMessage = '';
  queuedMessage = '';
  fileLimitHint = '';

  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private usersSeq = 0;
  private sectionsSeq = 0;
  private previewSeq = 0;

  /** پیش‌نویس فرم: متن‌های ثبت‌نشده با رفتن به صفحهٔ دیگر یا بستن برنامه می‌مانند (فایل و صدا نه) */
  readonly draft = new FormDraft<TaskCreateDraft>({
    form: 'task-create',
    recordId: () => this.fromMessageId,
    userId: () => this.auth.user()?.id,
    snapshot: () => ({
      form: this.form.getRawValue(),
      assignees: this.selectedAssignees.map((p) => ({ ...p })),
    }),
    apply: (d) => this.applyDraft(d),
    reset: () => this.resetForm(),
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.searchTimer) {
        clearTimeout(this.searchTimer);
        this.searchTimer = null;
      }
    });
  }

  get isSelfOnly(): boolean {
    const meId = this.auth.user()?.id;
    return (
      typeof meId === 'number' &&
      this.selectedAssignees.length === 1 &&
      this.selectedAssignees[0].id === meId
    );
  }

  get isMeSelected(): boolean {
    const meId = this.currentUserId;
    return meId !== null && this.isSelected(meId);
  }

  get hasDueDate(): boolean {
    return !!this.form.controls.dueDate.value && !this.form.controls.dueDate.errors?.['dateInvalid'];
  }

  get titleLength(): number {
    return this.form.controls.title.value.length;
  }

  get descriptionLength(): number {
    return this.form.controls.description.value.length;
  }

  get showStandaloneDueError(): boolean {
    return !!this.dueError && !this.dueDateInput?.showBad();
  }

  get isVoiceActive(): boolean {
    return (
      !!this.voiceFile ||
      !!this.voiceRecorder?.recordedFile() ||
      !!this.voiceRecorder?.controller?.recording()
    );
  }

  get currentUserId(): number | null {
    const id = this.auth.user()?.id;
    return typeof id === 'number' ? id : null;
  }

  ngOnInit(): void {
    const network = NetworkStatusService.getInstance();
    this.isOnline = network.isOnline;
    network.state$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((state) => {
        this.isOnline = state === 'online';
        this.cdr.markForCheck();
      });

    this.syncCompanies(this.activeCompany.availableCompanies || []);
    this.activeCompany.availableCompanies$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((list) => {
        this.syncCompanies(list || []);
      });

    this.form.controls.companyId.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((companyId) => {
        this.form.controls.sectionId.setValue(null, { emitEvent: false });
        this.selectedAssignees = [];
        this.assigneeError = '';
        this.companyError = '';
        this.sections = [];
        this.assignableCandidates = [];
        if (companyId) {
          void this.loadCompanyData(companyId);
        }
        this.cdr.markForCheck();
      });

    this.form.controls.title.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((val) => {
        if (this.titleError && val.trim()) {
          this.titleError = '';
        }
        this.cdr.markForCheck();
      });

    this.form.controls.description.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.cdr.markForCheck();
      });

    this.form.controls.dueDate.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        if (this.dueError) {
          this.dueError = '';
        }
        this.cdr.markForCheck();
      });

    this.assigneeSearch.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((q) => {
        if (q.trim()) {
          this.assigneeListExpanded = true;
          this.cdr.markForCheck();
        }
        if (this.searchTimer) {
          clearTimeout(this.searchTimer);
          this.searchTimer = null;
        }
        this.searchTimer = setTimeout(() => {
          this.searchTimer = null;
          const cid = this.form.controls.companyId.value;
          if (cid) void this.loadAssignableUsers(cid, q);
        }, 200);
      });

    this.route.queryParams
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const raw = params['fromMessage'];
        const nextId = raw !== undefined && raw !== null && String(raw).trim() !== ''
          ? String(raw).trim()
          : null;
        if (nextId !== this.fromMessageId) {
          this.fromMessageId = nextId;
          if (nextId) {
            void this.loadMessagePreview(nextId);
          } else {
            this.messagePreview = null;
            this.previewError = '';
            this.previewLoading = false;
            this.cdr.markForCheck();
          }
        }
      });

    this.draft.start();
  }

  private syncCompanies(list: Company[]): void {
    this.companies = list;
    const current = this.form.controls.companyId.value;
    if (current && list.some((c) => c.id === current)) {
      this.cdr.markForCheck();
      return;
    }
    const initial = this.defaultCompanyId(list);
    if (initial !== current) {
      this.form.controls.companyId.setValue(initial, { emitEvent: false });
      this.form.controls.sectionId.setValue(null, { emitEvent: false });
      if (initial) {
        void this.loadCompanyData(initial);
      }
    }
    this.cdr.markForCheck();
  }

  private defaultCompanyId(list: Company[]): number | null {
    const activeId = this.activeCompany.activeCompanyId;
    return (
      (activeId && list.some((c) => c.id === activeId) ? activeId : null) ??
      list[0]?.id ??
      activeId ??
      null
    );
  }

  private applyDraft(d: TaskCreateDraft): void {
    const f = d.form;
    const cid = f.companyId && this.companies.some((c) => c.id === f.companyId) ? f.companyId : this.form.controls.companyId.value;
    const companyChanged = cid !== this.form.controls.companyId.value;
    this.form.patchValue({ ...f, companyId: cid }, { emitEvent: false });
    this.selectedAssignees = Array.isArray(d.assignees) ? d.assignees.slice(0, MAX_ASSIGNEES) : [];
    if (companyChanged) {
      this.sections = [];
      this.assignableCandidates = [];
      if (cid) void this.loadCompanyData(cid);
    }
    this.cdr.markForCheck();
  }

  private resetForm(): void {
    const prev = this.form.controls.companyId.value;
    const initial = this.defaultCompanyId(this.companies);
    this.form.reset({ companyId: initial, sectionId: null, title: '', description: '', priority: 'normal', dueDate: null, dueTime: '17:00', needsApproval: true }, { emitEvent: false });
    this.selectedAssignees = [];
    this.assigneeSearch.setValue('', { emitEvent: false });
    if (initial !== prev) {
      this.sections = [];
      this.assignableCandidates = [];
      if (initial) void this.loadCompanyData(initial);
    }
    this.cdr.markForCheck();
    this.draft.start();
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

  private async loadCompanyData(companyId: number): Promise<void> {
    await Promise.all([
      this.loadAssignableUsers(companyId, this.assigneeSearch.value),
      this.loadSections(companyId),
    ]);
  }

  private async loadAssignableUsers(companyId: number, q: string): Promise<void> {
    const seq = ++this.usersSeq;
    this.assignableLoading = true;
    this.assignableError = '';
    this.cdr.markForCheck();
    try {
      const users = await this.tasksService.assignableUsers(companyId, q);
      if (seq !== this.usersSeq || this.form.controls.companyId.value !== companyId) return;
      this.assignableCandidates = Array.isArray(users) ? users : [];
    } catch (err: any) {
      if (seq !== this.usersSeq || this.form.controls.companyId.value !== companyId) return;
      this.assignableCandidates = [];
      const detail = err?.error?.error || err?.error?.detail || err?.message;
      this.assignableError = typeof detail === 'string' && detail ? detail : 'فهرست همکاران بارگذاری نشد.';
    } finally {
      if (seq === this.usersSeq) {
        this.assignableLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private async loadSections(companyId: number): Promise<void> {
    if (!this.orgApi) {
      this.sections = [];
      return;
    }
    const seq = ++this.sectionsSeq;
    this.sectionsLoading = true;
    this.cdr.markForCheck();
    try {
      const list = await firstValueFrom(this.orgApi.getMySections(companyId));
      if (seq !== this.sectionsSeq || this.form.controls.companyId.value !== companyId) return;
      this.sections = Array.isArray(list) ? list.filter((s) => s.is_active !== false && s.id != null) : [];
    } catch {
      if (seq !== this.sectionsSeq) return;
      this.sections = [];
    } finally {
      if (seq === this.sectionsSeq) {
        this.sectionsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private async loadMessagePreview(messageId: string): Promise<void> {
    const seq = ++this.previewSeq;
    this.previewLoading = true;
    this.previewError = '';
    this.messagePreview = null;
    this.cdr.markForCheck();
    try {
      const preview = await this.tasksService.messagePreview(messageId);
      if (seq !== this.previewSeq) return;
      this.messagePreview = preview;
      this.previewError = '';
    } catch (err: any) {
      if (seq !== this.previewSeq) return;
      this.messagePreview = null;
      const detail = err?.error?.error || err?.error?.detail || err?.message;
      this.previewError = typeof detail === 'string' && detail ? detail : 'بارگذاری پیش‌نمایش پیام انجام نشد.';
    } finally {
      if (seq === this.previewSeq) {
        this.previewLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  isSelected(userId: number): boolean {
    return this.selectedAssignees.some((p) => p.id === userId);
  }

  toggleAssignee(person: TaskPerson): void {
    if (this.isSelected(person.id)) {
      this.selectedAssignees = this.selectedAssignees.filter((p) => p.id !== person.id);
    } else if (this.selectedAssignees.length < MAX_ASSIGNEES) {
      this.selectedAssignees = [...this.selectedAssignees, person];
    }
    if (this.selectedAssignees.length > 0) {
      this.assigneeError = '';
    }
    this.cdr.markForCheck();
  }

  removeAssignee(userId: number): void {
    this.selectedAssignees = this.selectedAssignees.filter((p) => p.id !== userId);
    this.cdr.markForCheck();
  }

  selectForMe(): void {
    const me = this.auth.user();
    if (!me || typeof me.id !== 'number') return;
    if (this.isSelected(me.id)) {
      this.selectedAssignees = this.selectedAssignees.filter((p) => p.id !== me.id);
      this.cdr.markForCheck();
      return;
    }
    if (this.selectedAssignees.length >= MAX_ASSIGNEES) return;
    const fullName = [me.first_name, me.last_name].filter(Boolean).join(' ').trim();
    const person: TaskPerson = {
      id: me.id,
      name: fullName || me.username || 'خودم',
    };
    this.selectedAssignees = [...this.selectedAssignees, person];
    this.assigneeError = '';
    this.cdr.markForCheck();
  }

  openAssigneeList(): void {
    if (!this.assigneeListExpanded) {
      this.assigneeListExpanded = true;
      this.cdr.markForCheck();
    }
  }

  closeAssigneeList(): void {
    if (this.assigneeListExpanded) {
      this.assigneeListExpanded = false;
      this.cdr.markForCheck();
    }
  }

  toggleAssigneeList(): void {
    this.assigneeListExpanded = !this.assigneeListExpanded;
    this.cdr.markForCheck();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this.assigneeListExpanded) return;
    const picker = this.assigneePickerRef?.nativeElement;
    if (picker && event.target instanceof Node && !picker.contains(event.target)) {
      this.closeAssigneeList();
    }
  }

  retryAssignableUsers(): void {
    const cid = this.form.controls.companyId.value;
    if (cid) {
      void this.loadAssignableUsers(cid, this.assigneeSearch.value);
    }
  }

  retryMessagePreview(): void {
    if (this.fromMessageId) {
      void this.loadMessagePreview(this.fromMessageId);
    }
  }

  personInitial(name: string): string {
    const first = Array.from((name || '').trim())[0];
    return first || '؟';
  }

  clearAssigneeSearch(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.assigneeSearch.setValue('', { emitEvent: false });
    const cid = this.form.controls.companyId.value;
    if (cid) void this.loadAssignableUsers(cid, '');
  }

  setPriority(priority: TaskPriority): void {
    this.form.controls.priority.setValue(priority);
  }

  onPriorityKeydown(event: KeyboardEvent): void {
    if (
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'ArrowDown'
    ) {
      return;
    }
    event.preventDefault();
    const next: TaskPriority = this.form.controls.priority.value === 'normal' ? 'urgent' : 'normal';
    this.setPriority(next);
    this.cdr.markForCheck();
    const target = this.hostEl.nativeElement.querySelector(
      `[data-testid="task-create-priority-${next}"]`,
    ) as HTMLElement | null;
    target?.focus?.();
  }

  applyDuePreset(offsetDays: number): void {
    const target = this.duePresetGregorian(offsetDays);
    if (this.form.controls.dueDate.value === target) {
      this.form.controls.dueDate.setValue(null);
    } else {
      this.form.controls.dueDate.setValue(target);
    }
    this.dueError = '';
    this.cdr.markForCheck();
  }

  isDuePresetActive(offsetDays: number): boolean {
    return this.form.controls.dueDate.value === this.duePresetGregorian(offsetDays);
  }

  private duePresetGregorian(offsetDays: number): string {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return toGregorianDay(d);
  }

  toggleMobileSettings(): void {
    this.mobileSettingsOpen = !this.mobileSettingsOpen;
    this.cdr.markForCheck();
  }

  get settingsSummary(): string {
    const parts: string[] = [
      this.form.controls.priority.value === 'urgent'
        ? this.TASK_PRIORITY_LABELS.urgent
        : this.TASK_PRIORITY_LABELS.normal,
    ];
    if (this.hasDueDate) {
      parts.push('مهلت‌دار');
    }
    if (!this.isSelfOnly && this.form.controls.needsApproval.value) {
      parts.push('با تأیید من');
    }
    return parts.join(' · ');
  }

  onVoiceRecorded(file: File): void {
    this.voiceFile = file;
    this.cdr.markForCheck();
  }

  onVoiceCleared(): void {
    this.voiceFile = null;
    this.cdr.markForCheck();
  }

  onFilesSelected(files: File[]): void {
    if (!files?.length) return;
    this.fileLimitHint = '';
    const remaining = MAX_FILES - this.attachedFiles.length;
    if (remaining <= 0) {
      this.fileLimitHint = `حداکثر ${this.formatCount(MAX_FILES)} فایل می‌توان پیوست کرد.`;
      this.cdr.markForCheck();
      return;
    }
    const accepted = files.slice(0, remaining);
    if (files.length > remaining) {
      this.fileLimitHint = `حداکثر ${this.formatCount(MAX_FILES)} فایل مجاز است؛ فایل‌های اضافی کنار گذاشته شدند.`;
    }
    this.attachedFiles = [...this.attachedFiles, ...accepted];
    this.cdr.markForCheck();
  }

  removeAttachedFile(index: number): void {
    this.attachedFiles = this.attachedFiles.filter((_, i) => i !== index);
    this.fileLimitHint = '';
    this.cdr.markForCheck();
  }

  async submit(): Promise<void> {
    if (this.submitting) return;
    this.companyError = '';
    this.titleError = '';
    this.assigneeError = '';
    this.dueError = '';
    this.errorMessage = '';
    this.queuedMessage = '';

    const companyId = this.form.controls.companyId.value;
    const title = this.form.controls.title.value.trim();

    let hasError = false;
    let firstInvalidSelector: string | null = null;
    if (!companyId) {
      this.companyError = 'شرکت را انتخاب کنید.';
      hasError = true;
      firstInvalidSelector ??= '[data-testid="task-create-company"]';
    }
    if (!this.fromMessageId && !title) {
      this.titleError = 'عنوان لازم است';
      hasError = true;
      firstInvalidSelector ??= '[data-testid="task-create-title"]';
    }
    if (this.selectedAssignees.length === 0) {
      this.assigneeError = 'حداقل یک مسئول انجام انتخاب کنید.';
      this.assigneeListExpanded = true;
      hasError = true;
      firstInvalidSelector ??= '[data-testid="task-create-assignee-search"]';
    }
    if (this.form.controls.dueDate.errors?.['dateInvalid']) {
      this.dueError = 'تاریخ مهلت نادرست است.';
      this.mobileSettingsOpen = true;
      hasError = true;
      firstInvalidSelector ??= '[data-testid="task-create-due-date"] input';
    }

    let dueAt: Date | null = null;
    const rawDueDate = this.form.controls.dueDate.value;
    if (!this.form.controls.dueDate.errors?.['dateInvalid'] && rawDueDate) {
      const timeStr = (this.form.controls.dueTime.value || '17:00').trim();
      dueAt = pickedDateTime(rawDueDate, timeStr);
      if (!dueAt) {
        this.dueError = 'تاریخ و ساعت مهلت را درست وارد کنید.';
        this.mobileSettingsOpen = true;
        hasError = true;
        firstInvalidSelector ??= '[data-testid="task-create-due-date"] input';
      }
    }

    if (hasError || !companyId) {
      this.cdr.markForCheck();
      this.focusFirstError(firstInvalidSelector);
      return;
    }

    const voice = this.voiceFile ?? this.voiceRecorder?.takeNow() ?? null;
    this.submitting = true;
    this.cdr.markForCheck();

    try {
      const outcome = await this.tasksService.create({
        company_id: companyId,
        section_id: this.form.controls.sectionId.value ?? null,
        title,
        description: this.form.controls.description.value.trim(),
        priority: this.form.controls.priority.value,
        due_at: dueAt,
        assignee_ids: this.selectedAssignees.map((p) => p.id),
        needs_approval: this.isSelfOnly ? false : this.form.controls.needsApproval.value,
        message_id: this.fromMessageId,
        voice,
        files: this.attachedFiles,
      });

      if (outcome.status === 'done') {
        this.draft.finish();
        this.toast?.success('کار ثبت شد.');
        void this.router.navigate(['/app/tasks', outcome.data.id]);
      } else if (outcome.status === 'queued') {
        this.draft.finish();
        this.queuedMessage = TASK_MESSAGES.queuedToast;
        this.toast?.info(TASK_MESSAGES.queuedToast);
        void this.router.navigate(['/app/tasks']);
      } else {
        this.errorMessage = outcome.message || 'ثبت کار انجام نشد.';
      }
    } catch (err: any) {
      const detail = err?.error?.error || err?.error?.detail || err?.message;
      this.errorMessage = typeof detail === 'string' && detail ? detail : 'ثبت کار انجام نشد.';
    } finally {
      this.submitting = false;
      this.cdr.markForCheck();
    }
  }

  goBack(): void {
    if (this.navHistory?.canGoBack()) {
      this.navHistory.back();
    } else {
      void this.router.navigate(['/app/tasks']);
    }
  }

  formatCount(n: number): string {
    return faNumber(n);
  }

  formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${faNumber(bytes)} بایت`;
    if (bytes < 1048576) return `${faNumber((bytes / 1024).toFixed(1))} کیلوبایت`;
    return `${faNumber((bytes / 1048576).toFixed(1))} مگابایت`;
  }

  private focusFirstError(selector: string | null): void {
    if (!selector) return;
    const el = this.hostEl.nativeElement.querySelector(selector) as HTMLElement | null;
    if (!el) return;
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    el.focus?.();
  }
}
