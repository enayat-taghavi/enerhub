import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectorRef,
  Type,
  ViewChild,
  computed,
  inject,
  signal
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription } from 'rxjs';

import { DateInputComponent } from '../../../../shared/components/date-input/date-input.component';
import { toGregorianDay } from '../../../../core/utils/date-utils';
import { WorkflowTasksService } from '../../../../core/services/workflow-tasks.service';
import { WorkflowApiService } from '../../../../core/api/workflow-api.service';
import { PermissionService } from '../../../../core/services/permission.service';
import { ActiveCompanyService } from '../../../../core/services/active-company.service';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { isServerUnreachable } from '../../../../core/services/server-reachability';
import {
  WorkflowPerson,
  WorkflowTaskAction,
  WorkflowTaskCard,
  WorkflowTaskNotice
} from '../../../../core/models/workflow.model';
import { ModuleRegistryService } from '../../../../core/modules/module-registry.service';
import { MyTasksGroupSpec } from '../../../../core/modules/module-contract';
import { MyTasksGroupItem, MyTasksItem, groupTaskCards } from '../../../../core/utils/workflow-task-groups';
import { LazyContributions } from '../../../../core/modules/lazy-contributions';
import { TabBarComponent, TabDef } from '../../../../shared/components/tab-bar/tab-bar.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { WorkflowReasonDialogComponent } from '../../../../shared/components/workflow-reason-dialog/workflow-reason-dialog.component';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';
import { workflowActionLabel, workflowActionShortLabel } from '../../../../core/utils/workflow-action-labels';
import { TASK_BOX_LABELS, TaskBox } from '../../../../core/models/tasks.model';
import { TasksService } from '../../../../core/services/tasks.service';
import { faNumber } from '../../../../core/utils/fa-number';
import { TasksListPageComponent } from '../tasks/tasks-list-page/tasks-list-page';
import { RemindersListPageComponent } from '../tasks/reminders-list-page/reminders-list-page';
import { TasksAccessService } from '../../../../core/services/tasks-access.service';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { TaskOriginComponent, previousReturnReason } from '../../../../shared/components/task-origin/task-origin.component';

export const TASK_WORKFLOW_KEY = 'tasks.task';
export const LEGACY_CHAT_TASK_WORKFLOW_KEY = 'communications.chat_task';

// برچسب فارسی کلیدهای عمومی خلاصهٔ کارت (قرارداد summary در workflow/registry.py)
const SUMMARY_LABELS: Record<string, string> = {
  category: 'دسته',
  date_shamsi: 'تاریخ',
  description: 'شرح',
  item_count: 'تعداد اقلام',
};
// کلیدهای کار جدا (نقل پیام و نشان فوری) نشان داده می‌شوند
const SUMMARY_HIDDEN_KEYS = new Set([
  'title', 'amount', 'priority', 'task_id', 'chat_task_id', 'source', 'conversation_id', 'message_id', 'sender_name', 'message_text',
]);


function formatPersianDigits(n: number | string): string {
  const faDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
  return String(n).replace(/\d/g, (w) => faDigits[+w]);
}

function formatAmount(amount: string | number | null | undefined): string {
  if (amount == null || amount === '') return '';
  const num = Number(amount);
  if (isNaN(num)) return `${formatPersianDigits(amount)} ریال`;
  const formatted = num.toLocaleString('en-US');
  return `${formatPersianDigits(formatted)} ریال`;
}

function formatWaitingTime(hours: number): string {
  if (hours < 24) {
    return `${formatPersianDigits(hours)} ساعت`;
  }
  const days = Math.floor(hours / 24);
  return `${formatPersianDigits(days)} روز`;
}

