// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, beforeAll, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { Router } from '@angular/router';
import { of } from 'rxjs';

import { UserMenuComponent } from './user-menu.component';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import { AuthService } from '../../../core/auth/auth.service';
import { AuthStore } from '../../../core/stores/auth.store';
import { StateService } from '../../../core/services/state.service';
import { AccountsHttpService } from '../../../core/http/accounts-http.service';
import { ScopeDirectoryService } from '../../../core/http/scope-directory.service';
import { ModuleRegistryService } from '../../../core/modules/module-registry.service';
import { ToastService } from '../toast/toast.component';
import { ConfirmDialogService } from '../confirm-dialog/confirm-dialog.component';
import { PwaUpdateService } from '../../../core/services/pwa-update.service';
import { PwaInstallService } from '../../../core/services/pwa-install.service';
import { NetworkStatusService } from '../../../core/services/network-status.service';
import { OfflineSyncService } from '../../../core/services/offline-sync.service';
import { AppPersonaService } from '../../../core/services/app-persona.service';
import { ApiService } from '../../../core/api/api.service';
import { WebPushService } from '../../../core/platform/web-push.service';
import { TasksAccessService } from '../../../core/services/tasks-access.service';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('UserMenu: پیوند «کارها» (DOM)', () => {
  let fixture: ComponentFixture<UserMenuComponent>;
  let allowedSig: ReturnType<typeof signal<boolean>>;
  let routerMock: { navigate: ReturnType<typeof vi.fn>; url: string };

  async function build(allowed: boolean): Promise<void> {
    allowedSig = signal(allowed);
    routerMock = { navigate: vi.fn(), url: '/app/warehouse/items' };

    TestBed.configureTestingModule({
      providers: [
        { provide: TasksAccessService, useValue: { allowed: allowedSig.asReadonly() } },
        { provide: AuthService, useValue: { user: () => ({ id: 1 }), userAvatarUrl: () => null, userAvatar: () => 'م', userName: () => 'مدیر', userRoleTitles: () => ['کاربر'], logout: vi.fn() } },
        { provide: AuthStore, useValue: {} },
        { provide: StateService, useValue: {} },
        { provide: AccountsHttpService, useValue: {} },
        { provide: ScopeDirectoryService, useValue: {} },
        { provide: ModuleRegistryService, useValue: { getExtensions: () => [], getInstalledModules: () => [], isModuleInstalled: () => false } },
        { provide: ToastService, useValue: { show: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { open: vi.fn() } },
        { provide: PwaUpdateService, useValue: { isChecking: () => false, updateReady: () => false, updateDismissed: () => false } },
        { provide: PwaInstallService, useValue: { isInstalled: signal(false), isIos: signal(false), canInstall: signal(false), installApp: vi.fn() } },
        { provide: WebPushService, useValue: { state: signal('off'), busy: signal(false), refreshState: vi.fn().mockResolvedValue(undefined) } },
        { provide: AppPersonaService, useValue: { activeApp: () => 'warehouse' } },
        { provide: ApiService, useValue: { get: () => of([]) } },
        { provide: Router, useValue: routerMock },
      ],
    });
    TestBed.overrideComponent(UserMenuComponent, {
      set: { imports: [CommonModule, FormsModule, SvgIconDirective], schemas: [NO_ERRORS_SCHEMA] },
    });
    fixture = TestBed.createComponent(UserMenuComponent);
    fixture.detectChanges();
    fixture.componentInstance.toggleUserMenu();
    fixture.detectChanges();
  }

  beforeAll(() => {
    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue({ state$: of('online') } as any);
    vi.spyOn(OfflineSyncService, 'getInstance').mockReturnValue({ isSyncing$: of(false), pendingCount$: of(0) } as any);
  });

  beforeEach(() => {
    TestBed.resetTestingModule();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('گزینه تکراری «کارها» در منوی کاربر وجود ندارد حتی وقتی دسترسی کارها مجاز است', async () => {
    await build(true);

    const link = fixture.nativeElement.querySelector('[data-testid="user-menu-tasks"]');
    expect(link).toBeNull();
  });

  it('وقتی دسترسی کارها بسته است هم پیوند تکراری «کارها» در منوی کاربر وجود ندارد', async () => {
    await build(false);

    const link = fixture.nativeElement.querySelector('[data-testid="user-menu-tasks"]');
    expect(link).toBeNull();
  });
});
