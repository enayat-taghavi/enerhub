import { Route, Router, Routes } from '@angular/router';
import { inject } from '@angular/core';
import { AuthStore } from './core/stores/auth.store';
import { AuthService } from './core/auth/auth.service';
import { Login } from './modules/common/components/login/login';
import { Layout } from './modules/common/components/layout/layout';
import { AppLauncherComponent } from './modules/common/components/app-launcher/app-launcher';
import { MyTasksComponent } from './modules/common/components/my-tasks/my-tasks';
import { TaskCreatePageComponent } from './modules/common/components/tasks/task-create-page/task-create-page';
import { TaskDetailPageComponent } from './modules/common/components/tasks/task-detail-page/task-detail-page';
import { TaskThreadPageComponent } from './modules/common/components/tasks/task-thread-page/task-thread-page';
import { ReminderEditPageComponent } from './modules/common/components/tasks/reminder-edit-page/reminder-edit-page';
import { OutboxPageComponent } from './modules/common/components/outbox/outbox-page';
import { OutboxErrorPageComponent } from './modules/common/components/outbox/outbox-error-page';
import { ChatPageComponent } from './modules/common/components/communications/chat-page/chat-page.component';
import { ChangePassword } from './modules/common/components/change-password/change-password';
import { VerifyCard } from './modules/common/components/verify-card/verify-card';
import { AuthGuard, AuthGuardChild, moduleCompanyGuard } from './core/auth/auth.guard';
import { LoginGuard } from './core/auth/login.guard';
import { companyHasModule } from './core/models/company.model';
import { OperationsGuard, OperationsGuardChild, CompaniesManageGuard, ArchiveAccessGuard } from './core/guards/operations.guard';
import { OperationsLayoutComponent } from './modules/common/components/operations/operations-layout/operations-layout';
import { OperationsCockpitComponent } from './modules/common/components/operations/operations-cockpit/operations-cockpit';
import { SettingsBackupTabComponent } from './modules/common/components/settings/tabs/settings-backup-tab/settings-backup-tab';
import { OperationsSyncMonitorComponent } from './modules/common/components/operations/operations-sync-monitor/operations-sync-monitor';
import { Users } from './modules/common/components/users/users';
import { CompaniesManagementComponent } from './modules/common/components/operations/companies/companies';
import { companiesLeaveGuard } from './modules/common/components/operations/companies/companies-leave.guard';
import { Audit } from './modules/common/components/audit/audit';
import { HealthDashboardComponent } from './modules/common/components/health-dashboard/health-dashboard';
import { IntegrationsListComponent } from './modules/common/components/operations/operations-integrations/integrations-list/integrations-list';
import { IntegrationDetailComponent } from './modules/common/components/operations/operations-integrations/integration-detail/integration-detail';
import { ModuleRegistryService, WhFrontendModule } from './core/modules/module-registry.service';
import { redirectToCompanyDocuments } from './core/modules/documents-archive-route';
import { ActiveCompanyService } from './core/services/active-company.service';

import { INSTALLED_MODULES } from './modules/installed-modules';