@Component({
  selector: 'app-my-tasks',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    TabBarComponent,
    DateInputComponent,
    SvgIconDirective,
    WorkflowReasonDialogComponent,
    TaskOriginComponent,
    ActionButtonComponent,
    TasksListPageComponent,
    RemindersListPageComponent
  ],
  templateUrl: './my-tasks.html'
})
export class MyTasksComponent implements OnInit, OnDestroy {
  public readonly workflowTasks = inject(WorkflowTasksService);
  private readonly workflowApi = inject(WorkflowApiService);
  public readonly permissions = inject(PermissionService);
  private readonly navHistory = inject(NavigationHistoryService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef, { optional: true });
  private readonly activeCompany = inject(ActiveCompanyService, { optional: true });
  /** کارهای مستقل (سپرده‌ام / سپرده به من / بسته‌شده) و شمارنده‌های زندهٔ آن‌ها */
  private readonly tasksService = inject(TasksService, { optional: true });

  @ViewChild('embeddedTasksList') private embeddedTasksList?: TasksListPageComponent;
  @ViewChild('embeddedReminders') private embeddedReminders?: RemindersListPageComponent;
  /** بارگذاری فهرست توکار کارهای مستقل (برای چرخش دکمهٔ تازه‌سازی سربرگ) */
  embeddedTasksLoading = false;
  embeddedRemindersLoading = false;

  activeTab = 'my-tasks';
  selectedWorkflow = '';

  // کارهای بی‌دریافت‌کننده (فقط مدیر کل)
  unassignedTasks: WorkflowTaskCard[] = [];
  unassignedLoading = false;
  unassignedError = '';

  // پنجره ثبت دلیل
  reasonDialogOpen = false;
  reasonDialogTitle = '';
  reasonDialogConfirmLabel = '';
  reasonDialogAction: WorkflowTaskAction | null = null;
  reasonDialogInitial = '';
  targetCard: WorkflowTaskCard | null = null;
  reasonServerError = '';

  // پنجره ارجاع موازی سند (فیلم ۱۰)
  referDialogOpen = false;
  referTargetCard: WorkflowTaskCard | null = null;
  referCandidates: WorkflowPerson[] = [];
  referTargetUserId = '';
  referKind: 'refer' | 'inform' = 'refer';
  referInstruction = '';
  referDueDate = '';
  referSubmitting = false;
  referServerError = '';

  private subs: Subscription[] = [];

  readonly isSuperuser = computed(() => this.permissions.isSuperuser());

  // تب‌ها با کش کلیدی برای جلوگیری از NG0100
  private tabsKey = '';
  private tabsCache: TabDef[] = [];
  get tabs(): TabDef[] {
    const isSuper = this.isSuperuser();
    const myCount = this.workflowTasks.count();
    const unassignedCount = this.unassignedTasks.length;
    const taskCounts = !isSuper ? this.tasksService?.countsState?.() : null;
    const createdCount = taskCounts?.open_created ?? 0;
    const assignedCount = taskCounts?.open_assigned ?? 0;
    const key = `${isSuper}:${myCount}:${unassignedCount}:${createdCount}:${assignedCount}`;

    if (key !== this.tabsKey) {
      this.tabsKey = key;
      const list: TabDef[] = [
        {
          id: 'my-tasks',
          label: TASK_BOX_LABELS.waiting_me,
          shortLabel: TASK_BOX_LABELS.waiting_me,
          icon: 'inbox',
          count: myCount,
          countLabel: faNumber(myCount),
          ...(myCount > 0 ? { tone: 'rose' as const } : {})
        }
      ];
      // مدیر کل کار چت نمی‌سازد و نمی‌بیند (superuser_blind_kinds)
      if (!isSuper) {
        list.push(
          {
            id: 'created',
            label: TASK_BOX_LABELS.created,
            shortLabel: 'سپرده‌ام',
            icon: 'send',
            ...(createdCount > 0 ? { count: createdCount, countLabel: faNumber(createdCount), tone: 'indigo' as const } : {})
          },
          {
            id: 'assigned',
            label: TASK_BOX_LABELS.assigned,
            shortLabel: 'وظایف',
            icon: 'user-check',
            ...(assignedCount > 0 ? { count: assignedCount, countLabel: faNumber(assignedCount), tone: 'slate' as const } : {})
          },
          { id: 'closed', label: TASK_BOX_LABELS.closed, shortLabel: 'بسته‌شده', icon: 'archive' },
          { id: 'reminders', label: 'یادآوری‌ها', shortLabel: 'یادآوری‌ها', icon: 'bell' }
        );
      }
      if (isSuper) {
        list.push({
          id: 'unassigned',
          label: 'کارهای بدون مسئول',
          shortLabel: 'بدون مسئول',
          icon: 'users',
          count: unassignedCount,
          countLabel: faNumber(unassignedCount)
        });
      }
      this.tabsCache = list;
    }
    return this.tabsCache;
  }

