import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, Input, OnChanges, OnInit, Output, SimpleChanges, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  TASK_BOX_LABELS,
  TASK_MESSAGES,
  TASK_PRIORITY_LABELS,
  TASK_STATE_LABELS,
  TaskAssignmentState,
  TaskBox,
  TaskListItem,
  TaskPendingCreate,
  TaskPriority,
  parseTaskHttpError,
} from '../../../../../core/models/tasks.model';
import { AuthService } from '../../../../../core/auth/auth.service';
import { ConnectionState, NetworkStatusService } from '../../../../../core/services/network-status.service';
import { OfflineSyncService } from '../../../../../core/services/offline-sync.service';
import { TasksAccessService } from '../../../../../core/services/tasks-access.service';
import { TasksService } from '../../../../../core/services/tasks.service';
import { faDigits, formatToStandardShamsi, normalizeDigits } from '../../../../../core/utils/date-utils';
import { faNumber } from '../../../../../core/utils/fa-number';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { LoadingSkeletonComponent } from '../../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';

const LIST_BOX_TABS: readonly TaskBox[] = ['waiting_me', 'created', 'assigned', 'closed'];
const DEFAULT_PAGE_SIZE = 30;

const STATE_BADGE_CLASSES: Record<TaskAssignmentState, string> = {
  open: 'bg-sky-50 text-sky-700 border-sky-200/80',
  in_progress: 'bg-indigo-50 text-indigo-700 border-indigo-200/80',
  returned: 'bg-amber-50 text-amber-800 border-amber-200/80',
  submitted: 'bg-purple-50 text-purple-700 border-purple-200/80',
  info_requested: 'bg-amber-50 text-amber-800 border-amber-200/80',
  approved: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
  done: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
  declined: 'bg-rose-50 text-rose-700 border-rose-200/80',
  cancelled: 'bg-slate-100 text-slate-600 border-slate-200',
};

function isListBox(value: unknown): value is Exclude<TaskBox, 'all'> {
  return typeof value === 'string' && (LIST_BOX_TABS as readonly string[]).includes(value);
}

function formatShamsiShort(raw: string | null | undefined, withTime = true): string {
  const normalized = normalizeDigits(raw);
  if (!normalized) return '';
  if (!withTime) {
    return faDigits(normalized.split(/[\sT]/)[0]);
  }
  const match = /^([^\sT]+)\s+(\d{2}:\d{2})(?::\d{2})?/.exec(normalized);
  if (match) {
    return faDigits(`${match[1]} ${match[2]}`);
  }
  return faDigits(normalized);
}

/**
 * فهرست توکار کارهای مستقل درون صفحهٔ یکپارچهٔ «کارهای من» (`/app/tasks`): تب‌ها، سربرگ و دکمه‌های ساخت
 * بر عهدهٔ میزبان (`MyTasksComponent`) است و این جزء فقط کارتابل `box` را با جستجو و فیلتر فوری،
 * برای همهٔ شرکت‌های کاربر، نشان می‌دهد.
 */
@Component({
  selector: 'app-tasks-list-page',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ActionButtonComponent,
    LoadingSkeletonComponent,
    SvgIconDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './tasks-list-page.html',
})
export class TasksListPageComponent implements OnInit, OnChanges {
  private readonly tasksService = inject(TasksService, { optional: true });
  private readonly tasksAccess = inject(TasksAccessService, { optional: true });
  private readonly auth = inject(AuthService, { optional: true });
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly sync = inject(OfflineSyncService, { optional: true });
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  /** کارتابل فعال؛ میزبان با تغییر تب آن را عوض می‌کند */
  @Input() box?: Exclude<TaskBox, 'all'>;
  @Output() loadingChange = new EventEmitter<boolean>();

  readonly TASK_BOX_LABELS = TASK_BOX_LABELS;
  readonly TASK_PRIORITY_LABELS = TASK_PRIORITY_LABELS;
  readonly TASK_MESSAGES = TASK_MESSAGES;