/** مسیر ریشه‌ی یک ماژول نصب‌شده (برای آزمون با ماژول ساختگی هم صادر شده است) */
export function moduleRoute(m: WhFrontendModule): Route {
  const cleanPrefix = m.routePrefix.replace(/^\//, '');
  return {
    path: cleanPrefix,
    component: Layout,
    canMatch: [
      () => {
        const reg = inject(ModuleRegistryService);
        if (!reg.isModuleInstalled(m.code)) return false;
        // ماژولی که مدیر کل برای شرکت فعال خاموش کرده است (enabled_modules)، مسیرش تطبیق نمی‌خورد
        const activeCompany = inject(ActiveCompanyService, { optional: true });
        return !activeCompany?.activeCompany || companyHasModule(activeCompany.activeCompany, m.code);
      }
    ],
    canActivate: [
      AuthGuard,
      moduleCompanyGuard(m.code)
    ],
    canActivateChild: [AuthGuardChild],
    loadChildren: m.routes!
  };
}

const dynamicModuleRoutes: Routes = INSTALLED_MODULES.filter(m => typeof m.routes === 'function').map(moduleRoute);

export const routes: Routes = [
  // ─── احراز هویت و صفحات عمومی ─────────────────────────
  { path: 'login', component: Login, canActivate: [LoginGuard] },
  {
    path: 'download',
    loadComponent: () => import('./modules/common/components/app-download/app-download.component').then(m => m.AppDownloadComponent),
  },
  { path: 'verify-card/:code', component: VerifyCard },
  { path: 'verify-card', component: VerifyCard },
  {
    path: 'verify/:token',
    loadComponent: () => import('./modules/common/components/document-verify/document-verify').then(m => m.DocumentVerify),
  },
  { path: 'change-password', component: ChangePassword, canActivate: [AuthGuard] },
  // ─── پورتال لانچر برنامه‌ها (App Launcher) و کارهای من ──────────────
  { path: 'app/launcher', component: AppLauncherComponent, canActivate: [AuthGuard] },
  // نشانی قدیمی «کارهای من»: هدایت کامل به مسیر یکپارچهٔ `/app/tasks` با حفظ همهٔ پارامترهای جستجو
  {
    path: 'app/my-tasks',
    redirectTo: (route) => inject(Router).createUrlTree(['/app/tasks'], { queryParams: route.queryParams }),
    pathMatch: 'full',
  },
  // صفحهٔ یکپارچهٔ «کارهای من / کارها» و یادآوری‌ها
  {
    path: 'app/tasks',
    component: Layout,
    canActivate: [AuthGuard],
    data: { shell: 'my-tasks' },
    children: [
      { path: '', component: MyTasksComponent, data: { reuse: false } },
      { path: 'new', component: TaskCreatePageComponent, data: { reuse: false } },
      {
        path: 'reminders',
        redirectTo: (route) => inject(Router).createUrlTree(['/app/tasks'], { queryParams: { ...route.queryParams, tab: 'reminders' } }),
        pathMatch: 'full',
      },
      { path: 'reminders/new', component: ReminderEditPageComponent, data: { reuse: false } },
      { path: 'reminders/:id', component: ReminderEditPageComponent, data: { reuse: false } },
      { path: ':id', component: TaskDetailPageComponent, data: { reuse: false } },
      { path: ':id/thread/:assignmentId', component: TaskThreadPageComponent, data: { reuse: false } },
    ]
  },
  // «صندوق خروجی» (صف ارسال آفلاین، خطاها و فرستاده‌شده‌ها): صفحهٔ کامل برای هر کاربر واردشده
  {
    path: 'app/outbox',
    component: Layout,
    canActivate: [AuthGuard],
    data: { shell: 'my-tasks' },
    children: [
      { path: '', component: OutboxPageComponent, data: { reuse: false } },
      { path: 'error/:scope/:id', component: OutboxErrorPageComponent, data: { reuse: false } }
    ]
  },
  // «دستگاه‌های من»: دستگاه‌های فعال حساب کاربر و بستن نشست دستگاه‌های دیگر
  {
    path: 'app/my-devices',
    component: Layout,
    canActivate: [AuthGuard],
    data: { shell: 'my-tasks' },
    children: [
      {
        path: '',
        loadComponent: () => import('./modules/common/components/my-devices/my-devices-page').then(m => m.MyDevicesPageComponent),
        data: { reuse: false },
      },
    ]
  },
  // «ساخت شبا»: تبدیل حساب ↔ شبا برای هر کاربر واردشده؛ پیوندش را ماژول در منوی کاربر می‌گذارد (userMenu.links)
  {
    path: 'app/sheba-tool',
    component: Layout,
    canActivate: [AuthGuard],
    data: { shell: 'my-tasks' },
    children: [
      {
        path: '',
        loadComponent: () => import('./modules/common/components/sheba-tool/sheba-tool-page').then(m => m.ShebaToolPageComponent),
        data: { reuse: false },
      },
    ]
  },
  { path: 'app/chat', component: ChatPageComponent, canActivate: [AuthGuard] },
  { path: 'app/chat/:id', component: ChatPageComponent, canActivate: [AuthGuard] },

  // ─── روت‌های ماژول‌های نصب‌شده (بارگذاری تنبل و پویا) ───────
  ...dynamicModuleRoutes,

  // ─── ماژول ۳: مرکز عملیات و زیرساخت سازمان (/app/operations/...) ───
  {
    path: 'app/operations',
    component: OperationsLayoutComponent,
    canActivate: [AuthGuard, OperationsGuard],
    canActivateChild: [AuthGuardChild, OperationsGuardChild],
    children: [
      { path: 'cockpit', component: OperationsCockpitComponent, data: { reuse: true } },
      { path: 'snapshots', component: SettingsBackupTabComponent, data: { reuse: true } },
      { path: 'backup', redirectTo: 'snapshots', pathMatch: 'full' },
      { path: 'users', component: Users, data: { reuse: true } },
      { path: 'companies', component: CompaniesManagementComponent, data: { reuse: true } },
      { path: 'companies/new', component: CompaniesManagementComponent, canDeactivate: [companiesLeaveGuard], data: { reuse: false } },
      { path: 'companies/:id', component: CompaniesManagementComponent, canDeactivate: [companiesLeaveGuard], data: { reuse: false } },
      { path: 'health', component: HealthDashboardComponent, data: { appScope: 'operations', reuse: false } },
      { path: 'audit', component: Audit, data: { appScope: 'security', reuse: true } },
      { path: 'sync-monitor', component: OperationsSyncMonitorComponent, data: { reuse: true } },
      { path: 'integrations', component: IntegrationsListComponent, data: { reuse: true } },
      { path: 'integrations/:code', component: IntegrationDetailComponent, data: { reuse: false } },
      { path: '', redirectTo: 'cockpit', pathMatch: 'full' }
    ]
  },

  // ─── حالت محدود استودیوی شرکت‌ها برای دارندگان مجوز بخش‌های شرکت (ق۳، ت۱۰) ───
  // زیر همان پوستهٔ برنامه‌ها (هدر یکسان)؛ Layout در پوستهٔ «شرکت‌ها» فقط منوی شرکت‌ها را نشان می‌دهد
  {
    path: 'app/companies',
    component: Layout,
    canActivate: [AuthGuard, CompaniesManageGuard],
    data: { shell: 'companies' },
    children: [
      { path: '', component: CompaniesManagementComponent, data: { reuse: true, studioMode: 'restricted' } },
      {
        path: ':id',
        component: CompaniesManagementComponent,
        canDeactivate: [companiesLeaveGuard],
        data: { reuse: false, studioMode: 'restricted' }
      }
    ]
  },

  // ─── بایگانی مدارک شرکت، پروژه و بخش (پوستهٔ «شرکت‌ها») ───
  {
    path: 'app/archive',
    component: Layout,
    canActivate: [AuthGuard, ArchiveAccessGuard],
    data: { shell: 'companies', shellPage: 'archive' },
    children: [
      {
        path: '',
        loadComponent: () => import('./modules/common/components/archive/archive-list-page/archive-list-page').then(m => m.ArchiveListPageComponent),
        data: { reuse: false }
      },
      {
        path: 'new',
        loadComponent: () => import('./modules/common/components/archive/archive-create-page/archive-create-page').then(m => m.ArchiveCreatePageComponent),
        data: { reuse: false }
      },
      {
        path: 'types',
        loadComponent: () => import('./modules/common/components/archive/archive-types-page/archive-types-page').then(m => m.ArchiveTypesPageComponent),
        data: { reuse: false }
      },
      {
        path: ':id',
        loadComponent: () => import('./modules/common/components/archive/archive-detail-page/archive-detail-page').then(m => m.ArchiveDetailPageComponent),
        data: { reuse: false }
      }
    ]
  },

  // ─── هدایت هوشمند ریشه ماژولار (/app) — فاز ۶ (تسک ۵۳) ───────────────────
  {
    path: 'app',
    redirectTo: () => {
      inject(AuthStore).setWarehouseContext(false);
      const auth = inject(AuthService);
      const registry = inject(ModuleRegistryService);
      const perms = auth.userPermissions() || [];
      const isSuper = perms.includes('admin_all') || auth.user()?.is_superuser;

      if (isSuper) {
        return 'app/launcher';
      }

      const installed = registry.getInstalledModules();
      const accessibleModules = installed.filter(mod => {
        const markers = registry.permissionMarkers(mod.code);
        return registry.isModuleInstalled(mod.code) && markers.some(p => perms.includes(p));
      });

      if (accessibleModules.length > 1) {
        return 'app/launcher';
      }
      if (accessibleModules.length === 1) {
        return accessibleModules[0].defaultRoute.replace(/^\//, '');
      }

      // بی ماژول: حالت محدود استودیو (بایگانی مدارک هم همان‌جاست)؛ CompaniesManageGuard بی هیچ بخش به لانچر می‌فرستد
      return 'app/companies';
    },
    pathMatch: 'full'
  },

  // ─── سازگاری کامل با مسیرهای قبلی (Legacy Route Redirects) ─
  // ریدایرکت‌های ویژهٔ هر ماژول در legacyRedirects مانیفست همان ماژول است
  ...INSTALLED_MODULES.flatMap(m => m.legacyRedirects ?? []),
  // نشانی‌های قدیمی بایگانی اسناد شرکت: صفحهٔ «بایگانی» (/app/archive)، و بی آن تب مدارک استودیو
  { path: 'company-documents', redirectTo: redirectToCompanyDocuments, pathMatch: 'full' },
  { path: 'documents', redirectTo: redirectToCompanyDocuments, pathMatch: 'full' },
  { path: 'operations', redirectTo: 'app/operations/cockpit', pathMatch: 'full' },
  { path: 'cockpit', redirectTo: 'app/operations/cockpit', pathMatch: 'full' },

  // ─── هدایت ریشه اصلی به پورتال هوشمند — فاز ۶ (تسک ۵۳) ─────────────────
  {
    path: '',
    redirectTo: () => {
      inject(AuthStore).setWarehouseContext(false);
      const auth = inject(AuthService);
      const registry = inject(ModuleRegistryService);
      const perms = auth.userPermissions() || [];
      const isSuper = perms.includes('admin_all') || auth.user()?.is_superuser;

      if (isSuper) {
        return 'app/launcher';
      }

      const installed = registry.getInstalledModules();
      const accessibleModules = installed.filter(mod => {
        const markers = registry.permissionMarkers(mod.code);
        return registry.isModuleInstalled(mod.code) && markers.some(p => perms.includes(p));
      });

      if (accessibleModules.length > 1) {
        return 'app/launcher';
      }
      if (accessibleModules.length === 1) {
        return accessibleModules[0].defaultRoute.replace(/^\//, '');
      }

      // بی ماژول: حالت محدود استودیو (بایگانی مدارک هم همان‌جاست)؛ CompaniesManageGuard بی هیچ بخش به لانچر می‌فرستد
      return 'app/companies';
    },
    pathMatch: 'full'
  },
  { path: '**', redirectTo: 'login' }
];