  /** تب‌های کارهای مستقل که فهرست توکار `app-tasks-list-page` را نشان می‌دهند */
  private readonly standaloneBoxTabs = new Set(['created', 'assigned', 'closed']);

  get isStandaloneBoxTab(): boolean {
    return this.standaloneBoxTabs.has(this.activeTab);
  }

  get isRemindersTab(): boolean {
    return this.activeTab === 'reminders';
  }

  get activeStandaloneBox(): Exclude<TaskBox, 'all'> {
    return this.activeTab === 'assigned' || this.activeTab === 'closed' ? this.activeTab : 'created';
  }

  /** وضعیت بارگذاری فرزند پس از دور فعلی تشخیص تغییر ثبت می‌شود (پیشگیری از NG0100) */
  onEmbeddedLoadingChange(loading: boolean): void {
    queueMicrotask(() => {
      this.embeddedTasksLoading = loading;
      this.cdr?.markForCheck();
    });
  }

  onEmbeddedRemindersLoadingChange(loading: boolean): void {
    queueMicrotask(() => {
      this.embeddedRemindersLoading = loading;
      this.cdr?.markForCheck();
    });
  }

  // فهرست‌های فیلتر فقط وقتی آرایهٔ کارت‌ها عوض شود از نو ساخته می‌شوند: آرایهٔ تازه در هر دور، گزینه‌های
  // ngFor را دوباره می‌سازد و حلقهٔ بی‌پایان تشخیص تغییر (NG0103) می‌دهد.
  private filterSource: readonly WorkflowTaskCard[] | null = null;
  private workflowsCache: { key: string; title: string }[] = [];

  private refreshFilterLists(): void {
    const cards = this.activeTab === 'unassigned' ? this.unassignedTasks : this.workflowTasks.tasks();
    if (cards === this.filterSource) return;
    this.filterSource = cards;
    const workflows = new Map<string, string>();
    for (const c of cards) {
      if (c.workflow_key && c.workflow_title_fa) workflows.set(c.workflow_key, c.workflow_title_fa);
    }
    this.workflowsCache = Array.from(workflows.entries()).map(([key, title]) => ({ key, title }));
  }

  // فهرست گردش‌های موجود برای فیلتر کلاینت
  get availableWorkflows(): { key: string; title: string }[] {
    this.refreshFilterLists();
    return this.workflowsCache;
  }

  // کارت‌های فیلترشده (همهٔ شرکت‌های کاربر؛ تصمیم کاربر ۲۲ نوامبر ۲۰۲۶، همان رفتار نسخهٔ پیشین)
  get filteredCards(): WorkflowTaskCard[] {
    if (this.isStandaloneBoxTab || this.isRemindersTab) return [];
    const cards = this.activeTab === 'unassigned' ? this.unassignedTasks : this.urgentFirst(this.workflowTasks.tasks());
    return cards.filter((card) => {
      if (this.selectedWorkflow && card.workflow_key !== this.selectedWorkflow) {
        return false;
      }
      return true;
    });
  }

  // ─── کارت گروه (extensions.myTasks.taskGroups): کارهای یک گروه زیر یک کارت مشارکتی ماژول ───
  private readonly moduleRegistry = inject(ModuleRegistryService, { optional: true });
  private readonly contributions = new LazyContributions(() => this.cdr?.markForCheck());
  private groupSpecsCache: MyTasksGroupSpec[] | null = null;
  private itemsKey: unknown[] = [];
  private itemsCache: MyTasksItem[] = [];

  private get groupSpecs(): MyTasksGroupSpec[] {
    if (!this.groupSpecsCache) {
      this.groupSpecsCache = (this.moduleRegistry?.getExtensions('myTasks') ?? []).flatMap(e => e.extension.taskGroups || []);
    }
    return this.groupSpecsCache;
  }

