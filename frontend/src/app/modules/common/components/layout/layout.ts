import { Component, OnInit, OnDestroy, computed, signal, ChangeDetectorRef, HostListener, inject, Injector } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterOutlet, Router, NavigationEnd, ActivatedRoute } from '@angular/router';
import { filter, Subscription } from 'rxjs';
import { AuthService } from '../../../../core/auth/auth.service';
import { AuthStore } from '../../../../core/stores/auth.store';
import { StateService } from '../../../../core/services/state.service';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ScopeDirectoryService } from '../../../../core/http/scope-directory.service';
import { getScopeDirectoryEndpoint } from '../../../../core/modules/scope-directory';
import { NetworkStatusService, ConnectionState } from '../../../../core/services/network-status.service';
import { OfflineSyncService } from '../../../../core/services/offline-sync.service';
import { PwaUpdateService } from '../../../../core/services/pwa-update.service';
import { SyncErrorEntry } from '../../../../core/services/offline-db';
import { ConfigApiService } from '../../../../core/api/config-api.service';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { UserMenuComponent } from '../../../../shared/components/user-menu/user-menu.component';
import { AccountsHttpService } from '../../../../core/http/accounts-http.service';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';
import { OfflinePendingBadgeComponent } from '../../../../shared/components/offline-pending-badge/offline-pending-badge.component';
import { ChatDrawerComponent } from '../communications/chat-drawer/chat-drawer.component';
import { CommunicationService } from '../../../../core/services/communication.service';
import { WebSocketService } from '../../../../core/http/websocket.service';
import { AppPersonaService } from '../../../../core/services/app-persona.service';
import { AppRoleSwitcherComponent } from '../../../../shared/components/app-role-switcher/app-role-switcher.component';
import { CompanySwitcherComponent } from '../organization/company-switcher/company-switcher';
import { CompanySelectionModalComponent } from '../organization/company-selection-modal/company-selection-modal';
import { ActiveCompanyService } from '../../../../core/services/active-company.service';
import { PermissionService } from '../../../../core/services/permission.service';
import { FirstBootWizardComponent } from '../operations/first-boot-wizard/first-boot-wizard';
import { environment } from '../../../../../environments/environment';
import { BRANDING } from '../../../../core/branding';
import { APP_VERSION } from '../../../../core/platform/app-version';
import { formatVersionFa } from '../../../../core/platform/release-notes';
import { hasRoutePermission } from '../../../../core/auth/auth.guard';
import { ModuleRegistryService } from '../../../../core/modules/module-registry.service';
import { SectionToggleService } from '../../../../core/services/section-toggle.service';
import { ModuleNavItem, WhFrontendModule } from '../../../../core/modules/module-contract';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { IconName } from '../../../../shared/icons/icon-registry';
import { NotificationCenterComponent } from '../../../../shared/components/notification-center/notification-center.component';
import { MobileBottomNavComponent, MobileBottomNavItem } from '../../../../shared/components/mobile-bottom-nav/mobile-bottom-nav.component';
import { MobileBrandBarComponent } from '../../../../shared/components/mobile-bottom-nav/mobile-brand-bar.component';
import { MY_TASKS_URL, isMyTasksUrl } from '../../../../shared/components/mobile-bottom-nav/mobile-bottom-nav.component';
import { WorkflowTasksService } from '../../../../core/services/workflow-tasks.service';
import { PLATFORM_PERSONAL_NAV_ITEMS } from '../../../../core/navigation/platform-nav-items';
import { TasksAccessService } from '../../../../core/services/tasks-access.service';
import { TasksService } from '../../../../core/services/tasks.service';
import { faNumber } from '../../../../core/utils/fa-number';
import { FaNumberPipe } from '../../../../shared/pipes/fa-number.pipe';
import { canSeeArchive } from '../../../../core/guards/operations.guard';

/** آیتم‌های هستهٔ گروه «عمومی» منو، زیر «شرکت‌ها» (بایگانی در مسیر هستهٔ /app/archive) */
const CORE_GENERAL_NAV_ITEMS: ModuleNavItem[] = [
  {
    id: 'archive', label: 'بایگانی', shortLabel: 'بایگانی', icon: 'book',
    permission: '', route: '/app/archive', showInCompaniesShell: true,
    visibleWhen: canSeeArchive
  },
];

/** شناسه‌های تب‌های ویژهٔ نوار پایین موبایل (جدا از شناسهٔ منوها) */
const MOBILE_NAV_COMPANIES = '__companies';
const MOBILE_NAV_MODULE_PREFIX = '__module:';
const MOBILE_NAV_GENERAL_PREFIX = '__general:';

@Component({
  selector: 'app-layout',
  imports: [FaNumberPipe, 
    CommonModule,
    FormsModule,
    RouterOutlet,
    UserMenuComponent,
    OfflinePendingBadgeComponent,
    NotificationCenterComponent,
    MobileBottomNavComponent,
    MobileBrandBarComponent,
    ChatDrawerComponent,
    AppRoleSwitcherComponent,
    CompanySwitcherComponent,
    CompanySelectionModalComponent,
    FirstBootWizardComponent,
    SvgIconDirective
  ],
  templateUrl: './layout.html',
  styleUrl: './layout.css'
})
export class Layout implements OnInit, OnDestroy {
  public commService = inject(CommunicationService);
  public wsService = inject(WebSocketService);
  public personaService = inject(AppPersonaService);
  public moduleRegistry = inject(ModuleRegistryService);
  private sectionToggles = inject(SectionToggleService);
  public activeCompanyService = inject(ActiveCompanyService);
  private permissionService = inject(PermissionService, { optional: true });
  private shellRoute = inject(ActivatedRoute, { optional: true });
  private injector = inject(Injector);
  /** هنگام دریافت نسخهٔ تازه، نوار «سرور در دسترس نیست» پنهان می‌ماند (کندی از خود دریافت است؛ نوار دریافت توضیح می‌دهد) */
  public readonly updateDownloading = inject(PwaUpdateService).updateDownloading;

  /** پوستهٔ «شرکت‌ها» (حالت محدود استودیو، /app/companies) با همان هدر برنامه‌ها */
  get isCompaniesShell(): boolean {
    return this.shellRoute?.snapshot?.data?.['shell'] === 'companies';
  }

  /**
   * کاربرِ بی‌برنامه در پوستهٔ شرکت‌ها: منوی کناری فقط «شرکت‌ها» و بایگانی مجاز. کاربر دارای برنامه
   * منوی برنامهٔ خودش را نگه می‌دارد و «شرکت‌ها» بالای آن می‌آید (تصمیم کاربر).
   */
  get isCompaniesOnlyShell(): boolean {
    return this.isCompaniesShell && this.personaService.accessibleApps().length === 0;
  }

  /** صفحهٔ «بایگانی» (/app/archive) در پوستهٔ شرکت‌ها؛ پیوند «شرکت‌ها» آن‌جا فعال نیست */
  get isArchiveShellPage(): boolean {
    return this.shellRoute?.snapshot?.data?.['shellPage'] === 'archive';
  }

  /** کاربرِ بی‌برنامه برنامه و نقشی ندارد؛ سوئیچر برنامه و نقش برایش پنهان است */
  get showRoleSwitcher(): boolean {
    return !this.isCompaniesOnlyShell;
  }

  /**
   * پیوند «شرکت‌ها» (نخستین آیتم گروه «عمومی»): در پوستهٔ شرکت‌ها، و بیرون از آن برای هر کاربری که دست‌کم یک بخشِ
   * شرکتی را می‌خواند (همان شرط کاشی «شرکت‌ها»ی لانچر). پروژه‌ها تب همان استودیوست و «بایگانی» آیتم ماژولی همین گروه.
   */
  get showCompaniesLink(): boolean {
    if (this.isCompaniesShell) return true;
    return !this.store.isWarehouseContext() && !this.personaService.hasOperationsAccess()
      && this.activeCompanyService.manageableCompanies().length > 0;
  }

  openCompaniesList(): void {
    this.closeSidebar();
    this.router.navigate(['/app/companies']);
  }

  /** زیرعنوان نوار کناری: «نسخهٔ x · نام سازمان» از BRANDING، نه متن ثابت */
  readonly sidebarSubtitle = [`نسخهٔ ${formatVersionFa(APP_VERSION)}`, BRANDING.organizationName]
    .filter(Boolean).join(' · ');

  get appTitle(): string {
    if (this.isCompaniesOnlyShell) {
      return 'شرکت‌ها';
    }
    if (this.personaService.activeApp() === 'operations') {
      return 'مرکز عملیات و پدافند';
    }
    // اپ ناشناخته عنوان ماژول دارای سوییچر انبار را می‌گیرد (همان رفتار پیشین)
    return this.activeAppModule?.extensions?.layoutNav?.appTitleFa
      ?? this.switcherModule?.extensions?.layoutNav?.appTitleFa
      ?? '';
  }

  /** ماژول نصب‌شدهٔ اپ فعال تب (کلید اپ لانچر، کد ماژول یا نام مستعار)؛ پوستهٔ عملیات ماژول ندارد */
  private get activeAppModule(): WhFrontendModule | undefined {
    const app = this.personaService.activeApp();
    if (!app || app === 'operations') return undefined;
    return this.moduleRegistry.getInstalledModules().find(m =>
      m.extensions?.launcherTile?.appKey === app || m.code === app || !!m.aliases?.includes(app))
      ?? this.moduleRegistry.getSpec(app);
  }

  /** ماژول نصب‌شده‌ای که سوییچر انبار پوسته را عرضه می‌کند */
  private get switcherModule(): WhFrontendModule | undefined {
    const e = this.moduleRegistry.getExtensions('layoutNav').find(x => x.extension.showWarehouseSwitcher);
    return e ? (e.module ?? this.moduleRegistry.getSpec(e.moduleCode)) : undefined;
  }


  currentTitle = 'داشبورد مانیتورینگ';
  isUserMenuOpen = false;
  isShortcutsHelpOpen = false;
  shortcutsSearchQuery = '';
  shortcutsActiveCategory: string = 'all';
  isDesktopSidebarCollapsed = typeof localStorage !== 'undefined' ? localStorage.getItem('desktopSidebarCollapsed') === 'true' : false;

