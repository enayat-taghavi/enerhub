import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectorRef,
  Type,
  computed,
  inject,
  signal
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription } from 'rxjs';

import { WorkflowTasksService } from '../../../../core/services/workflow-tasks.service';
import { WorkflowApiService } from '../../../../core/api/workflow-api.service';
import { PermissionService } from '../../../../core/services/permission.service';
import { ActiveCompanyService } from '../../../../core/services/active-company.service';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import {
  WorkflowPerson,
  WorkflowTaskAction,
  WorkflowTaskCard,
  WorkflowTaskGroupRef,
  WorkflowTaskNotice
} from '../../../../core/models/workflow.model';
import { ModuleRegistryService } from '../../../../core/modules/module-registry.service';
import { MyTasksGroupSpec } from '../../../../core/modules/module-contract';
import { LazyContributions } from '../../../../core/modules/lazy-contributions';
import { TabBarComponent, TabDef } from '../../../../shared/components/tab-bar/tab-bar.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { LoadingSkeletonComponent } from '../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { WorkflowReasonDialogComponent } from '../../../../shared/components/workflow-reason-dialog/workflow-reason-dialog.component';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';
import { workflowActionLabel, workflowActionShortLabel } from '../../../../core/utils/workflow-action-labels';
import {
  CHAT_TASK_STATUS_LABELS,
  CHAT_TASK_WORKFLOW_KEY,
  ChatTask,
  ChatTasksService,
  chatTaskDueShamsi,
  chatTaskErrorText,
  chatTaskTargetsText,
} from '../../../../core/services/chat-tasks.service';
import { chatOnlineOnlyText } from '../../../../core/services/communication.service';
import { ChatTaskDetailComponent } from './chat-task-detail/chat-task-detail.component';
import { TaskOriginComponent, previousReturnReason } from '../../../../shared/components/task-origin/task-origin.component';

// برچسب فارسی کلیدهای عمومی خلاصهٔ کارت (قرارداد summary در workflow/registry.py)
const SUMMARY_LABELS: Record<string, string> = {
  category: 'دسته',
  date_shamsi: 'تاریخ',
  description: 'شرح',
  item_count: 'تعداد اقلام',
};
// کلیدهای کار چت جدا (نقل پیام و نشان فوری) نشان داده می‌شوند
const SUMMARY_HIDDEN_KEYS = new Set([
  'title', 'amount', 'priority', 'chat_task_id', 'conversation_id', 'message_id', 'sender_name', 'message_text',
]);

/** کارت گروه: کارهای هم‌گروه زیر کامپوننت مشارکتی ماژول */
interface MyTasksGroupItem {
  key: string;
  spec: MyTasksGroupSpec;
  group: WorkflowTaskGroupRef;
  tasks: WorkflowTaskCard[];
}