  /**
   * کارت‌های فیلترشده با کارهای هم‌گروه (همان `task_group`، مرحله و شرکت) جمع‌شده زیر یک کارت گروه، سر جای
   * نخستین کارشان؛ گروه کمتر از `minTasks` کار و کارهای دیگر تکی می‌مانند. فقط در تب «کارهای من».
   */
  get displayItems(): MyTasksItem[] {
    const source = this.activeTab === 'unassigned' ? this.unassignedTasks : this.urgentFirst(this.workflowTasks.tasks());
    const key = [source, this.activeTab, this.selectedWorkflow];
    if (key.every((k, i) => k === this.itemsKey[i])) return this.itemsCache;
    this.itemsKey = key;
    this.itemsCache = groupTaskCards(this.filteredCards, this.activeTab === 'my-tasks' ? this.groupSpecs : []);
    return this.itemsCache;
  }

  trackItem = (_: number, item: MyTasksItem) => item.key;

  groupComponent(item: MyTasksGroupItem): Type<unknown> | null {
    return this.contributions.component(`my-tasks-group:${item.spec.kind}`, item.spec.loadComponent);
  }

  groupComponentFailed(item: MyTasksGroupItem): boolean {
    return this.contributions.failed(`my-tasks-group:${item.spec.kind}`);
  }

  retryGroupComponent(item: MyTasksGroupItem): void {
    this.contributions.retry(`my-tasks-group:${item.spec.kind}`);
  }

  /** کار چت فوری بالای صفحه (تصمیم ۱۰)؛ ترتیب بقیه همان ترتیب سرور می‌ماند. برای هر آرایه یک بار ساخته می‌شود. */
  private urgentSource: readonly WorkflowTaskCard[] | null = null;
  private urgentSorted: WorkflowTaskCard[] = [];
  private urgentFirst(cards: readonly WorkflowTaskCard[]): WorkflowTaskCard[] {
    if (cards !== this.urgentSource) {
      this.urgentSource = cards;
      this.urgentSorted = [...cards.filter(c => this.isUrgent(c)), ...cards.filter(c => !this.isUrgent(c))];
    }
    return this.urgentSorted;
  }

  get showOffline(): boolean {
    return !this.workflowTasks.loaded() && !this.workflowTasks.loading() && this.workflowTasks.isStale() && this.workflowTasks.tasks().length === 0;
  }

  get showLoading(): boolean {
    if (this.isStandaloneBoxTab || this.isRemindersTab) return false;
    if (this.activeTab === 'unassigned') {
      return this.unassignedLoading && this.unassignedTasks.length === 0;
    }
    return this.workflowTasks.loading() && !this.workflowTasks.loaded();
  }

  get showEmpty(): boolean {
    if (this.showLoading || this.isStandaloneBoxTab || this.isRemindersTab) return false;
    if (this.activeTab === 'unassigned') {
      return !this.unassignedError && this.filteredCards.length === 0;
    }
    return this.workflowTasks.loaded() && this.filteredCards.length === 0;
  }

  get staleBannerText(): string {
    const cachedAt = this.workflowTasks.cachedAt();
    if (!cachedAt) return 'نمایش از حافظهٔ دستگاه';
    const d = new Date(cachedAt);
    const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return `نمایش از حافظهٔ دستگاه؛ آخرین به‌روزرسانی در ساعت ${formatPersianDigits(timeStr)}`;
  }