  shortcutsCategories = [
    { id: 'all', label: 'همه کلیدها', count: 20 },
    { id: 'global', label: 'عمومی و منو', count: 5 },
    { id: 'counting', label: 'انبارگردانی و اسکنر', count: 5 },
    { id: 'table', label: 'جدول اطلاعات و فرم‌ها', count: 5 },
    { id: 'design', label: 'طراحی لیبل و کارت', count: 5 },
  ];

  allShortcuts = [
    // Global & Navigation
    {
      category: 'global',
      categoryLabel: 'عمومی',
      categoryColor: 'indigo',
      title: 'صفحه قبل (Back)',
      description: 'بازگشت به صفحه قبلی در تاریخچه ناوبری',
      keys: ['Alt', '→'],
      altKeys: null,
    },
    {
      category: 'global',
      categoryLabel: 'عمومی',
      categoryColor: 'indigo',
      title: 'صفحه بعد (Forward)',
      description: 'حرکت به صفحه بعدی در تاریخچه ناوبری',
      keys: ['Alt', '←'],
      altKeys: null,
    },
    {
      category: 'global',
      categoryLabel: 'عمومی',
      categoryColor: 'indigo',
      title: 'جمع / باز کردن منو',
      description: 'تغییر وضعیت نمایش نوار کناری (Sidebar)',
      keys: ['Ctrl', 'B'],
      altKeys: null,
    },
    {
      category: 'global',
      categoryLabel: 'عمومی',
      categoryColor: 'indigo',
      title: 'بستن پنجره / انصراف',
      description: 'بستن تمام مودال‌ها، پنجره‌ها و منوهای باز',
      keys: ['Esc'],
      altKeys: null,
    },
    {
      category: 'global',
      categoryLabel: 'عمومی',
      categoryColor: 'indigo',
      title: 'راهنمای کلیدها',
      description: 'نمایش پنجره راهنمای کلیدهای میانبر',
      keys: ['Shift', '?'],
      altKeys: ['F1'],
    },

    // Counting & Scanner
    {
      category: 'counting',
      categoryLabel: 'انبارگردانی',
      categoryColor: 'emerald',
      title: 'ثبت فوری شمارش',
      description: 'ثبت مقدار وارد شده در کادر و ذخیره پیش‌نویس',
      keys: ['Enter'],
      altKeys: ['Ctrl', 'Enter'],
    },
    {
      category: 'counting',
      categoryLabel: 'انبارگردانی',
      categoryColor: 'emerald',
      title: 'فوکوس روی بارکدخوان',
      description: 'انتقال سریع مکان‌نما به کادر اسکنر بارکد',
      keys: ['F2'],
      altKeys: ['Alt', 'B'],
    },
    {
      category: 'counting',
      categoryLabel: 'انبارگردانی',
      categoryColor: 'emerald',
      title: 'تب تسک‌های من',
      description: 'سوئیچ سریع به فهرست کالاهای تخصیص‌یافته',
      keys: ['Alt', '1'],
      altKeys: null,
    },
    {
      category: 'counting',
      categoryLabel: 'انبارگردانی',
      categoryColor: 'emerald',
      title: 'تب مخزن کالاها',
      description: 'سوئیچ سریع به فهرست مخزن آزاد کالاها',
      keys: ['Alt', '2'],
      altKeys: null,
    },
    {
      category: 'counting',
      categoryLabel: 'انبارگردانی',
      categoryColor: 'emerald',
      title: 'تایید سریع کالاها (Approve)',
      description: 'تایید کالاهای انتخاب‌شده در کارتابل سرپرست و مدیر',
      keys: ['A'],
      altKeys: null,
    },

    // Table & Dialogs
    {
      category: 'table',
      categoryLabel: 'جدول اطلاعات',
      categoryColor: 'blue',
      title: 'ذخیره تغییرات جدول',
      description: 'ثبت و اعمال نهایی تمامی ویرایش‌های انجام‌شده در سلول‌ها',
      keys: ['Ctrl', 'S'],
      altKeys: null,
    },
    {
      category: 'table',
      categoryLabel: 'جدول اطلاعات',
      categoryColor: 'blue',
      title: 'لغو آخرین تغییر (Undo)',
      description: 'بازگردانی آخرین ویرایش سلول جدول به مقدار قبل',
      keys: ['Ctrl', 'Z'],
      altKeys: null,
    },
    {
      category: 'table',
      categoryLabel: 'جدول اطلاعات',
      categoryColor: 'blue',
      title: 'تکرار تغییر (Redo)',
      description: 'اعمال مجدد تغییری که لغو شده بود',
      keys: ['Ctrl', 'Y'],
      altKeys: null,
    },
    {
      category: 'table',
      categoryLabel: 'جدول اطلاعات',
      categoryColor: 'blue',
      title: 'انتخاب همه سطرها',
      description: 'انتخاب یا لغو انتخاب تمامی ردیف‌های جدول',
      keys: ['Ctrl', 'A'],
      altKeys: null,
    },
    {
      category: 'table',
      categoryLabel: 'دیالوگ‌ها',
      categoryColor: 'blue',
      title: 'تایید در دیالوگ‌ها',
      description: 'تایید عملیات در پنجره‌های حذف، خروج و پیام‌ها',
      keys: ['Enter'],
      altKeys: null,
    },

    // Design & Canvas
    {
      category: 'design',
      categoryLabel: 'طراحی',
      categoryColor: 'purple',
      title: 'جابجایی دقیق المان (Nudge)',
      description: 'حرکت دادن المان روی بوم به اندازه ۱ میلی‌متر',
      keys: ['↑', '↓', '←', '→'],
      altKeys: null,
    },
    {
      category: 'design',
      categoryLabel: 'طراحی',
      categoryColor: 'purple',
      title: 'جابجایی سریع المان',
      description: 'حرکت دادن سریع المان روی بوم به اندازه ۵ میلی‌متر',
      keys: ['Shift', '↑↓←→'],
      altKeys: null,
    },
    {
      category: 'design',
      categoryLabel: 'طراحی',
      categoryColor: 'purple',
      title: 'کپی و جایگذاری المان',
      description: 'تکثیر و کپی کردن المان انتخاب‌شده روی بوم',
      keys: ['Ctrl', 'C'],
      altKeys: ['Ctrl', 'V'],
    },
    {
      category: 'design',
      categoryLabel: 'کارت پرسنلی',
      categoryColor: 'purple',
      title: 'چرخش سه‌بعدی کارت',
      description: 'چرخش کارت بین نمای رو (Front) و پشت (Back)',
      keys: ['Space'],
      altKeys: ['F'],
    },
    {
      category: 'design',
      categoryLabel: 'چاپ',
      categoryColor: 'purple',
      title: 'چاپ شیت / کارت',
      description: 'ارسال مستقیم شیت آماده یا کارت به پرینتر',
      keys: ['Ctrl', 'P'],
      altKeys: null,
    },
  ];

  get filteredShortcuts() {
    return this.allShortcuts.filter(item => {
      const matchCat = this.shortcutsActiveCategory === 'all' || item.category === this.shortcutsActiveCategory;
      if (!matchCat) return false;
      if (!this.shortcutsSearchQuery.trim()) return true;
      const q = this.shortcutsSearchQuery.toLowerCase().trim();
      return (
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.categoryLabel.toLowerCase().includes(q) ||
        item.keys.some(k => k.toLowerCase().includes(q)) ||
        (item.altKeys && item.altKeys.some((k: string) => k.toLowerCase().includes(q)))
      );
    });
  }

  @HostListener('window:keydown', ['$event'])
  handleGlobalKeyDown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    const isInsideInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

    // Escape: close shortcuts modal, user menu, sync errors
    if (event.key === 'Escape') {
      if (this.isShortcutsHelpOpen) {
        event.preventDefault();
        this.isShortcutsHelpOpen = false;
        this.cdr.detectChanges();
        return;
      }
      if (this.isUserMenuOpen) {
        event.preventDefault();
        this.isUserMenuOpen = false;
        this.cdr.detectChanges();
        return;
      }
      if (this.isSyncErrorsOpen) {
        event.preventDefault();
        this.isSyncErrorsOpen = false;
        this.cdr.detectChanges();
        return;
      }
    }

    // Ctrl+B: Toggle desktop sidebar
    if ((event.ctrlKey || event.metaKey) && (event.key === 'b' || event.key === 'B')) {
      event.preventDefault();
      this.toggleDesktopSidebar();
      return;
    }