/** یک خانهٔ فهرست «کارهای من»: یک کار تکی یا یک کارت گروه */
type MyTasksItem = { key: string; card: WorkflowTaskCard } | MyTasksGroupItem;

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
    SvgIconDirective,
    LoadingSkeletonComponent,
    WorkflowReasonDialogComponent,
    ChatTaskDetailComponent,
    TaskOriginComponent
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
  private readonly chatTasks = inject(ChatTasksService);
  private readonly activeCompany = inject(ActiveCompanyService, { optional: true });

  activeTab = 'my-tasks';
  selectedCompany = '';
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

  private sub?: Subscription;

  readonly isSuperuser = computed(() => this.permissions.isSuperuser());

  // تب‌ها با کش کلیدی برای جلوگیری از NG0100
  private tabsKey = '';
  private tabsCache: TabDef[] = [];
  get tabs(): TabDef[] {
    const isSuper = this.isSuperuser();
    const myCount = this.workflowTasks.count();
    const unassignedCount = this.unassignedTasks.length;
    const key = `${isSuper}:${myCount}:${unassignedCount}`;

    if (key !== this.tabsKey) {
      this.tabsKey = key;
      const list: TabDef[] = [
        {
          id: 'my-tasks',
          label: 'کارهای من',
          icon: 'clipboard-check',
          count: myCount
        }
      ];
      // مدیر کل کار چت نمی‌سازد و نمی‌بیند (superuser_blind_kinds)
      if (!isSuper) {
        list.push({ id: 'created', label: 'سپرده‌ام', icon: 'send' });
      }
      if (isSuper) {
        list.push({
          id: 'unassigned',
          label: 'کارهای بی‌دریافت‌کننده',
          shortLabel: 'بی‌گیرنده',
          icon: 'users',
          count: unassignedCount
        });
      }
      this.tabsCache = list;
    }
    return this.tabsCache;
  }

  // فهرست‌های فیلتر فقط وقتی آرایهٔ کارت‌ها عوض شود از نو ساخته می‌شوند: آرایهٔ تازه در هر دور، گزینه‌های
  // ngFor را دوباره می‌سازد و حلقهٔ بی‌پایان تشخیص تغییر (NG0103) می‌دهد.
  private filterSource: readonly WorkflowTaskCard[] | null = null;
  private companiesCache: { id: string; name: string }[] = [];
  private workflowsCache: { key: string; title: string }[] = [];

  private refreshFilterLists(): void {
    const cards = this.activeTab === 'unassigned' ? this.unassignedTasks : this.workflowTasks.tasks();
    if (cards === this.filterSource) return;
    this.filterSource = cards;
    const companies = new Map<string, string>();
    const workflows = new Map<string, string>();
    for (const c of cards) {
      if (c.company) companies.set(String(c.company.id), c.company.name);
      if (c.workflow_key && c.workflow_title_fa) workflows.set(c.workflow_key, c.workflow_title_fa);
    }
    this.companiesCache = Array.from(companies.entries()).map(([id, name]) => ({ id, name }));
    this.workflowsCache = Array.from(workflows.entries()).map(([key, title]) => ({ key, title }));
  }

  // فهرست شرکت‌های موجود در کارت‌ها برای فیلتر کلاینت
  get availableCompanies(): { id: string; name: string }[] {
    this.refreshFilterLists();
    return this.companiesCache;
  }

  // فهرست گردش‌های موجود برای فیلتر کلاینت
  get availableWorkflows(): { key: string; title: string }[] {
    this.refreshFilterLists();
    return this.workflowsCache;
  }

  // کارت‌های فیلترشده
  get filteredCards(): WorkflowTaskCard[] {
    if (this.activeTab === 'created') return [];
    const cards = this.activeTab === 'unassigned' ? this.unassignedTasks : this.urgentFirst(this.workflowTasks.tasks());
    return cards.filter((card) => {
      if (this.selectedCompany && (!card.company || String(card.company.id) !== this.selectedCompany)) {
        return false;
      }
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
    const key = [source, this.activeTab, this.selectedCompany, this.selectedWorkflow];
    if (key.every((k, i) => k === this.itemsKey[i])) return this.itemsCache;
    this.itemsKey = key;
    const cards = this.filteredCards;
    const specs = this.activeTab === 'my-tasks' ? this.groupSpecs : [];
    const groups = new Map<string, MyTasksGroupItem>();
    const items: MyTasksItem[] = [];
    for (const card of cards) {
      const ref = card.summary?.['task_group'] as WorkflowTaskGroupRef | undefined;
      const spec = ref && ref.kind ? specs.find(s => s.kind === ref.kind) : undefined;
      if (!ref || !spec || (spec.groupWhen && !spec.groupWhen(card))) {
        items.push({ key: `task:${card.task_id}`, card });
        continue;
      }
      const gkey = `group:${ref.kind}:${ref.id}:${card.step_key}:${card.company?.id ?? ''}`;
      let grp = groups.get(gkey);
      if (!grp) {
        grp = { key: gkey, spec, group: ref, tasks: [] };
        groups.set(gkey, grp);
        items.push(grp);
      }
      grp.tasks.push(card);
    }
    // گروه کوچک‌تر از minTasks: کارهایش سر جای همان گروه تکی می‌آیند
    this.itemsCache = items.flatMap(it => ('tasks' in it && it.tasks.length < (it.spec.minTasks ?? 2))
      ? it.tasks.map(card => ({ key: `task:${card.task_id}`, card }))
      : [it]);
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
    if (this.activeTab === 'created') return false;
    if (this.activeTab === 'unassigned') {
      return this.unassignedLoading && this.unassignedTasks.length === 0;
    }
    return this.workflowTasks.loading() && !this.workflowTasks.loaded();
  }

  get showEmpty(): boolean {
    if (this.showLoading || this.activeTab === 'created') return false;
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

    this.sub = this.route.queryParams.subscribe((params) => {
      const tabParam = params['tab'];
      if (tabParam === 'unassigned' && this.isSuperuser()) {
        this.activeTab = 'unassigned';
      } else if (tabParam === 'created' && !this.isSuperuser()) {
        this.activeTab = 'created';
      } else {
        this.activeTab = 'my-tasks';
      }

      this.selectedCompany = params['company'] || '';
      this.selectedWorkflow = params['workflow'] || '';
      const chatTask = Number(params['chatTask']);
      this.detailTaskId = Number.isInteger(chatTask) && chatTask > 0 ? chatTask : null;

      if (this.activeTab === 'unassigned') {
        this.loadUnassigned();
      } else if (this.activeTab === 'created') {
        void this.loadCreated();
      }
      this.cdr?.markForCheck();
    });
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  onTabChange(tabId: string): void {
    this.activeTab = tabId;
    this.updateQueryParams();
    if (this.activeTab === 'unassigned') {
      this.loadUnassigned();
    } else if (this.activeTab === 'created') {
      void this.loadCreated();
    }
  }

  onFilterChange(): void {
    this.updateQueryParams();
  }

  private updateQueryParams(): void {
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        tab: this.activeTab !== 'my-tasks' ? this.activeTab : null,
        company: this.selectedCompany || null,
        workflow: this.selectedWorkflow || null
      },
      queryParamsHandling: 'merge'
    });
  }

  refresh(): void {
    if (this.activeTab === 'unassigned') {
      this.loadUnassigned();
    } else if (this.activeTab === 'created') {
      void this.loadCreated();
    } else {
      void this.workflowTasks.refresh();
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
    if (this.chatDeclineCard) {
      void this.runChatAction(this.chatDeclineCard, 'decline', reason);
      return;
    }
    if (this.targetCard && this.reasonDialogAction) {
      void this.executeAct(this.targetCard, this.reasonDialogAction, reason);
    }
  }

  onReasonCancelled(): void {
    this.chatDeclineCard = null;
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
    if (this.referDueDate && this.referDueDate.trim()) {
      dueAtIso = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();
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

  // ────────── کار چت (چ۷؛ همهٔ اقدام‌ها فقط آنلاین، بی صف آفلاین) ──────────

  /** کاری که پنجرهٔ جزئیاتش باز است (از `?chatTask=`) */
  detailTaskId: number | null = null;
  createdTasks: ChatTask[] = [];
  createdLoading = false;
  createdLoaded = false;
  createdError = '';
  /** کارت کار چتی که برای «نمی‌توانم» دلیل می‌خواهد */
  private chatDeclineCard: WorkflowTaskCard | null = null;
  private chatBusy = new Set<number>();

  isChatTask(card: WorkflowTaskCard): boolean {
    return card.workflow_key === CHAT_TASK_WORKFLOW_KEY;
  }

  isUrgent(card: WorkflowTaskCard): boolean {
    return this.isChatTask(card) && card.summary?.['priority'] === 'urgent';
  }

  chatSummaryText(card: WorkflowTaskCard, key: 'sender_name' | 'message_text'): string {
    const v = card.summary?.[key];
    return typeof v === 'string' ? v : '';
  }

  isChatBusy(card: WorkflowTaskCard): boolean {
    return this.chatBusy.has(card.task_id);
  }

  async loadCreated(): Promise<void> {
    if (this.isSuperuser()) return;
    this.createdLoading = true;
    this.createdError = '';
    try {
      this.createdTasks = await this.chatTasks.list({ role: 'created' });
      this.createdLoaded = true;
    } catch (e: any) {
      // فهرست قبلی می‌ماند؛ فقط خطا نشان داده می‌شود
      this.createdError = chatTaskErrorText(e, 'بارگذاری کارهای سپرده‌شده انجام نشد', 'فهرست سپرده‌ام');
    } finally {
      this.createdLoading = false;
      this.cdr?.markForCheck();
    }
  }

  /** «سپرده‌ام» فقط آنلاین است؛ آفلاین یادداشت کوتاه نشان می‌دهد */
  get createdOffline(): boolean {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }

  createdStatusLabel(t: ChatTask): string {
    return CHAT_TASK_STATUS_LABELS[t.status] || t.status;
  }

  createdTargets(t: ChatTask): string {
    return chatTaskTargetsText(t);
  }

  createdDue(t: ChatTask): string {
    return chatTaskDueShamsi(t);
  }

  openChatTask(id: number): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { chatTask: id }, queryParamsHandling: 'merge' });
  }

  closeChatTask(): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { chatTask: null }, queryParamsHandling: 'merge' });
  }

  onChatTaskChanged(updated: ChatTask): void {
    void this.workflowTasks.refresh();
    if (this.createdLoaded) {
      this.createdTasks = this.createdTasks.map(t => (t.id === updated.id ? updated : t));
    }
    this.cdr?.markForCheck();
  }

  /** «شروع» و «انجام شد» روی کارت؛ «نمی‌توانم» پنجرهٔ دلیل را باز می‌کند */
  onChatAction(card: WorkflowTaskCard, action: 'start' | 'done' | 'decline'): void {
    this.onCardOpened(card);
    if (action === 'decline') {
      this.chatDeclineCard = card;
      this.targetCard = card;
      this.reasonDialogAction = null;
      this.reasonServerError = '';
      this.reasonDialogInitial = '';
      this.reasonDialogTitle = `نمی‌توانم: ${this.getSummaryTitle(card.summary) || card.workflow_title_fa}`;
      this.reasonDialogConfirmLabel = 'ثبت';
      this.reasonDialogOpen = true;
      return;
    }
    void this.runChatAction(card, action, action === 'done' ? (this.replyText[card.task_id] || '') : undefined);
  }

  private async runChatAction(card: WorkflowTaskCard, action: 'start' | 'done' | 'decline', reason?: string): Promise<void> {
    if (this.chatBusy.has(card.task_id)) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const text = chatOnlineOnlyText('اقدام روی کار');
      if (this.reasonDialogOpen) this.reasonServerError = text;
      else this.toast.warning(text);
      return;
    }
    this.chatBusy.add(card.task_id);
    try {
      await this.chatTasks.act(card.entity_id, action, { branchId: card.task_id, reason, revision: card.revision });
      delete this.replyText[card.task_id];
      this.reasonDialogOpen = false;
      this.chatDeclineCard = null;
      this.toast.success(action === 'done' ? 'کار انجام شد' : 'ثبت شد');
      void this.workflowTasks.refresh();
    } catch (e: any) {
      const text = chatTaskErrorText(e, 'اقدام انجام نشد', 'اقدام روی کار');
      // پنجرهٔ دلیل باز می‌ماند تا متن نوشته‌شده از دست نرود
      if (this.reasonDialogOpen) this.reasonServerError = text;
      else this.toast.error(text);
      if (e?.status === 409 || e?.status === 404) void this.workflowTasks.refresh();
    } finally {
      this.chatBusy.delete(card.task_id);
      this.cdr?.markForCheck();
    }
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