  ngOnInit(): void {
    this.workflowTasks.start();
    // شمارنده‌های زندهٔ «سپرده‌ام» و «سپرده به من» (مدیر کل کار مستقل نمی‌بیند)
    if (!this.isSuperuser()) {
      this.tasksService?.start?.();
    }

    this.subs.push(
      this.route.queryParams.subscribe((params) => {
        // `box` نشانی قدیمی صفحهٔ «کارها» است و هنوز پذیرفته می‌شود
        const tabParam = params['tab'] || params['box'];
        if (tabParam === 'unassigned' && this.isSuperuser()) {
          this.activeTab = 'unassigned';
        } else if (
          (tabParam === 'created' || tabParam === 'assigned' || tabParam === 'closed' || tabParam === 'reminders') &&
          !this.isSuperuser()
        ) {
          this.activeTab = tabParam;
        } else {
          this.activeTab = 'my-tasks';
        }

        this.selectedWorkflow = params['workflow'] || '';
        const chatTask = Number(params['chatTask']);
        if (Number.isInteger(chatTask) && chatTask > 0) {
          void this.router.navigate(['/app/tasks', chatTask], { replaceUrl: true });
          return;
        }

        if (this.activeTab === 'unassigned') {
          this.loadUnassigned();
        }
        this.cdr?.markForCheck();
      })
    );
  }

  ngOnDestroy(): void {
    this.subs.forEach((s) => s.unsubscribe());
    this.subs = [];
  }

  onTabChange(tabId: string): void {
    const wasStandalone = this.isStandaloneBoxTab;
    this.activeTab = tabId;
    const crossedMode = wasStandalone !== this.isStandaloneBoxTab;
    if (crossedMode) {
      this.selectedWorkflow = '';
      this.embeddedTasksLoading = false;
    }
    this.updateQueryParams();
    if (this.activeTab === 'unassigned') {
      this.loadUnassigned();
    }
  }

  onFilterChange(): void {
    this.updateQueryParams();
  }