  activeTab: Exclude<TaskBox, 'all'> = 'waiting_me';
  searchQuery = '';
  urgentOnly = false;

  loading = true;
  loadingMore = false;
  errorMessage = '';
  loadMoreError = '';
  connectionState: ConnectionState = 'online';

  rows: TaskListItem[] = [];
  totalCount = 0;
  currentPage = 1;
  reachedEnd = false;
  pendingCreates: TaskPendingCreate[] = [];

  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private loadSeq = 0;
  private initialized = false;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.clearSearchTimer();
    });
  }

  private clearSearchTimer(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['box'] && isListBox(this.box) && this.box !== this.activeTab) {
      this.activeTab = this.box;
      if (this.initialized) {
        this.resetListForFilterChange();
        void this.load();
      }
    }
  }

  ngOnInit(): void {
    if (isListBox(this.box)) {
      this.activeTab = this.box;
    }

    this.tasksService?.start?.();

    const network = NetworkStatusService.getInstance();
    this.connectionState = network.state ?? (network.isOnline ? 'online' : 'offline');
    network.state$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((state) => {
        this.connectionState = state;
        this.cdr.markForCheck();
      });

    this.tasksService?.events$
      ?.pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        void this.load(true, true, true);
      });

    if (this.sync?.syncOutcome$) {
      this.sync.syncOutcome$
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((outcome) => {
          if ('synced' in outcome && outcome.synced > 0) {
            void this.load(true, true, true);
          }
        });
    }

    if (this.sync?.liveDataUpdates$) {
      this.sync.liveDataUpdates$
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((ev) => {
          if (this.loadingMore || this.currentPage > 1) return;
          if (!ev?.url || !this.matchesCurrentListUrl(ev.url)) return;
          const payload = ev.data;
          if (payload && Array.isArray(payload.results)) {
            this.rows = payload.results.filter(
              (r: any): r is TaskListItem => Boolean(r && typeof r.id === 'number' && r.id > 0)
            );
            this.totalCount = typeof payload.count === 'number' ? payload.count : this.rows.length;
            this.reachedEnd = false;
            this.errorMessage = '';
            this.loading = false;
            this.loadingChange.emit(false);
            this.cdr.markForCheck();
          }
        });
    }

    this.route.queryParams
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        // فهرست همهٔ شرکت‌هاست؛ پارامتر قدیمی `company` نشانی نادیده گرفته می‌شود
        const nextBox = isListBox(this.box) ? this.box : this.activeTab;
        const nextQ = typeof params['q'] === 'string' ? params['q'] : '';
        const nextUrgent = params['priority'] === 'urgent';

        const changed =
          !this.initialized ||
          nextBox !== this.activeTab ||
          nextQ !== this.searchQuery ||
          nextUrgent !== this.urgentOnly;

        this.activeTab = nextBox;
        this.searchQuery = nextQ;
        this.urgentOnly = nextUrgent;
        this.initialized = true;
        if (changed) {
          this.resetListForFilterChange();
          void this.load();
        }
      });

    if (!this.initialized) {
      this.initialized = true;
      void this.load();
    }
  }

  get isOnline(): boolean {
    return this.connectionState === 'online';
  }

  get isServerUnreachable(): boolean {
    return this.connectionState === 'server-unreachable';
  }

  get currentUserId(): number | null {
    const id = this.auth?.user?.()?.id;
    return typeof id === 'number' ? id : null;
  }

  get isSuperuser(): boolean {
    return Boolean(this.auth?.user?.()?.is_superuser);
  }

  get canCreateTask(): boolean {
    if (this.isSuperuser) return false;
    return this.tasksAccess ? this.tasksAccess.allowed() : true;
  }

  get searchTooShort(): boolean {
    return this.searchQuery.trim().length === 1;
  }

  get hasActiveFilters(): boolean {
    return Boolean(this.searchQuery.trim() || this.urgentOnly);
  }

  get showFilterStrip(): boolean {
    return (
      this.hasActiveFilters ||
      this.searchTooShort ||
      this.urgentOnly ||
      (!this.loading && !this.errorMessage && this.totalCount > 0)
    );
  }

  get filteredPendingCreates(): TaskPendingCreate[] {
    if (this.activeTab === 'closed') return [];
    const meId = this.currentUserId;
    const q = this.searchQuery.trim().toLowerCase();
    return this.pendingCreates.filter((p) => {
      if (this.activeTab === 'waiting_me' || this.activeTab === 'assigned') {
        if (meId === null || !p.assigneeIds.includes(meId)) return false;
      }
      if (this.urgentOnly && p.priority !== 'urgent') {
        return false;
      }
      if (q) {
        const title = (p.title || 'از پیام').toLowerCase();
        if (!title.includes(q) && !(p.labelFa || '').toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }

  get isEmpty(): boolean {
    return !this.loading && !this.errorMessage && this.rows.length === 0 && this.filteredPendingCreates.length === 0;
  }

  get hasMore(): boolean {
    return !this.reachedEnd && this.rows.length < this.totalCount;
  }

  get emptyTitle(): string {
    if (this.isSuperuser) {
      return 'کارتابل کارها برای مدیر کل نمایش داده نمی‌شود';
    }
    if (this.hasActiveFilters) {
      return 'کاری با این فیلتر پیدا نشد';
    }
    return 'کاری نیست';
  }

  get emptyDescription(): string {
    if (this.isSuperuser) {
      return 'ساخت و پیگیری کارها فقط با حساب کاربران عضو شرکت انجام می‌شود.';
    }
    if (this.hasActiveFilters) {
      return 'عبارت جستجو یا فیلترهای انتخاب‌شده را تغییر دهید.';
    }
    switch (this.activeTab) {
      case 'waiting_me':
        return 'در حال حاضر کاری منتظر اقدام یا تأیید شما نیست.';
      case 'created':
        return 'هنوز کاری به همکاران نسپرده‌اید.';
      case 'assigned':
        return 'کار بازی به شما سپرده نشده است.';
      case 'closed':
        return 'کار بسته‌شده‌ای در این بخش وجود ندارد.';
    }
  }

  private get effectiveSearchQuery(): string | undefined {
    const trimmed = this.searchQuery.trim();
    return trimmed.length >= 2 ? trimmed : undefined;
  }

  private resetListForFilterChange(): void {
    this.clearSearchTimer();
    this.rows = [];
    this.totalCount = 0;
    this.currentPage = 1;
    this.reachedEnd = false;
    this.loadMoreError = '';
  }

  private buildListOpts(
    page: number,
    opts: { pageSize?: number; forceRefresh?: boolean } = {}
  ): {
    q?: string;
    page: number;
    page_size?: number;
    priority?: TaskPriority;
    forceRefresh?: boolean;
  } {
    // بدون پارامتر شرکت: فهرست همهٔ شرکت‌های کاربر (تصمیم کاربر ۲۲ نوامبر ۲۰۲۶)
    const out: {
      q?: string;
      page: number;
      page_size?: number;
      priority?: TaskPriority;
      forceRefresh?: boolean;
    } = {
      q: this.effectiveSearchQuery,
      page,
    };
    if (opts.pageSize !== undefined) out.page_size = opts.pageSize;
    if (this.urgentOnly) out.priority = 'urgent';
    if (opts.forceRefresh) out.forceRefresh = true;
    return out;
  }

  private syncFilterQueryParams(replaceUrl = false): void {
    const qTrimmed = this.searchQuery.trim();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        q: qTrimmed || null,
        priority: this.urgentOnly ? 'urgent' : null,
      },
      queryParamsHandling: 'merge',
      replaceUrl,
    });
  }

  private matchesCurrentListUrl(url: string): boolean {
    try {
      const parsed = new URL(url, 'http://localhost');
      if (!parsed.pathname.endsWith('/tasks/')) return false;
      const box = parsed.searchParams.get('box') || 'waiting_me';
      if (box !== this.activeTab) return false;
      const q = (parsed.searchParams.get('q') || '').trim();
      const expectedQ = this.effectiveSearchQuery || '';
      if (q !== expectedQ) return false;
      if (parsed.searchParams.get('company')) return false;
      const prio = parsed.searchParams.get('priority') || '';
      const expectedPrio = this.urgentOnly ? 'urgent' : '';
      return prio === expectedPrio;
    } catch {
      return false;
    }
  }

  onSearchChange(value: string): void {
    this.searchQuery = value;
    this.clearSearchTimer();
    const trimmed = value.trim();
    if (trimmed.length === 1) {
      this.cdr.markForCheck();
      return;
    }
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.resetListForFilterChange();
      this.syncFilterQueryParams(true);
      void this.load();
    }, 200);
  }

  clearSearch(): void {
    this.clearSearchTimer();
    this.searchQuery = '';
    this.resetListForFilterChange();
    this.syncFilterQueryParams(true);
    void this.load();
  }

  submitSearch(): void {
    this.clearSearchTimer();
    if (this.searchTooShort) {
      this.cdr.markForCheck();
      return;
    }
    this.resetListForFilterChange();
    this.syncFilterQueryParams(true);
    void this.load(false, true);
  }

  toggleUrgentFilter(): void {
    this.urgentOnly = !this.urgentOnly;
    this.resetListForFilterChange();
    this.syncFilterQueryParams();
    void this.load();
  }

  clearAllFilters(): void {
    this.searchQuery = '';
    this.urgentOnly = false;
    this.resetListForFilterChange();
    this.syncFilterQueryParams();
    void this.load();
  }

  refresh(): void {
    this.loadMoreError = '';
    void this.load(false, true);
    void this.tasksService?.refreshCounts?.(true);
  }

  async load(silent = false, forceRefresh = false, preserveLoadedPages = false): Promise<void> {
    const seq = ++this.loadSeq;
    const preserveSize =
      preserveLoadedPages && this.currentPage > 1
        ? Math.min(100, this.currentPage * DEFAULT_PAGE_SIZE)
        : undefined;

    if (!this.tasksService?.list) {
      this.rows = [];
      this.totalCount = 0;
      this.errorMessage = '';
      this.loadMoreError = '';
      this.loading = false;
      this.loadingChange.emit(false);
      this.cdr.markForCheck();
      return;
    }

    if (!silent) {
      this.loading = true;
      this.errorMessage = '';
      this.loadMoreError = '';
      this.loadingChange.emit(true);
      this.cdr.markForCheck();
    }
    if (!preserveLoadedPages) {
      this.currentPage = 1;
      this.reachedEnd = false;
    }

    const [listResult, pendingResult] = await Promise.allSettled([
      this.tasksService.list(
        this.activeTab,
        this.buildListOpts(1, { pageSize: preserveSize, forceRefresh })
      ),
      this.tasksService.pendingCreates ? this.tasksService.pendingCreates() : Promise.resolve([]),
    ]);

    if (seq !== this.loadSeq) return;

    if (pendingResult.status === 'fulfilled') {
      this.pendingCreates = Array.isArray(pendingResult.value) ? pendingResult.value : [];
    }

    if (listResult.status === 'fulfilled') {
      const page = listResult.value;
      const incoming = Array.isArray(page?.results)
        ? page.results.filter((r): r is TaskListItem => Boolean(r && typeof r.id === 'number' && r.id > 0))
        : [];
      this.rows = incoming;
      this.totalCount = typeof page?.count === 'number' ? page.count : this.rows.length;
      this.errorMessage = '';
      this.loadMoreError = '';
    } else {
      const err: any = listResult.reason;
      const status = typeof err?.status === 'number' ? err.status : 0;
      const parsed = parseTaskHttpError(status, err, 'دریافت فهرست کارها انجام نشد.');
      this.errorMessage = parsed.message && !parsed.message.trim().startsWith('<')
        ? parsed.message
        : 'دریافت فهرست کارها انجام نشد.';
      if (!silent) {
        this.rows = [];
        this.totalCount = 0;
      }
    }

    this.loading = false;
    this.loadingChange.emit(false);
    this.cdr.markForCheck();
  }

  async loadMore(): Promise<void> {
    if (!this.tasksService?.list || this.loadingMore || !this.hasMore) return;
    const seq = this.loadSeq;
    const nextPage = Math.max(this.currentPage + 1, Math.floor(this.rows.length / DEFAULT_PAGE_SIZE) + 1);
    this.loadingMore = true;
    this.loadMoreError = '';
    this.cdr.markForCheck();
    try {
      const page = await this.tasksService.list(this.activeTab, this.buildListOpts(nextPage));
      if (seq !== this.loadSeq) return;
      const more = Array.isArray(page?.results)
        ? page.results.filter((r): r is TaskListItem => Boolean(r && typeof r.id === 'number' && r.id > 0))
        : [];
      const seen = new Set(this.rows.map((r) => r.id));
      const uniqueMore = more.filter((r) => !seen.has(r.id));
      this.rows = [...this.rows, ...uniqueMore];
      this.currentPage = nextPage;
      this.totalCount = typeof page?.count === 'number' ? page.count : this.rows.length;
      if (more.length === 0) {
        this.reachedEnd = true;
      }
    } catch (err: any) {
      if (seq !== this.loadSeq) return;
      const status = typeof err?.status === 'number' ? err.status : 0;
      const parsed = parseTaskHttpError(status, err, 'دریافت موارد بیشتر انجام نشد.');
      this.loadMoreError = parsed.message && !parsed.message.trim().startsWith('<')
        ? parsed.message
        : 'دریافت موارد بیشتر انجام نشد.';
    } finally {
      if (seq === this.loadSeq) {
        this.loadingMore = false;
        this.cdr.markForCheck();
      }
    }
  }

  openTask(row: TaskListItem): void {
    void this.router.navigate(['/app/tasks', row.id]);
  }

  goToNewTask(): void {
    void this.router.navigate(['/app/tasks/new']);
  }

  private isMultiAssigneeCreator(row: TaskListItem): boolean {
    return Boolean(row.is_creator && row.assignments_summary.total > 1);
  }

  turnLabel(row: TaskListItem): string {
    if (row.is_closed) return '';
    if (row.waiting_me) {
      if (this.isMultiAssigneeCreator(row) && row.assignments_summary.waiting_me > 1) {
        return `نوبت شما (${this.formatCount(row.assignments_summary.waiting_me)})`;
      }
      return 'نوبت شما';
    }
    const assignment = row.my_assignment;
    if (assignment && assignment.is_open) {
      if (assignment.holder === 'creator' && row.created_by?.name) {
        return `نوبت ${row.created_by.name}`;
      }
      if (assignment.holder === 'assignee' && assignment.assignee?.name) {
        return `نوبت ${assignment.assignee.name}`;
      }
    }
    if (this.isMultiAssigneeCreator(row) && row.assignments_summary.open > 0) {
      return 'منتظر مسئولان';
    }
    return '';
  }

  stateLabel(row: TaskListItem): string {
    if (!row.is_closed && this.isMultiAssigneeCreator(row)) {
      const total = row.assignments_summary.total;
      const open = row.assignments_summary.open;
      const finished = Math.max(0, total - open);
      return finished > 0
        ? `${this.formatCount(finished)} از ${this.formatCount(total)} تمام`
        : `${this.formatCount(open)} مسئول باز`;
    }
    if (row.is_closed && this.isMultiAssigneeCreator(row)) {
      return TASK_BOX_LABELS.closed;
    }
    if (row.my_assignment) {
      return row.my_assignment.state_fa || TASK_STATE_LABELS[row.my_assignment.state] || row.my_assignment.state;
    }
    if (row.is_closed) return TASK_BOX_LABELS.closed;
    return TASK_STATE_LABELS.open;
  }

  stateBadgeClass(row: TaskListItem): string {
    if (!row.is_closed && this.isMultiAssigneeCreator(row)) {
      const finished = Math.max(0, row.assignments_summary.total - row.assignments_summary.open);
      return finished > 0
        ? 'bg-indigo-50 text-indigo-700 border-indigo-200/80'
        : 'bg-sky-50 text-sky-700 border-sky-200/80';
    }
    if (row.is_closed && this.isMultiAssigneeCreator(row)) {
      return 'bg-slate-100 text-slate-700 border-slate-200';
    }
    const state: TaskAssignmentState = row.my_assignment?.state ?? (row.is_closed ? 'done' : 'open');
    return STATE_BADGE_CLASSES[state] ?? STATE_BADGE_CLASSES.open;
  }

  counterpartLabel(row: TaskListItem): string {
    if (row.is_creator) {
      const meId = this.currentUserId;
      if (row.assignments_summary.total === 1) {
        if (row.my_assignment && meId !== null && row.my_assignment.assignee?.id === meId) {
          return 'برای خودم';
        }
        if (row.my_assignment?.assignee?.name) {
          return `به ${row.my_assignment.assignee.name}`;
        }
        return '۱ مسئول';
      }
      return `${this.formatCount(row.assignments_summary.total)} مسئول`;
    }
    return row.created_by?.name ? `از ${row.created_by.name}` : '';
  }

  effectiveDueAt(row: TaskListItem): string | null {
    return row.my_assignment?.due_at || row.due_at || null;
  }

  effectiveDueShamsi(row: TaskListItem): string {
    return formatShamsiShort(row.my_assignment?.due_at_shamsi || row.due_at_shamsi, true);
  }

  createdDateShamsi(row: TaskListItem): string {
    return formatShamsiShort(row.created_at_shamsi, false);
  }

  pendingDueShamsi(dueAt: string | null): string {
    if (!dueAt) return '';
    const formatted = formatToStandardShamsi(dueAt, true);
    return formatShamsiShort(formatted, true);
  }

  pendingCounterpartLabel(pending: TaskPendingCreate): string {
    const meId = this.currentUserId;
    if (pending.assigneeIds.length === 1 && meId !== null && pending.assigneeIds[0] === meId) {
      return 'برای خودم';
    }
    return `${this.formatCount(pending.assigneeIds.length)} مسئول`;
  }

  isOverdue(row: TaskListItem): boolean {
    if (row.is_closed) return false;
    const due = this.effectiveDueAt(row);
    if (!due) return false;
    const dueMs = new Date(due).getTime();
    return Number.isFinite(dueMs) && dueMs < Date.now();
  }

  cardAccentClass(row: TaskListItem): string {
    if (row.is_closed) {
      return 'border-line bg-surface/85 opacity-90 hover:border-slate-300';
    }
    if (row.priority === 'urgent') {
      return 'border-line border-s-4 border-s-rose-500 bg-surface hover:border-rose-300 hover:shadow';
    }
    if (this.isOverdue(row)) {
      return 'border-line border-s-4 border-s-amber-500 bg-surface hover:border-amber-300 hover:shadow';
    }
    if (row.waiting_me) {
      return 'border-indigo-200/80 border-s-4 border-s-indigo-500 bg-surface hover:border-indigo-300 hover:shadow';
    }
    return 'border-line bg-surface hover:border-indigo-300 hover:shadow';
  }

  formatCount(n: number): string {
    return faNumber(n);
  }
}