    // Shift + ? or F1: Show Shortcuts Cheatsheet Modal
    if (!isInsideInput) {
      if (event.key === '?' || event.key === '؟' || event.key === 'F1') {
        event.preventDefault();
        this.toggleShortcutsHelp();
      }
    }
  }

  toggleShortcutsHelp() {
    this.isShortcutsHelpOpen = !this.isShortcutsHelpOpen;
    this.cdr.detectChanges();
  }

  toggleChatDrawer() {
    if (this.router.url.startsWith('/app/chat')) {
      return;
    }
    this.commService.toggleChatDrawer();
    this.cdr.detectChanges();
  }

  // ─── Offline / Sync UI ───
  /** وضعیت سه‌حالته اتصال: online | server-unreachable | offline */
  connectionState: ConnectionState = 'online';
  isOffline = false;
  isSyncing = false;
  pendingCount = 0;
  syncErrorCount = 0;
  syncErrors: SyncErrorEntry[] = [];
  isSyncErrorsOpen = false;
  lastSyncTime: number | null = null;
  syncSuccessMessage: string | null = null;
  pullProgress: { current: number, total: number | null, bytes: number } | null = null;
  isPulling = false;
  deepUpdateState: {
    isActive: boolean;
    mode: 'current' | 'all';
    totalWarehouses: number;
    currentIndex: number;
    currentWarehouseName: string;
  } | null = null;
  private syncSuccessTimer: any = null;
  private baseTitle = document.title;
  private offlineSubs: Subscription[] = [];

  toggleDesktopSidebar() {
    this.isDesktopSidebarCollapsed = !this.isDesktopSidebarCollapsed;
    localStorage.setItem('desktopSidebarCollapsed', String(this.isDesktopSidebarCollapsed));
    this.cdr.detectChanges();
  }

  toggleUserMenu() {
    this.isUserMenuOpen = !this.isUserMenuOpen;
    this.cdr.detectChanges();
  }

  closeUserMenu() {
    this.isUserMenuOpen = false;
    this.cdr.detectChanges();
  }

  isAvatarModalOpen = false;
  isSavingAvatar = false;

  openAvatarModal() {
    this.isAvatarModalOpen = true;
    this.closeUserMenu();
  }

  onSaveAvatar(blob: Blob) {
    this.isSavingAvatar = true;
    this.accountsService.updateMyAvatar(blob).subscribe({
      next: (res) => {
        this.isSavingAvatar = false;
        this.isAvatarModalOpen = false;
        this.auth.updateUserAvatar(res.avatar);
        this.toast.show('success', 'تصویر پروفایل شما با موفقیت بروزرسانی شد.');
        this.cdr.detectChanges();
      },
      error: (err) => {
        this.isSavingAvatar = false;
        const msg = err.error?.error || 'خطا در بارگذاری تصویر پروفایل';
        this.toast.show('error', msg);
        this.cdr.detectChanges();
      }
    });
  }

  onRemoveAvatar() {
    this.isSavingAvatar = true;
    this.accountsService.deleteMyAvatar().subscribe({
      next: () => {
        this.isSavingAvatar = false;
        this.isAvatarModalOpen = false;
        this.auth.updateUserAvatar(null);
        this.toast.show('success', 'تصویر پروفایل حذف شد.');
        this.cdr.detectChanges();
      },
      error: () => {
        this.isSavingAvatar = false;
        this.toast.show('error', 'خطا در حذف تصویر پروفایل');
        this.cdr.detectChanges();
      }
    });
  }

  /** لیست پروژه‌ها از StateService خوانده می‌شود */

  /** آیکن‌های منوی کناری؛ محتوایشان در رجیستری مشترک است (shared/icons/icon-registry.ts). */
  private static readonly MENU_ICON_NAMES: ReadonlySet<string> = new Set([
    'grid', 'archive', 'badge', 'users', 'file-text', 'tag', 'folder', 'upload-cloud', 'settings',
    'clipboard', 'printer', 'check-circle', 'download', 'alert-triangle', 'check-square', 'database',
    'activity', 'bar-chart-2', 'truck', 'dollar-sign', 'credit-card', 'briefcase',
    'calendar', 'user-plus', 'file-check', 'id-card', 'calculator', 'lock', 'clipboard-check',
    'columns', 'book', 'package', 'barcode', 'globe', 'file-lines', 'server', 'user-circle', 'building',
    'file-plus', 'layout',
  ]);

  /**
   * نام آیکن منو اگر جزو آیکن‌های منو باشد، وگرنه fallback؛ همان رفتار قبلی
   * `icons[name] || icons[fallback]` (بدون fallback یعنی بدون آیکن).
   */
  menuIcon(name: string | undefined, fallback: IconName | null = null): IconName | null {
    return name && Layout.MENU_ICON_NAMES.has(name) ? (name as IconName) : fallback;
  }

  isOrgAdminMenuOpen = localStorage.getItem('isOrgAdminMenuOpen') !== 'false';

  toggleOrgAdminMenu(event?: Event) {
    if (event) event.stopPropagation();
    this.isOrgAdminMenuOpen = !this.isOrgAdminMenuOpen;
    localStorage.setItem('isOrgAdminMenuOpen', String(this.isOrgAdminMenuOpen));
    this.cdr.detectChanges();
  }

  /** بخش‌های «سامانه‌های دیگر» (مثل نامه‌ها) مثل منوی تشکیلات باز/بسته می‌شوند؛ پیش‌فرض باز */
  private closedModuleNavSections = new Set<string>(
    (localStorage.getItem('closedModuleNavSections') || '').split(',').filter(Boolean)
  );

  isModuleNavSectionOpen(code: string): boolean {
    return !this.closedModuleNavSections.has(code);
  }

  toggleModuleNavSection(code: string, event?: Event) {
    if (event) event.stopPropagation();
    if (this.closedModuleNavSections.has(code)) this.closedModuleNavSections.delete(code);
    else this.closedModuleNavSections.add(code);
    localStorage.setItem('closedModuleNavSections', [...this.closedModuleNavSections].join(','));
    this.cdr.detectChanges();
  }

  isEmployeeMenuOpen = localStorage.getItem('isEmployeeMenuOpen') !== 'false';

  toggleEmployeeMenu(event?: Event) {
    if (event) event.stopPropagation();
    this.isEmployeeMenuOpen = !this.isEmployeeMenuOpen;
    localStorage.setItem('isEmployeeMenuOpen', String(this.isEmployeeMenuOpen));
    this.cdr.detectChanges();
  }

  isSupervisorMenuOpen = localStorage.getItem('isSupervisorMenuOpen') !== 'false';

  toggleSupervisorMenu(event?: Event) {
    if (event) event.stopPropagation();
    this.isSupervisorMenuOpen = !this.isSupervisorMenuOpen;
    localStorage.setItem('isSupervisorMenuOpen', String(this.isSupervisorMenuOpen));
    this.cdr.detectChanges();
  }

  isAccountantMenuOpen = localStorage.getItem('isAccountantMenuOpen') !== 'false';

  toggleAccountantMenu(event?: Event) {
    if (event) event.stopPropagation();
    this.isAccountantMenuOpen = !this.isAccountantMenuOpen;
    localStorage.setItem('isAccountantMenuOpen', String(this.isAccountantMenuOpen));
    this.cdr.detectChanges();
  }

  isManagerMenuOpen = localStorage.getItem('isManagerMenuOpen') !== 'false';

  toggleManagerMenu(event?: Event) {
    if (event) event.stopPropagation();
    this.isManagerMenuOpen = !this.isManagerMenuOpen;
    localStorage.setItem('isManagerMenuOpen', String(this.isManagerMenuOpen));
    this.cdr.detectChanges();
  }

  isTreasurerMenuOpen = localStorage.getItem('isTreasurerMenuOpen') !== 'false';

  toggleTreasurerMenu(event?: Event) {
    if (event) event.stopPropagation();
    this.isTreasurerMenuOpen = !this.isTreasurerMenuOpen;
    localStorage.setItem('isTreasurerMenuOpen', String(this.isTreasurerMenuOpen));
    this.cdr.detectChanges();
  }

  private getRoleNavConfig(role: string): { items: ModuleNavItem[]; roleMarkers: string[] } | null {
    for (const e of this.moduleRegistry.getExtensions('layoutNav')) {
      const found = e.extension.roleMenus?.find(m => m.role === role);
      if (found) return found;
    }
    return null;
  }

  private openRoleMenusForTab(tab: string): void {
    const roleMenuTabs: { role: string; extraTabs: string[]; open: () => void }[] = [
      { role: 'org_admin', extraTabs: [], open: () => (this.isOrgAdminMenuOpen = true) },
      { role: 'operator', extraTabs: [], open: () => (this.isEmployeeMenuOpen = true) },
      { role: 'supervisor', extraTabs: ['supervisor-attendance', 'supervisor-new-profiles'], open: () => (this.isSupervisorMenuOpen = true) },
      { role: 'accountant', extraTabs: ['accountant-new-profiles'], open: () => (this.isAccountantMenuOpen = true) },
      { role: 'manager', extraTabs: ['manager-contracts'], open: () => (this.isManagerMenuOpen = true) },
      { role: 'treasury', extraTabs: [], open: () => (this.isTreasurerMenuOpen = true) },
    ];
    for (const menu of roleMenuTabs) {
      const cfg = this.getRoleNavConfig(menu.role);
      const tabs = [...(cfg?.items.map(i => i.id) || []), ...menu.extraTabs];
      if (tabs.includes(tab)) {
        menu.open();
      }
    }
  }

  // منوی اصلی و بافت انبار فقط از ماژول صاحب سوییچر انبار؛ ماژول دیگری که پیش از آن مرتب شود جایش را نمی‌گیرد
  private get systemNavItems(): ModuleNavItem[] {
    const ext = this.moduleRegistry.getExtensions('layoutNav').find(e => e.extension.showWarehouseSwitcher && e.extension.primaryItems);
    return ext?.extension.primaryItems || [];
  }

  private get warehouseNavItems(): ModuleNavItem[] {
    const ext = this.moduleRegistry.getExtensions('layoutNav').find(e => e.extension.showWarehouseSwitcher && e.extension.contextItems);
    return ext?.extension.contextItems || [];
  }

  /** شمارندهٔ دکمهٔ «کارهای من» سربرگ دسکتاپ */
  readonly workflowTasks = inject(WorkflowTasksService, { optional: true });
  private readonly tasksAccess: TasksAccessService | null = (() => {
    try { return inject(TasksAccessService, { optional: true }); } catch { return null; }
  })();
  private readonly tasksService: TasksService | null = (() => {
    try { return inject(TasksService, { optional: true }); } catch { return null; }
  })();

  /** دکمهٔ «کار من / کارهای من»: بستن منوی موبایل و رفتن به صفحهٔ کارهای منتظر اقدام کاربر */
  openMyTasks(): void {
    this.closeSidebar();
    void this.router.navigateByUrl(MY_TASKS_URL);
  }

  private lastHandledCompanyId: number | null = null;

  /** نشانی کامل جاری (با query)؛ تب استودیو فقط در query عوض می‌شود و currentTab آن را نمی‌بیند */
  private readonly currentUrl = signal('');

  /** صفحهٔ «کار من» (/app/my-tasks) باز است */
  readonly isMyTasksActive = computed(() => isMyTasksUrl(this.currentUrl()));

  constructor(
    public auth: AuthService,
    public store: AuthStore,
    public state: StateService,
    private confirmDialog: ConfirmDialogService,
    private router: Router,
    private scopeDirectory: ScopeDirectoryService,
    private cdr: ChangeDetectorRef,
    private toast: ToastService,
    private configApi: ConfigApiService,
    private accountsService: AccountsHttpService,
    public navHistory: NavigationHistoryService
  ) {
    // Track current tab from modular URL
    const parseTabFromUrl = (url: string): string => {
      const clean = (url || '').split('?')[0];
      const segments = clean.split('/').filter(Boolean);
      // پوستهٔ «کارهای من» (/app/tasks و زیرمسیرها، و نشانی قدیمی /app/my-tasks): هیچ گزینهٔ منو فعال نیست
      if (segments[0] === 'app' && (segments[1] === 'my-tasks' || segments[1] === 'tasks' || segments[1] === 'outbox' || segments[1] === 'my-devices')) {
        return 'my-tasks';
      }
      if (segments[0] === 'app' && segments[2]) {
        return segments[2];
      }
      if (segments[0] && segments[0] !== 'app') {
        return segments[0];
      }
      return 'dashboard';
    };

    const initialTab = parseTabFromUrl(this.router.url);
    this.currentUrl.set(this.router.url || '');
    this.store.setCurrentTab(initialTab);
    if (this.isCompaniesShell || initialTab === 'my-tasks' || initialTab === 'tasks' || !!this.activeRouteTitle() || !!this.navLabelForTab(initialTab, this.currentUrl())) {
      this.updateTitle(initialTab, this.currentUrl());
    }
    this.openRoleMenusForTab(initialTab);

    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd)
    ).subscribe((e) => {
      const nextUrl = e.urlAfterRedirects || e.url;
      const tab = parseTabFromUrl(nextUrl);
      this.currentUrl.set(nextUrl);
      this.store.setCurrentTab(tab);
      this.updateTitle(tab, nextUrl);
      this.openRoleMenusForTab(tab);
    });
  }

  private handleWarehousesLoaded(data: any[]): void {
    const warehouseList = Array.isArray(data) ? data : [];
    this.state.appState.projects = warehouseList;

    // خودترمیمی انبار فعال در صورتی که انبار قبلی حذف یا نامعتبر شده باشد
    this.store.sanitizeActiveWarehouse(warehouseList);
    this.state.appState.activeWarehouseId = this.store.activeWarehouseId() as any;

    this.cdr.markForCheck();
  }

  ngOnInit() {
    if (this.tasksAccess?.allowed()) {
      this.tasksService?.start();
    }
    // بارگذاری شرکت‌های مجاز کاربر و انتخاب خودکار / نمایش مودال انتخاب
    this.activeCompanyService.loadAvailableCompanies().subscribe();

    // شنود تغییر شرکت کاری جهت بارگذاری منحصربه‌فرد انبارهای شرکت جدید و ارزیابی دسترسی
    this.offlineSubs.push(
      this.activeCompanyService.activeCompany$.subscribe((company) => {
        if (!company) return;
        this.personaService.sanitizeActiveRole();

        const currentUrl = (this.router.url || '').split('?')[0];
        const isInitialCompanyLoad = this.lastHandledCompanyId === null;
        const hasCompanySwitched = !isInitialCompanyLoad && this.lastHandledCompanyId !== company.id;
        this.lastHandledCompanyId = company.id;

        // ماژولی که برای این شرکت خاموش است (enabled_modules)، باز نمی‌ماند
        const isOn = (m: WhFrontendModule) => this.moduleRegistry.isModuleEnabledForCompany(m.code, company);
        const gated = this.moduleRegistry.getInstalledModules().find(m => currentUrl.startsWith(m.routePrefix));
        if (gated && !isOn(gated)) {
          const fallback = this.moduleRegistry.getInstalledModules().find(m =>
            m !== gated && !m.isSuperuserOnly && isOn(m));
          this.toast.show(
            'warning',
            `شرکت «${company.name}» فاقد سامانه ${gated.titleShortFa} است.` + (fallback ? ` هدایت به ${fallback.titleShortFa} انجام شد.` : '')
          );
          this.router.navigate([fallback?.routePrefix || '/app/launcher']);
          return;
        }

        const sw0 = this.switcherModule;
        if (this.hasWarehouseSwitcher && (!sw0 || this.moduleRegistry.isModuleEnabledForCompany(sw0.code, company))) {
          this.scopeDirectory.getAll().subscribe({
            next: (data) => this.handleWarehousesLoaded(data),
            error: () => {}
          });

          // در صورت تغییر صریح شرکت توسط کاربر و حضور در صفحات عمیق انبارداری (مانند شمارشگر یا اسناد)، بازگشت به داشبورد
          const sw = this.switcherModule;
          if (sw && hasCompanySwitched && currentUrl.startsWith(sw.routePrefix) && currentUrl !== sw.defaultRoute && currentUrl !== `${sw.routePrefix}/settings`) {
            this.router.navigate([sw.defaultRoute]);
          }
        }
      })
    );

    // دریافت لیست انبارها از بک‌اند (با خودترمیمی آنی در صورت حذف یا نامعتبر شدن انبار فعال)
    if (this.hasWarehouseSwitcher) {
      this.scopeDirectory.getAll().subscribe({
        next: (data) => {
          this.handleWarehousesLoaded(data);

          // راه‌اندازی سراسری وب‌سوکت پیام‌رسان و بارگذاری پیام‌های خوانده‌نشده
          const initWhId = this.store.activeWarehouseId() === 'ALL' ? undefined : Number(this.store.activeWarehouseId());
          this.commService.ensureConnected(initWhId);
          this.commService.loadConversations(initWhId);
          this.commService.requestNotificationPermission();
        },
        error: () => {}
      });
    } else {
      // در حالت حسابداری تنها یا عدم حضور ماژول انبار، پیام‌رسان بدون قفل شدن بر انبار متصل می‌شود
      this.commService.ensureConnected();
      this.commService.loadConversations();
      this.commService.requestNotificationPermission();
    }

    // ─── Subscribe to offline/sync observables ───
    const network = NetworkStatusService.getInstance();
    const syncService = OfflineSyncService.getInstance();

    // شنود پاسخ‌های پس‌زمینه SWR برای به‌روزرسانی زنده لیست انبارها بدون نیاز به رفرش
    this.offlineSubs.push(
      syncService.liveDataUpdates$.subscribe(({ url, data }) => {
        const directory = getScopeDirectoryEndpoint(this.moduleRegistry);
        if (url && directory && url.includes(directory)) {
          if (Array.isArray(data)) {
            this.handleWarehousesLoaded(data);
          }
        }
      })
    );

    // نشست‌های طولانی ممکن است روزها باز بمانند و تنظیمات ادمین را از دست بدهند
    this.configApi.getPublicConfig().subscribe({
      next: (config) => syncService.applyRemoteConfig(config),
      error: () => {},
    });

    this.offlineSubs.push(
      network.state$.subscribe((state) => {
        this.connectionState = state;
        const wasOffline = this.isOffline;
        // «آفلاین» از دید کاربر یعنی «سرور در دسترس نیست» —
        // چه اینترنت قطع باشد چه سرور خاموش
        this.isOffline = state !== 'online';
        document.title = this.isOffline ? `📴 آفلاین — ${this.baseTitle}` : this.baseTitle;

        // اگر از حالت آفلاین به آنلاین برگشتیم: استعلام سبک پس‌زمینه برای جبران تغییرات زمان قطعی
        if (wasOffline && state === 'online') {
          if (this.hasWarehouseSwitcher) {
            console.log('[Layout] 🌐 اتصال مجدد شبکه — استعلام سبک پس‌زمینه...');
            this.scopeDirectory.getAll().subscribe({
              next: (data) => this.handleWarehousesLoaded(data),
              error: () => {}
            });
          }
        }
        this.cdr.detectChanges();
      })
    );

    // خودترمیمی و اعلان شفاف به کاربر هنگام رد شدن درخواست از صف همگام‌سازی
    this.offlineSubs.push(
      syncService.rejected$.subscribe((err) => {
        const reason = err.serverMessage || 'تداخل یا خطای اعتبارسنجی سرور';
        this.toast.show(
          'warning',
          `تغییر شما به دلیل «${reason}» توسط سرور رد شد و داده‌ها به آخرین نسخه سرور بازگردانی شدند.`
        );
        // استعلام تازه برای اطمینان از همگامی کامل نما
        if (this.hasWarehouseSwitcher) {
          this.scopeDirectory.getAll().subscribe({
            next: (data) => this.handleWarehousesLoaded(data),
            error: () => {}
          });
        }
      })
    );

    // شنود رویدادهای زنده تغییرات انبار از طریق وب‌سوکت برای همگام‌سازی بلادرنگ همه کلاینت‌ها
    this.offlineSubs.push(
      this.wsService.notifications$.subscribe(async (data: any) => {
        if (this.hasWarehouseSwitcher && data && (data.event === 'warehouse_mutation' || data.type === 'warehouse_mutation')) {
          console.log('[Layout] 🔔 دریافت رویداد تغییرات انبار از وب‌سوکت:', data);
          const directory = getScopeDirectoryEndpoint(this.moduleRegistry);
          if (directory) {
            await syncService.invalidateCache(`${environment.apiUrl}${directory}`);
          }
          this.scopeDirectory.getAll().subscribe({
            next: (warehouses) => {
              this.handleWarehousesLoaded(warehouses);
              if (data.action === 'DELETE' && String(data.warehouse_id) === String(this.store.activeWarehouseId())) {
                this.toast.show(
                  'warning',
                  `انبار «${data.warehouse_name || ''}» توسط مدیر حذف شد؛ انبار فعال شما به‌روزرسانی شد.`
                );
              } else if (data.action === 'TOGGLE_FREEZE' && String(data.warehouse_id) === String(this.store.activeWarehouseId())) {
                this.toast.show(
                  'info',
                  `وضعیت فعالیت انبار «${data.warehouse_name || ''}» به‌روزرسانی شد.`
                );
              }
            }
          });
        }
      })
    );

    // بازخورد همگام‌سازی خودکار (وقتی کاربر دکمه‌ای نزده و اتصال خودش برگشته)
    this.offlineSubs.push(
      syncService.syncOutcome$.subscribe((outcome) => {
        if (outcome.status !== 'completed') return;
        this.syncSuccessMessage = `${outcome.synced} مورد با موفقیت به سرور ارسال شد.`;
        clearTimeout(this.syncSuccessTimer);
        this.syncSuccessTimer = setTimeout(() => {
          this.syncSuccessMessage = null;
          this.cdr.detectChanges();
        }, 5000);
        this.cdr.detectChanges();
      })
    );

    this.offlineSubs.push(
      syncService.isSyncing$.subscribe((syncing) => {
        this.isSyncing = syncing;
        this.cdr.detectChanges();
      })
    );

    this.offlineSubs.push(
      syncService.pendingCount$.subscribe((count) => {
        this.pendingCount = count;
        this.cdr.detectChanges();
      })
    );

    this.offlineSubs.push(
      syncService.errorCount$.subscribe((count) => {
        this.syncErrorCount = count;
        this.cdr.detectChanges();
      })
    );

    this.offlineSubs.push(
      syncService.lastSyncTime$.subscribe((time) => {
        this.lastSyncTime = time;
        this.cdr.detectChanges();
      })
    );

    this.offlineSubs.push(
      syncService.pullProgress$.subscribe((progress: any) => {
        this.pullProgress = progress;
        this.cdr.detectChanges();
      })
    );

    this.offlineSubs.push(
      syncService.isPulling$.subscribe((pulling: boolean) => {
        this.isPulling = pulling;
        this.cdr.detectChanges();
      })
    );

    this.offlineSubs.push(
      syncService.deepUpdateState$.subscribe((state) => {
        this.deepUpdateState = state;
        this.cdr.detectChanges();
      })
    );
  }

  ngOnDestroy() {
    this.offlineSubs.forEach((s) => s.unsubscribe());
    clearTimeout(this.syncSuccessTimer);
    document.title = this.baseTitle;
  }

  // ─── Sync Actions ───

  /**
   * همگام‌سازی دستی
   *
   * قانون: «شکست» فقط وقتی اعلام می‌شود که واقعاً به سرور وصل شده باشیم.
   * وقتی آفلاین هستیم، هیچ تلاشی انجام نمی‌شود و فقط به کاربر
   * اطلاع می‌دهیم که اینترنتش را بررسی کند.
   */
  async onForceSync() {
    const syncService = OfflineSyncService.getInstance();
    const outcome = await syncService.forceSync();

    switch (outcome.status) {
      case 'offline':
        this.toast.show(
          'warning',
          'اینترنت شما وصل نیست. لطفاً اتصال خود را بررسی کنید. داده‌های شما محفوظ است و به‌محض برقراری اتصال ارسال می‌شود.'
        );
        break;

      case 'server-unreachable':
        this.toast.show(
          'warning',
          outcome.synced > 0
            ? `${outcome.synced} مورد ارسال شد، اما ارتباط با سرور قطع شد. بقیه موارد محفوظ است و بعداً ارسال می‌شود.`
            : 'سرور در حال حاضر در دسترس نیست. داده‌های شما محفوظ است و به‌صورت خودکار دوباره تلاش می‌شود.'
        );
        break;

      case 'auth-required':
        this.toast.show(
          'warning',
          'نشست شما منقضی شده است. لطفاً دوباره وارد شوید تا داده‌ها ارسال شوند.'
        );
        break;

      case 'nothing-to-sync':
        this.toast.show('info', 'همه چیز به‌روز است — موردی برای ارسال وجود ندارد.');
        break;

      // 'completed' عمداً اینجا نیست — بنر سبز در layout آن را نشان می‌دهد
      // (هم برای همگام‌سازی دستی هم خودکار) تا پیام دوتایی نشود.

      case 'partial':
        if (outcome.unreadableDbs) {
          this.toast.show(
            'warning',
            `${outcome.synced} مورد ارسال شد؛ یکی از پایگاه‌های دادهٔ آفلاین باز نشد و رکوردهای آن دست‌نخورده ماند. دوباره تلاش می‌شود.`
          );
        } else if (outcome.rejected > 0) {
          this.toast.show(
            'error',
            `${outcome.synced} مورد ارسال شد، ${outcome.rejected} مورد توسط سرور رد شد — به صندوق خطاها مراجعه کنید.`
          );
        } else {
          this.toast.show(
            'warning',
            `${outcome.synced} مورد ارسال شد، ${outcome.remaining} مورد باقی ماند و دوباره تلاش می‌شود.`
          );
        }
        break;
    }
  }

  openSyncErrorsFromBadge() {
    this.isSyncErrorsOpen = true;
    this.loadSyncErrors();
    this.cdr.detectChanges();
  }

  toggleSyncErrors(event?: MouseEvent) {
    if (event) {
      event.stopPropagation();
    }
    this.isSyncErrorsOpen = !this.isSyncErrorsOpen;
    if (this.isSyncErrorsOpen) {
      this.loadSyncErrors();
    }
    this.cdr.detectChanges();
  }

  closeSyncErrors() {
    this.isSyncErrorsOpen = false;
    this.cdr.detectChanges();
  }

  async loadSyncErrors() {
    const syncService = OfflineSyncService.getInstance();
    this.syncErrors = await syncService.getErrors();
    this.cdr.detectChanges();
  }

  async dismissSyncError(id: number) {
    const syncService = OfflineSyncService.getInstance();
    await syncService.dismissError(id);
    this.syncErrors = this.syncErrors.filter((e) => e.id !== id);
    this.cdr.detectChanges();
  }

  /** بازگرداندن درخواست ردشده به صف و پردازش فوری (اصلاح ۶ — باز شدن صف مسدود) */
  async retrySyncError(id: number) {
    const syncService = OfflineSyncService.getInstance();
    await syncService.retryError(id);
    this.syncErrors = this.syncErrors.filter((e) => e.id !== id);
    this.toast.show('info', 'درخواست به صف ارسال برگشت و دوباره تلاش می‌شود.');
    this.cdr.detectChanges();
  }

  /** باز/بستن نمایش payload یک خطا */
  expandedErrorId: number | null = null;
  toggleErrorPayload(id: number) {
    this.expandedErrorId = this.expandedErrorId === id ? null : id;
    this.cdr.detectChanges();
  }

  /** نمایش خوانای بدنهٔ درخواست ردشده — دادهٔ کاربر که سرور نپذیرفت */
  formatErrorPayload(body: any): { key: string; value: string }[] {
    if (!body || typeof body !== 'object') return [];
    return Object.entries(body)
      .filter(([k]) => !k.startsWith('_'))
      .slice(0, 12)
      .map(([k, v]) => ({
        key: k,
        value: v === null || v === undefined ? '—'
          : typeof v === 'object' ? JSON.stringify(v).slice(0, 120)
          : String(v).slice(0, 120),
      }));
  }

  async dismissAllSyncErrors() {
    const syncService = OfflineSyncService.getInstance();
    await syncService.dismissAllErrors();
    this.syncErrors = [];
    this.isSyncErrorsOpen = false;
    this.cdr.detectChanges();
  }

  formatSyncTime(timestamp: number): string {
    const date = new Date(timestamp);
    return date.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  }

  /** آیا ماژولی دارای قابلیت تعویض و مدیریت انبار است؟ (بر پایه اکستنشن layoutNav) */
  get hasWarehouseSwitcher(): boolean {
    if (this.isCompaniesOnlyShell) return false;
    return this.moduleRegistry.getExtensions('layoutNav').some(e => e.extension.showWarehouseSwitcher);
  }

  get deepSyncScopeLabel(): string {
    return this.hasWarehouseSwitcher ? 'انبار' : 'پروژه / کارگاه';
  }

  /** ──── Sidebar Navigation Signals ──── */
  readonly primaryNavItems = computed(() => {
    // اگر ماژول انبار نصب نیست یا کاربر در سامانه کارکرد و مالی است، منوهای انبارداری مخفی می‌شوند
    // در اپ ماژولی که سوییچر انبار ندارد (مثل سامانهٔ مالی) منوهای انبارداری مخفی‌اند
    const active = this.activeAppModule;
    if (!this.hasWarehouseSwitcher || (active && !active.extensions?.layoutNav?.showWarehouseSwitcher)) {
      return [];
    }
    const switcherCode = this.switcherModule?.code;

    const userPerms = this.auth.userPermissions();
    const isAdmin = userPerms.includes('admin_all');
    
    let items = this.store.isWarehouseContext() ? this.warehouseNavItems : this.systemNavItems;
    
    return items.filter(item => {
      if (item.isAccounting) return false;
      if (!this.sectionToggles.isEnabled(item.sectionKey)) return false;
      // آیتم متعلق به ماژول دیگر در منوی انبارداری نمی‌آید
      const owner = item.module ? this.moduleRegistry.getSpec(item.module) : undefined;
      if (owner && owner.code !== switcherCode) return false;
      if (isAdmin) return true;
      // آیتمی که ماژولش چند مجوز جایگزین اعلام کرده، با هر یک از آن‌ها دیده می‌شود
      if (item.anyPermissions?.length) {
        return item.anyPermissions.some(p => userPerms.includes(p)) || this.categoryUnlocks(item);
      }
      return userPerms.includes(item.permission) || this.categoryUnlocks(item);
    });
  });

  /**
   * ت۵: آیتم منو با داشتن دست‌کم یک مجوز از دستهٔ مجوزی که آن را باز می‌کند هم دیده می‌شود
   * (`permissionCategory` آیتم، یا دسته‌ای از همان ماژول که `menu`ش برابر `id` آیتم است). بررسی‌های مجوز خود آیتم سر جایشان‌اند.
   */
  private categoryUnlocks(item: ModuleNavItem): boolean {
    if (item.permissionCategory && item.module) {
      return !!this.permissionService?.hasInCategory(item.module, item.permissionCategory);
    }
    return !!item.module && !!this.permissionService?.menuUnlocked(item.module, item.id);
  }

  /**
   * منوی یک نقش مالی: فقط در سامانه مالی و برای هر نقشی که کاربر دارد (کاربر چندنقشه منوی همهٔ نقش‌هایش را با هم می‌بیند
   * و نقش فعال از روی صفحهٔ بازشده تعیین می‌شود؛ سوپریوزر همه را می‌بیند)؛ آیتمی که گارد مسیر (ROUTE_PERMISSIONS) رد می‌کند نمایش داده نمی‌شود.
   */
  private roleNavItems(role: string): ModuleNavItem[] {
    const cfg = this.getRoleNavConfig(role);
    if (!cfg || this.activeAppModule?.extensions?.layoutNav?.showWarehouseSwitcher || this.store.isWarehouseContext()) {
      return [];
    }
    const userPerms = this.auth.userPermissions();
    const isAdmin = userPerms.includes('admin_all');
    if (!isAdmin && !this.personaService.availableRoles().some(r => r.code === role)) {
      return [];
    }
    // نشانگر تهی: داشتن همین نقش (که بالاتر سنجیده شد) خودش نشانگر نقش است
    const hasRoleMarker = cfg.roleMarkers.length === 0 || cfg.roleMarkers.some(m => userPerms.includes(m));
    return cfg.items.filter(item => {
      if (!this.sectionToggles.isEnabled(item.sectionKey)) return false;
      if (isAdmin) return true;
      const hasItemPerm = item.anyPermissions?.length ? item.anyPermissions.some(p => userPerms.includes(p)) : userPerms.includes(item.permission);
      return (hasRoleMarker || hasItemPerm || this.categoryUnlocks(item)) && hasRoutePermission(item.id, userPerms);
    });
  }

  /**
   * آیتم‌های شخصی سراسری پلتفرم و اپ فعال در هر پوستهٔ غیرانبارداری:
   * نخست `PLATFORM_PERSONAL_NAV_ITEMS` (با `visibleWhen`) و سپس آیتم‌های شخصی ماژول فعال.
   */
  readonly personalNavItems = computed<ModuleNavItem[]>(() => {
    if (this.store.isWarehouseContext() || this.activeAppModule?.extensions?.layoutNav?.showWarehouseSwitcher) {
      return [];
    }
    const userPerms = this.auth.userPermissions();
    const isAdmin = userPerms.includes('admin_all');
    const isVisible = (item: ModuleNavItem): boolean => {
      if (!this.sectionToggles.isEnabled(item.sectionKey)) return false;
      return item.visibleWhen ? item.visibleWhen(this.injector) : (isAdmin || userPerms.includes(item.permission));
    };
    const platformItems = PLATFORM_PERSONAL_NAV_ITEMS.filter(isVisible);
    const active = this.activeAppModule;
    const moduleItems = active
      ? this.moduleRegistry.getExtensions('layoutNav')
          .filter(e => e.moduleCode === active.code)
          .flatMap(e => e.extension.personalItems || [])
          .filter(isVisible)
      : [];
    return [...platformItems, ...moduleItems];
  });

  /**
   * آیتم‌های ماژولی گروه «عمومی» (زیر «شرکت‌ها»؛ `layoutNav.generalItems` همهٔ ماژول‌های نصب‌شده، با هر اپ فعال).
   * مثل منوی شخصی در حالت انبار و اپ دارای سوییچر انبار پنهان است، جز در پوستهٔ شرکت‌ها؛ کاربرِ بی‌برنامه در پوستهٔ
   * شرکت‌ها فقط آیتم‌های `showInCompaniesShell` را می‌بیند.
   */
  readonly generalNavItems = computed<Array<{ moduleCode: string; item: ModuleNavItem }>>(() => {
    if (this.store.isWarehouseContext()) return [];
    if (!this.isCompaniesShell && this.activeAppModule?.extensions?.layoutNav?.showWarehouseSwitcher) return [];
    const userPerms = this.auth.userPermissions();
    const isAdmin = userPerms.includes('admin_all');
    const companiesOnly = this.isCompaniesOnlyShell;
    const isVisible = (item: ModuleNavItem): boolean =>
      (!companiesOnly || !!item.showInCompaniesShell)
      && this.sectionToggles.isEnabled(item.sectionKey)
      && (item.visibleWhen ? item.visibleWhen(this.injector) : (isAdmin || userPerms.includes(item.permission)));
    const coreEntries = CORE_GENERAL_NAV_ITEMS
      .filter(isVisible)
      .map(item => ({ moduleCode: 'core', item }));
    const moduleEntries = this.moduleRegistry.getExtensions('layoutNav')
      .flatMap(e => (e.extension.generalItems || []).map(item => ({ moduleCode: e.moduleCode, item })))
      .filter(({ item }) => isVisible(item) && !coreEntries.some(c => c.item.id === item.id));
    return [...coreEntries, ...moduleEntries];
  });

  /** گروه «عمومی» دیده می‌شود: «شرکت‌ها» یا دست‌کم یک آیتم ماژولی */
  get showGeneralGroup(): boolean {
    return this.showCompaniesLink || this.generalNavItems().length > 0;
  }

  isGeneralItemActive(entry: { moduleCode: string; item: ModuleNavItem }): boolean {
    const url = this.currentUrl().split('?')[0].split('#')[0];
    const route = this.moduleNavItemRoute(entry.moduleCode, entry.item);
    return url === route || url.startsWith(route + '/');
  }

  openGeneralItem(entry: { moduleCode: string; item: ModuleNavItem }): void {
    this.openModuleNavItem(entry.moduleCode, entry.item);
  }

  /** شمارندهٔ نشان کنار آیتم منوی شخصی (وقتی صفر یا کمتر باشد نمایش داده نمی‌شود) */
  personalItemBadge(item: ModuleNavItem): number {
    return item.badgeCount ? item.badgeCount(this.injector) : 0;
  }

  readonly orgAdminNavItems = computed(() => this.roleNavItems('org_admin'));
  readonly employeeNavItems = computed(() => this.roleNavItems('operator'));
  readonly supervisorNavItems = computed(() => this.roleNavItems('supervisor'));
  readonly accountantNavItems = computed(() => this.roleNavItems('accountant'));
  readonly managerNavItems = computed(() => this.roleNavItems('manager'));
  readonly treasurerNavItems = computed(() => this.roleNavItems('treasury'));

  /**
   * آیتم‌های ماژول‌های دیگر که فاقد سوییچر انبارند و جزو منوهای نقش مالی نیستند
   */
  readonly otherModuleNavSections = computed(() => {
    if (this.store.isWarehouseContext()) {
      return [];
    }
    const userPerms = this.auth.userPermissions();
    const isAdmin = userPerms.includes('admin_all');
    const sections: Array<{ module: { code: string; titleFa: string; icon?: string }; items: ModuleNavItem[] }> = [];

    const exts = this.moduleRegistry.getExtensions('layoutNav');
    for (const ext of exts) {
      if (ext.extension.showWarehouseSwitcher) continue;
      const modCode = (ext as any).moduleCode || ext.module?.code;
      // ماژول دارای منوهای نقش (کلید roleMenus) جداگانه رندر می‌شود
      if (Array.isArray(ext.extension.roleMenus)) {
        continue;
      }
      const candidateItems = ext.extension.primaryItems || ext.extension.contextItems || [];
      if (candidateItems.length === 0) continue;

      const spec = this.moduleRegistry.getSpec(modCode) || ext.module;
      const visibleItems = candidateItems.filter(item => {
        if (!this.sectionToggles.isEnabled(item.sectionKey)) return false;
        if (isAdmin) return true;
        const hasItemPerm = item.anyPermissions?.length
          ? item.anyPermissions.some(p => userPerms.includes(p))
          : userPerms.includes(item.permission);
        return hasItemPerm || this.categoryUnlocks(item);
      });

      if (visibleItems.length > 0) {
        sections.push({
          module: {
            code: modCode,
            titleFa: spec?.titleFa || modCode,
            icon: spec?.icon
          },
          items: visibleItems
        });
      }
    }
    return sections;
  });

  get otherModuleTotalItemsCount(): number {
    return this.otherModuleNavSections().reduce((sum, s) => sum + s.items.length, 0);
  }

  /** مسیر آیتم سامانه‌های دیگر از ماژول صاحبش، نه از شناسه؛ تا شناسهٔ هم‌نام (مثل dashboard) به انبار نرود */
  moduleNavItemRoute(moduleCode: string, item: ModuleNavItem): string {
    if (item.route) return item.route;
    const prefix = this.moduleRegistry.getSpec(moduleCode)?.routePrefix || '';
    return `${prefix}/${item.id}`;
  }

  openModuleNavItem(moduleCode: string, item: ModuleNavItem): void {
    this.closeSidebar();
    this.router.navigate([this.moduleNavItemRoute(moduleCode, item)]);
  }

  isModuleNavItemActive(moduleCode: string, item: ModuleNavItem): boolean {
    this.store.currentTab(); // وابستگی واکنشی: با هر تغییر تب دوباره سنجیده شود
    const url = (this.router.url || '').split('?')[0].split('#')[0];
    const route = this.moduleNavItemRoute(moduleCode, item);
    if (url !== route && !url.startsWith(route + '/')) return false;
    const sec = this.otherModuleNavSections().find(s => s.module.code === moduleCode);
    if (!sec) return true;
    // اگر آیتم دقیق‌تر (مسیر بلندتر) در همین ماژول با نشانی جاری هم‌خوان است، آیتم ریشه هم‌زمان روشن نمی‌شود
    return !sec.items.some(other => {
      if (other.id === item.id) return false;
      const otherRoute = this.moduleNavItemRoute(moduleCode, other);
      return otherRoute.length > route.length && (url === otherRoute || url.startsWith(otherRoute + '/'));
    });
  }

  readonly navItems = computed(() => [
    ...this.personalNavItems(),
    ...this.primaryNavItems(),
    ...this.orgAdminNavItems(),
    ...this.employeeNavItems(),
    ...this.supervisorNavItems(),
    ...this.accountantNavItems(),
    ...this.managerNavItems(),
    ...this.treasurerNavItems(),
    ...this.otherModuleNavSections().flatMap(s => s.items)
  ]);
  
  get isSidebarOpen() { return this.store.isSidebarOpen(); }
  get currentTab() { return this.store.currentTab(); }
  get userAvatar() { return this.auth.userAvatar(); }
  get userName() { return this.auth.userName(); }
  get userRole() { return this.auth.userRoleTitles()[0] || ''; }

  openSidebar() { this.store.openSidebar(); }
  closeSidebar() { this.store.closeSidebar(); }
  toggleSidebar() { if (this.isSidebarOpen) this.closeSidebar(); else this.openSidebar(); }

  /**
   * تب‌های پویای نوار پایین موبایل: گزینه‌های منوی فعال به ترتیب سایدبار (نام مختصر)؛
   * پوستهٔ شرکت‌ها: «شرکت‌ها» و در صورت دسترسی «مدارک شرکت». نوار یک یا دو مورد (سنجاق، پراستفاده یا اول منو) را نشان می‌دهد
   * و باقی را در پنل «بیشتر»؛ `url` برای باز کردن از صفحه‌های بیرون از پوسته.
   */
  readonly mobileBottomNavItems = computed<MobileBottomNavItem[]>(() => {
    const companiesItem: MobileBottomNavItem = {
      id: MOBILE_NAV_COMPANIES, label: 'شرکت‌ها', title: 'فهرست شرکت‌های من', icon: 'building',
      active: this.isCompaniesShell && !this.isArchiveShellPage, url: '/app/companies'
    };
    // آیتم‌های ماژولی گروه «عمومی» جای پیشین منوی شخصی (اول) را می‌گیرند و «شرکت‌ها» مثل قبل آخر می‌ماند
    const generalItems: MobileBottomNavItem[] = this.generalNavItems().map(entry => ({
      id: `${MOBILE_NAV_GENERAL_PREFIX}${entry.moduleCode}:${entry.item.id}`,
      label: entry.item.shortLabel || entry.item.label, title: entry.item.label,
      icon: this.menuIcon(entry.item.icon, 'box') as string, active: this.isGeneralItemActive(entry),
      url: this.moduleNavItemRoute(entry.moduleCode, entry.item)
    }));
    if (this.isCompaniesShell) {
      return [companiesItem, ...generalItems];
    }
    const tabItems = [
      ...this.personalNavItems(),
      ...this.primaryNavItems(),
      ...this.orgAdminNavItems(),
      ...this.employeeNavItems(),
      ...this.supervisorNavItems(),
      ...this.accountantNavItems(),
      ...this.managerNavItems(),
      ...this.treasurerNavItems(),
    ].filter((item, i, all) => !item.isPending && all.findIndex(x => x.id === item.id) === i);
    const items: MobileBottomNavItem[] = [...generalItems, ...tabItems.map(item => ({
      id: item.id, label: item.shortLabel || item.label, title: item.label,
      icon: this.menuIcon(item.icon, 'box') as string, active: this.currentTab === item.id,
      url: this.resolveRouteForTab(item.id)
    }))].filter((item, i, all) => all.findIndex(x => x.url === item.url) === i);
    for (const sec of this.otherModuleNavSections()) {
      for (const item of sec.items) {
        items.push({
          id: `${MOBILE_NAV_MODULE_PREFIX}${sec.module.code}:${item.id}`, label: item.shortLabel || item.label, title: item.label,
          icon: this.menuIcon(item.icon, 'box') as string, active: this.isModuleNavItemActive(sec.module.code, item),
          url: this.moduleNavItemRoute(sec.module.code, item)
        });
      }
    }
    if (this.showCompaniesLink) {
      items.push(companiesItem);
    }
    return items;
  });

  onMobileBottomNavItem(id: string): void {
    if (id === MOBILE_NAV_COMPANIES) {
      this.openCompaniesList();
    } else if (id.startsWith(MOBILE_NAV_MODULE_PREFIX)) {
      const [code, ...rest] = id.slice(MOBILE_NAV_MODULE_PREFIX.length).split(':');
      const item = this.otherModuleNavSections().find(s => s.module.code === code)?.items.find(i => i.id === rest.join(':'));
      if (item) this.openModuleNavItem(code, item);
    } else if (id.startsWith(MOBILE_NAV_GENERAL_PREFIX)) {
      const entry = this.generalNavItems().find(e => `${MOBILE_NAV_GENERAL_PREFIX}${e.moduleCode}:${e.item.id}` === id);
      if (entry) this.openGeneralItem(entry);
    } else {
      this.switchTab(id);
    }
  }

  /** ماژولی که تب را در منوهای نقش یا extraRouteTabs خود اعلام کرده است (آیتم «عمومی» بی نشانی مستقیم هم) */
  private tabOwnerModule(tabId: string): WhFrontendModule | undefined {
    for (const e of this.moduleRegistry.getExtensions('layoutNav')) {
      const owns = !!e.extension.extraRouteTabs?.includes(tabId) ||
        !!e.extension.personalItems?.some(i => i.id === tabId) ||
        !!e.extension.generalItems?.some(i => i.id === tabId && !i.route) ||
        !!e.extension.roleMenus?.some(m => m.items.some(i => i.id === tabId));
      if (owns) return e.module ?? this.moduleRegistry.getSpec(e.moduleCode);
    }
    return undefined;
  }

  private resolveRouteForTab(tabId: string): string {
    const coreGeneralItem = CORE_GENERAL_NAV_ITEMS.find(i => i.id === tabId);
    if (coreGeneralItem?.route) {
      return coreGeneralItem.route;
    }

    const platformItem = PLATFORM_PERSONAL_NAV_ITEMS.find(i => i.id === tabId);
    if (platformItem?.route) {
      return platformItem.route;
    }

    const opsSpec = this.moduleRegistry.getSpec('operations');
    const opsPrefix = opsSpec?.routePrefix || '/app/operations';

    // ۱. شناسه‌های مشترک (audit، health) زیر پیشوند اپ فعال حل می‌شوند
    if (tabId === 'audit' || tabId === 'health') {
      if (this.personaService.activeApp() === 'operations') {
        return `${opsPrefix}/${tabId}`;
      }
      const prefix = this.activeAppModule?.routePrefix || this.switcherModule?.routePrefix || '/app';
      return `${prefix}/${tabId}`;
    }

    // ۲. تب‌هایی که یک ماژول در منوهای نقش یا extraRouteTabs اعلام کرده است
    const owner = this.tabOwnerModule(tabId);
    if (owner) {
      return `${owner.routePrefix}/${tabId}`;
    }

    // ۳. جستجو در کلیه ماژول‌های ثبت‌شده (شامل ماژول‌های دیگر مثل sample)
    for (const mod of this.moduleRegistry.getInstalledModules()) {
      const layoutNav = mod.extensions?.layoutNav;
      if (!layoutNav) continue;

      const allItems: ModuleNavItem[] = [
        ...(layoutNav.generalItems || []),
        ...(layoutNav.personalItems || []),
        ...(layoutNav.primaryItems || []),
        ...(layoutNav.contextItems || []),
        ...(layoutNav.roleMenus?.flatMap(m => m.items) || [])
      ];
      const found = allItems.find(i => i.id === tabId);
      if (found) {
        if (found.route) return found.route;
        const prefix = mod.routePrefix || '';
        return prefix ? `${prefix}/${found.id}` : `/${found.id}`;
      }
    }

    // ۴. پیش‌فرض در بافت انبارداری
    return `${this.switcherModule?.routePrefix || '/app'}/${tabId}`;
  }

  /** role: نقشِ گروه منویی که آیتم از آن باز شد؛ نقش فعال همان می‌شود (آیتم مشترک چند نقش، نقش همان گروه را می‌گیرد) */
  switchTab(tabId: string, role?: string) {
    this.closeSidebar();
    const route = this.resolveRouteForTab(tabId);
    const persona = this.personaService;
    if (role && role !== persona.activeRole() && !persona.isSuperuser()
      && persona.availableRoles().some(r => r.code === role)) {
      persona.switchRole(role, false);
    }
    this.router.navigate([route]);
  }

  /** ──── Warehouse Selector ──── */
  get warehouseSwitcherValue() { return this.store.activeWarehouseId(); }

  get currentWarehouse() {
    const activeId = this.store.activeWarehouseId();
    return this.state.appState.projects.find((x: any) => x.id === Number(activeId));
  }

  onWarehouseChanged(id: number | string | null): void {
    this.store.setActiveWarehouse(id);
    this.state.appState.activeWarehouseId = id as any;
  }

  exitWarehouseMode(fromSidebarSwitch = false) {
    if (fromSidebarSwitch) {
      this.store.setLastWarehouseTab(this.currentTab);
      this.store.setIsSwitchingWarehouse(true);
    } else {
      this.store.setIsSwitchingWarehouse(false);
    }
    this.store.setWarehouseContext(false);
    const navExts = this.moduleRegistry.getExtensions('layoutNav');
    // خروج از حالت انبار به مسیر ماژول صاحب سوییچر انبار؛ فقط اگر نبود، اولین مسیر خروج دیگر
    const exitExt = navExts.find(e => e.extension.showWarehouseSwitcher && e.extension.defaultExitRoute)
      ?? navExts.find(e => e.extension.defaultExitRoute);
    const exitRoute = exitExt?.extension.defaultExitRoute;
    if (exitRoute) {
      this.router.navigate([exitRoute]);
    } else {
      this.router.navigate(['/app/launcher']);
    }
  }

  get progressStats() {
    const isWh = this.store.isWarehouseContext();
    const projects = this.state.appState.projects || [];
    
    let total = 0;
    let counted = 0;
    
    if (isWh) {
      const activeId = this.store.activeWarehouseId();
      const current = projects.find((x: any) => x.id === Number(activeId));
      if (current) {
        total = current.total_quantity || 0;
        counted = current.counted_quantity || 0;
      }
    } else {
      total = projects.reduce((sum: number, p: any) => sum + (p.total_quantity || 0), 0);
      counted = projects.reduce((sum: number, p: any) => sum + (p.counted_quantity || 0), 0);
    }
    
    const percent = total > 0 ? Math.round((counted / total) * 100) : 0;
    
    let colorClass = 'bg-indigo-600';
    if (percent === 100) colorClass = 'bg-emerald-500';
    else if (percent > 70) colorClass = 'bg-blue-500';
    else if (percent > 30) colorClass = 'bg-indigo-500';
    else if (percent > 0) colorClass = 'bg-amber-500';
    else colorClass = 'bg-slate-400';
    
    return {
      total,
      counted,
      percent,
      colorClass,
      label: isWh ? 'پیشرفت انبار:' : 'پیشرفت کل پروژه:',
      tooltip: `شمارش شده: ${counted} از ${total} ردیف`
    };
  }

  /** ──── Logout & Settings ──── */
  goToChangePassword() {
    this.closeSidebar();
    this.router.navigate(['/change-password']);
  }

  async logout() {
    // پیام‌های چتِ ارسال‌نشده با خروج عمدی پاک می‌شوند (حریم خصوصی دستگاه مشترک)؛ فقط پس از تأیید صریح کاربر
    const unsentChat = await this.commService.unsentOutboxCount().catch(() => 0);
    if (unsentChat > 0) {
      const confirmedChat = await this.confirmDialog.open({
        title: 'پیام‌های ارسال‌نشده دارید!',
        message: `${faNumber(unsentChat)} پیام چت هنوز فرستاده نشده است. با خروج، پیام‌های ارسال‌نشده و فایل‌هایشان از این دستگاه پاک می‌شوند.`,
        confirmText: 'پاک کن و خارج شو',
        cancelText: 'انصراف (پیشنهادی)',
        type: 'danger',
      });
      if (!confirmedChat) return;
    }

    // هشدار جدی وقتی تغییرات ارسال‌نشده در صف است — دادهٔ کاربر نباید بی‌خبر رها شود.
    // (Dexie در logout پاک نمی‌شود؛ پس از ورود مجددِ همان کاربر، صف ارسال می‌شود.)
    if (this.pendingCount > 0) {
      const confirmed = await this.confirmDialog.open({
        title: 'تغییرات ارسال‌نشده دارید!',
        message: `${this.pendingCount} تغییر هنوز به سرور ارسال نشده است. اگر خارج شوید، این تغییرات تا ورود مجدد شما روی همین دستگاه معلق می‌مانند و از دستگاه دیگری در دسترس نیستند. پیشنهاد می‌شود اول همگام‌سازی کنید.`,
        confirmText: 'با این حال خارج شو',
        cancelText: 'انصراف (پیشنهادی)',
        type: 'danger',
      });
      if (!confirmed) return;
    } else if (unsentChat === 0) {
      const confirmed = await this.confirmDialog.open({
        title: 'خروج از حساب',
        message: 'آیا مطمئنید می‌خواهید از حساب کاربری خارج شوید؟',
        confirmText: 'بله، خروج',
        cancelText: 'انصراف',
        type: 'warning',
      });
      if (!confirmed) return;
    }

    // پیام‌های چت فقط پس از تأیید همهٔ هشدارها پاک می‌شوند
    if (unsentChat > 0) await this.commService.discardOutboxForLogout().catch(() => undefined);
    this.auth.logout();
  }

  /** ──── Private ──── */
  /** عنوان صفحه‌ای که در فهرست زیر نیست: برچسب همان گزینه در منوی ماژول‌های نصب‌شده */
  private navLabelForTab(tab: string, url?: string): string {
    const coreGeneralItem = CORE_GENERAL_NAV_ITEMS.find(i => i.id === tab);
    if (coreGeneralItem) return coreGeneralItem.label;
    const platformItem = PLATFORM_PERSONAL_NAV_ITEMS.find(i => i.id === tab);
    if (platformItem) return platformItem.label;
    const cleanUrl = (url || '').split('?')[0];
    let routeMatch = '';
    for (const e of this.moduleRegistry.getExtensions('layoutNav')) {
      const nav = e.extension;
      const items: ModuleNavItem[] = [
        ...(nav.generalItems || []),
        ...(nav.personalItems || []),
        ...(nav.primaryItems || []),
        ...(nav.contextItems || []),
        ...(nav.roleMenus?.flatMap(m => m.items) || [])
      ];
      const found = items.find(i => i.id === tab);
      if (found) return found.label;
      if (!routeMatch && cleanUrl) {
        const byRoute = items.find(i => i.route === cleanUrl);
        if (byRoute) routeMatch = byRoute.label;
      }
    }
    return routeMatch;
  }

  /** عنوان فارسی تعریف‌شده روی مسیر فعال (در data.title روت) */
  private activeRouteTitle(): string {
    let title = '';
    let r: ActivatedRoute | null | undefined = this.shellRoute;
    while (r) {
      const t = r.snapshot?.data?.['title'];
      if (typeof t === 'string' && t.trim()) title = t.trim();
      r = r.firstChild;
    }
    return title;
  }

  private updateTitle(tab: string, url = this.currentUrl()) {
    const titles: any = {
      'my-tasks': 'کارهای من',
      dashboard: 'داشبورد مانیتورینگ',
      projects: 'انبارها',
      dispatch: 'تخصیص کالا',
      users: 'کاربران و نقش‌ها',
      tasks: 'کارها',
      labels: 'لیبل‌زن هوشمند',
      docs: 'انبار',
      'id-cards': 'صدور کارت پرسنلی و گیت‌پاس',
      feeding: 'مدیریت و تغذیه MT26/49 (به‌زودی)',
      settings: 'تنظیمات',
      counter: 'کارتابل انبارگردان',
      customs: 'کارتابل مالی',
      supervisor: 'کارتابل سرپرست شمارش',
      'manager-review': 'بررسی نهایی رکوردها',
      'label-designer': 'طراحی و کانفیگ لیبل/QR',
      audit: 'رهگیری تغییرات',
      'wh-settings': 'تنظیمات انبار',
      'count-tracking': 'پیگیری وضعیت شمارش',
      reports: 'گزارش‌ساز پویا',
      'manager-approvals': 'کارتابل تاییدات و بررسی مدیر',
      'profiles': 'بانک پرونده‌های پرسنل و ناوگان',
      'personnel-profiles': 'بانک پرونده‌های پرسنل و ناوگان',
      'base-settings': 'تنظیمات پایه و فرمول‌های محاسباتی',
      'employee-attendance': 'ثبت کارکرد پرسنل (پنل کارمند)',
      'employee-fleet': 'کارکرد ماشین‌آلات و تردد (پنل کارمند)',
      'employee-invoices': 'ثبت دستور پرداخت هزینه و طرف‌حساب (پنل کارمند)',
      invoices: 'دستور پرداخت',
      'employee-petty-cash': 'مدیریت و ثبت اسناد تن‌خواه (پنل کارمند)',
      'employee-new-vehicle': 'تعریف خودرو و ناوگان جدید (پنل کارمند)',
      'employee-new-personnel': 'تعریف پرسنل و همکار جدید (پنل کارمند)',
      personnel: 'پرسنل: ثبت، تایید، کارکرد، حقوق و احکام',
      'supervisor-personnel': 'پرسنل، کارکرد و درخواست‌های تغییر (پنل سرپرست کارگاه)',
      'supervisor-attendance': 'تایید کارکرد پرسنل (پنل سرپرست کارگاه)',
      'supervisor-fleet': 'تایید کارکرد ماشین‌آلات (پنل سرپرست کارگاه)',
      'supervisor-invoices': 'تایید دستورهای پرداخت هزینه (پنل سرپرست کارگاه)',
      'supervisor-new-profiles': 'تایید پرسنل و ناوگان جدید (پنل سرپرست کارگاه)',
      'supervisor-period-lock': 'بستن دوره کارکرد ماهانه (پنل سرپرست کارگاه)',
      'accountant-personnel': 'پرسنل، احکام مالی و درخواست‌های تغییر (پنل حسابدار)',
      'accountant-new-profiles': 'تایید مالی پرونده‌های تازه و تغییرات (پنل حسابدار)',
      'accountant-payroll': 'حقوق و دستمزد ماهانه (پنل حسابدار)',
      'accountant-fleet': 'تسویه و کارکرد ناوگان (پنل حسابدار)',
      'accountant-invoices': 'ممیزی دستورهای پرداخت هزینه (پنل حسابدار)',
      'accountant-petty-cash': 'ممیزی اسناد تن‌خواه (پنل حسابدار)',
      'accountant-diskettes': 'دیسکت‌های بیمه، مالیات و بانک (پنل حسابدار)',
      'accountant-counterparties': 'مدیریت طرف‌حساب‌های مالی (پنل حسابدار)',
      'manager-dashboard': 'داشبورد هوش مدیریتی و شاخص‌ها (پنل مدیر)',
      'manager-personnel': 'تصویب پرسنل و درخواست‌های تغییر (پنل مدیر)',
      'manager-fleet': 'تصویب ناوگان و تسویه (پنل مدیر)',
      'manager-budget': 'پایش و کنترل سقف بودجه بخش‌ها (پنل مدیر)',
      'manager-contracts': 'تصویب احکام کارگزینی و قراردادها (پنل مدیر)',
      'manager-petty-cash': 'تن‌خواه (پنل مدیر)',
      'manager-reports': 'گزارشات جامع و تحلیلی مدیریت (پنل مدیر)',
      'treasurer-disbursements': 'پرداخت مکانیزه حقوق و کارکرد ناوگان (پنل خزانه‌دار)',
      'treasurer-invoices': 'پرداخت دستورهای پرداخت (پنل خزانه‌دار)',
      'treasurer-petty-cash': 'شارژ دفاتر تن‌خواه (پنل خزانه‌دار)',
      'petty-statement': 'صورت‌حساب تنخواه',
      'treasurer-bank-accounts': 'مدیریت حساب‌های بانکی و صندوق‌ها (پنل خزانه‌دار)',
      'treasurer-cheques': 'مدیریت چک‌های صیادی و تقویم سررسید (پنل خزانه‌دار)',
      'treasurer-reconciliation': 'مغایرت‌گیری بانکی و تقویم نقدینگی (پنل خزانه‌دار)',
      companies: 'مدیریت شرکت‌ها و هلدینگ',
      health: 'مرکز جامع پایش سلامت و تاب‌آوری سامانه'
    };
    const routeTitle = this.activeRouteTitle();
    this.currentTitle = this.isArchiveShellPage
      ? 'بایگانی'
      : this.isCompaniesShell
      ? 'شرکت‌های من'
      : (routeTitle || titles[tab] || this.navLabelForTab(tab, url) || tab);
    this.baseTitle = `${this.appTitle} — ${this.currentTitle}`;
    document.title = this.isOffline ? `📴 آفلاین — ${this.baseTitle}` : this.baseTitle;
  }
}