  /** پارامتر قدیمی `company` همیشه پاک می‌شود: فهرست‌ها همهٔ شرکت‌های کاربر را نشان می‌دهند */
  private updateQueryParams(): void {
    if (this.isStandaloneBoxTab) {
      this.router.navigate([], {
        relativeTo: this.route,
        queryParams: {
          tab: this.activeTab,
          box: null,
          workflow: null,
          company: null
        },
        queryParamsHandling: 'merge'
      });
      return;
    }
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        tab: this.activeTab !== 'my-tasks' ? this.activeTab : null,
        box: null,
        q: null,
        priority: null,
        company: null,
        workflow: this.selectedWorkflow || null
      },
      queryParamsHandling: 'merge'
    });
  }

  refresh(): void {
    if (this.activeTab === 'unassigned') {
      this.loadUnassigned();
    } else if (this.isRemindersTab) {
      this.embeddedReminders?.refresh();
    } else if (this.isStandaloneBoxTab) {
      this.embeddedTasksList?.refresh();
    } else {
      void this.workflowTasks.refresh();
      if (!this.isSuperuser()) void this.tasksService?.refreshCounts?.(true);
    }
  }

  loadUnassigned(): void {
    if (!this.isSuperuser()) return;
    this.unassignedLoading = true;
    this.unassignedError = '';

    this.workflowApi.getUnassignedTasks().subscribe({
      next: (page) => {
        this.unassignedTasks = page?.results || [];
        this.unassignedLoading = false;
        this.cdr?.markForCheck();
      },
      error: (err) => {
        this.unassignedLoading = false;
        this.unassignedError = err?.error?.detail || err?.message || 'خطا در بارگذاری کارهای بی‌دریافت‌کننده';
        this.cdr?.markForCheck();
      }
    });
  }

  isPending(card: WorkflowTaskCard): boolean {
    return this.workflowTasks.pendingTaskIds().has(card.task_id);
  }

  dismissNotice(notice: WorkflowTaskNotice): void {
    this.workflowTasks.dismissNotice(notice.task_id);
  }

  /** بازگشت به صفحهٔ قبلی برنامه؛ اگر صفحهٔ قبلی نیست (باز شدن مستقیم)، صفحهٔ اصلی کاربر (/app هدایت هوشمند) */
  goBack(): void {
    if (this.navHistory.canGoBack()) this.navHistory.back();
    else void this.router.navigateByUrl('/app');
  }

  /** دکمهٔ «کار تازه» بالای صفحه (همهٔ تب‌ها): فقط برای کسی که به کارها دسترسی دارد */
  readonly tasksAccess = inject(TasksAccessService, { optional: true });

  goToNewTask(): void {
    void this.router.navigate(['/app/tasks/new']);
  }

  goToNewReminder(): void {
    void this.router.navigate(['/app/tasks/reminders/new']);
  }

  /** سند با شرکت خود کار باز می‌شود؛ شرکت فعال دیگر اول به همان شرکت عوض می‌شود (سرور سند را فقط با شرکت خودش می‌دهد) */
  openDocument(card: WorkflowTaskCard): void {
    if (!card.route) return;
    if (this.activeCompany) void this.activeCompany.openInCompany(card.route, card.company?.id ?? null);
    else void this.router.navigateByUrl(card.route);
  }

  getActionLabel(action: WorkflowTaskAction, stepKind: string, card?: WorkflowTaskCard): string {
    return workflowActionLabel(action, stepKind, card?.send_back_to_fa);
  }

  /** متن دیدنی دکمه: یک کلمه (عودت، برگشت، رد)؛ متن کامل getActionLabel در title و aria-label می‌ماند */
  getActionShortLabel(action: WorkflowTaskAction, stepKind: string, card?: WorkflowTaskCard): string {
    return workflowActionShortLabel(action, stepKind, card?.send_back_to_fa);
  }

  /** در موبایل بیش از سه دکمه در یک ردیف با عنوان جا نمی‌شود؛ آن‌وقت فقط آیکون */
  actionsIconOnlyOnMobile(card: WorkflowTaskCard): boolean {
    return (card.actions?.length || 0) + (card.act_in_document ? 1 : 0) > 3;
  }

  // ────────── کارت‌های ارجاع ──────────

  /** پاسخ اختیاری هر کارت ارجاع (کلید: شناسهٔ کار) */
  replyText: Record<number, string> = {};

  isReferral(card: WorkflowTaskCard): boolean {
    return card.track === 'referral';
  }

  isUnread(card: WorkflowTaskCard): boolean {
    return this.isReferral(card) && !card.read_at;
  }

  referralKindLabel(card: WorkflowTaskCard): string {
    return card.step_kind === 'inform' || card.kind === 'inform' ? 'برای اطلاع' : 'ارجاع';
  }

  /** مهلت گذشته است */
  isOverdue(card: WorkflowTaskCard): boolean {
    if (!card.due_at) return false;
    const t = Date.parse(card.due_at);
    return !isNaN(t) && t < Date.now();
  }

  /** با باز کردن یا کار کردن روی کارت ارجاعِ نخوانده، علامت خوانده‌شدن می‌رود */
  onCardOpened(card: WorkflowTaskCard): void {
    if (this.isUnread(card)) this.workflowTasks.markRead(card);
  }

  getActionButtonClass(action: WorkflowTaskAction): string {
    if (action === 'done' || action === 'seen') {
      return 'bg-emerald-700 hover:bg-emerald-800 text-white shadow-sm';
    }
    if (action === 'act') {
      return 'bg-emerald-700 hover:bg-emerald-800 text-white shadow-sm';
    }
    if (action === 'return' || action === 'send_back') {
      return 'bg-amber-50 text-amber-700 hover:bg-amber-100 border border-amber-200';
    }
    if (action === 'reject') {
      return 'bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200';
    }
    return 'bg-indigo-600 hover:bg-indigo-700 text-white';
  }

  private readonly confirmDialog = inject(ConfirmDialogService, { optional: true });
  /** کار در حال حذف سند (دکمه تا پاسخ سرور غیرفعال) */
  deletingTaskId: number | null = null;

  /** «حذف» سند از همین کارت (اجازه با can_delete_document سرور)؛ پیش از آن پرسیده می‌شود */
  async deleteDocument(card: WorkflowTaskCard): Promise<void> {
    if (!card.can_delete_document || this.isPending(card) || this.deletingTaskId !== null) return;
    const title = card.summary?.['title'] || card.workflow_title_fa;
    const ok = await this.confirmDialog?.open({
      title: 'حذف', message: `«${title}» حذف می‌شود و برنمی‌گردد. ادامه می‌دهید؟`, confirmText: 'حذف', type: 'danger',
    });
    if (ok !== true) return;
    this.deletingTaskId = card.task_id;
    this.workflowApi.deleteTaskDocument(card.task_id).subscribe({
      next: () => {
        this.deletingTaskId = null;
        this.toast.show('success', 'حذف شد.');
        void this.workflowTasks.refresh();
        this.cdr?.markForCheck();
      },
      error: (err: any) => {
        this.deletingTaskId = null;
        const msg = (typeof err?.status === 'number' && isServerUnreachable(err.status))
          ? 'اتصال به سرور برقرار نیست؛ دوباره تلاش کنید.'
          : (err?.error?.error || err?.error?.detail || 'حذف انجام نشد.');
        this.toast.show('error', msg);
        this.cdr?.markForCheck();
      },
    });
  }

  onActionClick(card: WorkflowTaskCard, action: WorkflowTaskAction): void {
    if (this.isPending(card)) return;

    if (action === 'act' && card.act_in_document) {
      this.openDocument(card);
      return;
    }

    if (action === 'act' || action === 'seen') {
      this.onCardOpened(card);
      void this.executeAct(card, action);
    } else if (action === 'done') {
      void this.executeAct(card, 'done', this.replyText[card.task_id] || '');
    } else {
      this.targetCard = card;
      this.reasonDialogAction = action;
      this.reasonServerError = '';
      // برگشتِ کار برگشتی: دلیل نفر قبل پیش‌فرض است
      this.reasonDialogInitial = action === 'return' || action === 'send_back' ? previousReturnReason([card.origin]) : '';
      if (action === 'return') {
        this.reasonDialogTitle = `عودت برای اصلاح: ${card.workflow_title_fa}`;
        this.reasonDialogConfirmLabel = 'عودت';
      } else if (action === 'send_back') {
        this.reasonDialogTitle = `عودت به مرحلهٔ قبل: ${card.workflow_title_fa}`;
        this.reasonDialogConfirmLabel = 'عودت';
      } else {
        this.reasonDialogTitle = `رد قطعی: ${card.workflow_title_fa}`;
        this.reasonDialogConfirmLabel = 'رد';
      }
      this.reasonDialogOpen = true;
    }
  }

  async executeAct(card: WorkflowTaskCard, action: WorkflowTaskAction, reason?: string): Promise<void> {
    const outcome = await this.workflowTasks.act(card, action, reason);

    if (outcome.status === 'done' || outcome.status === 'queued') {
      delete this.replyText[card.task_id];
    }
    if (outcome.status === 'done') {
      this.toast.success('اقدام با موفقیت انجام شد');
      this.reasonDialogOpen = false;
    } else if (outcome.status === 'queued') {
      this.toast.info('اقدام ذخیره شد و پس از اتصال ارسال می‌شود');
      this.reasonDialogOpen = false;
    } else if (outcome.status === 'already-done') {
      this.toast.warning(outcome.message);
      this.reasonDialogOpen = false;
    } else if (outcome.status === 'rejected') {
      // دیالوگ دلیل باز می‌ماند تا متن نوشته‌شده از دست نرود
      if (outcome.code === 'reason_required' || this.reasonDialogOpen) {
        this.reasonServerError = outcome.message;
      } else {
        this.toast.error(outcome.message);
        this.reasonDialogOpen = false;
      }
    }
    this.cdr?.markForCheck();
  }

  onReasonConfirmed(reason: string): void {
    if (this.targetCard && this.reasonDialogAction) {
      void this.executeAct(this.targetCard, this.reasonDialogAction, reason);
    }
  }

  onReasonCancelled(): void {
    this.reasonDialogOpen = false;
    this.targetCard = null;
    this.reasonDialogAction = null;
    this.reasonServerError = '';
  }

  openReferModal(card: WorkflowTaskCard, event?: Event): void {
    if (event) event.stopPropagation();
    this.referTargetCard = card;
    this.referTargetUserId = '';
    this.referKind = 'refer';
    this.referInstruction = '';
    this.referDueDate = '';
    this.referServerError = '';
    this.referSubmitting = false;
    this.referDialogOpen = true;
    this.workflowApi.getSubstituteCandidates(undefined, card.company?.id ?? null).subscribe({
      next: (list) => {
        this.referCandidates = list || [];
        if (this.referCandidates.length > 0 && !this.referTargetUserId) {
          this.referTargetUserId = String(this.referCandidates[0].id);
        }
        this.cdr?.markForCheck();
      },
      error: () => {
        this.referCandidates = [];
        this.cdr?.markForCheck();
      }
    });
  }

  closeReferModal(): void {
    this.referDialogOpen = false;
    this.referTargetCard = null;
    this.referServerError = '';
  }

  submitReferral(): void {
    if (!this.referTargetCard || !this.referTargetUserId || this.referSubmitting) return;
    this.referSubmitting = true;
    this.referServerError = '';
    let dueAtIso: string | null = null;
    const dueDay = toGregorianDay(this.referDueDate);
    if (dueDay) {
      // پایان همان روز انتخاب‌شده (به وقت محلی)؛ پیش‌تر هر تاریخی به «۵ روز بعد» تبدیل می‌شد
      const [y, m, d] = dueDay.split('-').map(Number);
      dueAtIso = new Date(y, m - 1, d, 23, 59, 59).toISOString();
    }
    this.workflowApi.referInstance(this.referTargetCard.instance_id, {
      targets: [Number(this.referTargetUserId)],
      kind: this.referKind,
      instruction: this.referInstruction.trim(),
      due_at: dueAtIso,
      parent_task: this.referTargetCard.task_id
    }).subscribe({
      next: () => {
        this.referSubmitting = false;
        this.referDialogOpen = false;
        this.toast.success(this.referKind === 'inform' ? 'ارجاع برای اطلاع ارسال شد' : 'ارجاع برای اقدام ارسال شد');
        void this.workflowTasks.refresh();
        this.cdr?.markForCheck();
      },
      error: (err) => {
        this.referSubmitting = false;
        this.referServerError = err?.error?.detail || err?.error?.error || 'خطا در ارسال ارجاع';
        this.cdr?.markForCheck();
      }
    });
  }

  formatCardAmount(amount: string | null): string {
    return formatAmount(amount);
  }

  formatHours(hours: number): string {
    return formatWaitingTime(hours);
  }

  // ────────── کارهای سیستم مستقل («کارها» و کارهای قدیمی چت) ──────────

  isChatTask(card: WorkflowTaskCard): boolean {
    return card.workflow_key === TASK_WORKFLOW_KEY || card.workflow_key === LEGACY_CHAT_TASK_WORKFLOW_KEY;
  }

  isUrgent(card: WorkflowTaskCard): boolean {
    return this.isChatTask(card) && card.summary?.['priority'] === 'urgent';
  }

  chatSummaryText(card: WorkflowTaskCard, key: 'sender_name' | 'message_text'): string {
    const v = card.summary?.[key];
    return typeof v === 'string' ? v : '';
  }

  openTaskCard(card: WorkflowTaskCard): void {
    this.onCardOpened(card);
    void this.router.navigate(['/app/tasks', card.entity_id]);
  }

  // عنوان خلاصه جدا نشان داده می‌شود و مبلغ در ردیف کارت آمده است
  getSummaryTitle(summary: Record<string, unknown> | null | undefined): string {
    const t = summary?.['title'];
    return t != null && typeof t !== 'object' ? String(t) : '';
  }

  // برای هر شیء خلاصه یک بار ساخته می‌شود (آرایهٔ تازه در هر دور، ngFor را بی‌پایان دوباره می‌سازد)
  private readonly summaryCache = new WeakMap<object, { key: string; label: string; value: string }[]>();
  getSummaryEntries(summary: Record<string, unknown> | null | undefined): { key: string; label: string; value: string }[] {
    if (!summary || typeof summary !== 'object') return [];
    let entries = this.summaryCache.get(summary);
    if (!entries) {
      entries = Object.entries(summary)
        .filter(([k, v]) => !SUMMARY_HIDDEN_KEYS.has(k) && v != null && v !== '' && typeof v !== 'object')
        .map(([key, value]) => ({ key, label: SUMMARY_LABELS[key] ?? key, value: formatPersianDigits(String(value)) }));
      this.summaryCache.set(summary, entries);
    }
    return entries;
  }
}
