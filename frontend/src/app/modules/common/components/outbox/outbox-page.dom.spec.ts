// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ɵresolveComponentResources } from '@angular/core';
import { provideRouter, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import * as fs from 'fs';
import * as path from 'path';

import { OutboxPageComponent } from './outbox-page';
import { OfflineSyncService } from '../../../../core/services/offline-sync.service';
import { NetworkStatusService, ConnectionState } from '../../../../core/services/network-status.service';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ActiveCompanyService } from '../../../../core/services/active-company.service';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';
import { StateService } from '../../../../core/services/state.service';
import { SyncErrorEntry, SyncQueueEntry } from '../../../../core/services/offline-db';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const queueRow = (o: Partial<SyncQueueEntry>): SyncQueueEntry =>
  ({ method: 'POST', url: '/api/x/', body: {}, retryCount: 0, status: 'pending', createdAt: 1700000000000, ...o }) as SyncQueueEntry;
const errorRow = (o: Partial<SyncErrorEntry>): SyncErrorEntry =>
  ({ method: 'POST', url: '/api/x/', body: {}, statusCode: 400, serverMessage: 'پیام سرور', failedAt: 1700000000000, dismissed: 0, ...o }) as SyncErrorEntry;

describe('OutboxPageComponent: DOM (Vitest + JSDOM)', () => {
  let fixture: ComponentFixture<OutboxPageComponent>;
  let component: OutboxPageComponent;
  let online$: BehaviorSubject<ConnectionState>;
  let pending$: BehaviorSubject<number>;
  let sync: any;
  let confirm: { open: ReturnType<typeof vi.fn> };
  let queue: SyncQueueEntry[];
  let errors: SyncErrorEntry[];
  let sentSpy: any;

  beforeAll(async () => {
    for (const name of ['localStorage', 'sessionStorage']) {
      let store: Record<string, string> = {};
      Object.defineProperty(globalThis, name, {
        configurable: true,
        writable: true,
        value: {
          getItem: (k: string) => (k in store ? store[k] : null),
          setItem: (k: string, v: string) => { store[k] = String(v); },
          removeItem: (k: string) => { delete store[k]; },
          clear: () => { store = {}; },
        },
      });
    }
    await ɵresolveComponentResources(async (url) => {
      const localPath = path.resolve(__dirname, path.basename(url));
      return fs.existsSync(localPath) ? fs.readFileSync(localPath, 'utf-8') : '';
    });
  });

  async function create(): Promise<void> {
    fixture = TestBed.createComponent(OutboxPageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    await component.load();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    localStorage.setItem('wh_user_profile', JSON.stringify({ id: 10 }));
    online$ = new BehaviorSubject<ConnectionState>('online');
    pending$ = new BehaviorSubject<number>(0);
    queue = [];
    errors = [];
    confirm = { open: vi.fn().mockResolvedValue(true) };
    sync = {
      isSyncing$: new BehaviorSubject(false),
      pendingCount$: pending$,
      errorCount$: new BehaviorSubject(0),
      getQueueEntries: vi.fn(async () => queue),
      getAllErrors: vi.fn(async () => errors),
      cancelQueueEntry: vi.fn().mockResolvedValue(true),
      deleteError: vi.fn().mockResolvedValue(undefined),
      retryError: vi.fn().mockResolvedValue(undefined),
      forceSync: vi.fn().mockResolvedValue({}),
    };
    sentSpy = vi.spyOn(OutboxPageComponent.prototype as any, 'loadSent').mockResolvedValue([]);
    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue({
      get isOnline() { return online$.value === 'online'; },
      state$: online$,
    } as any);
    vi.spyOn(OutboxPageComponent.prototype as any, 'loadFileProgress').mockResolvedValue(new Map([['fk1', 40]]));

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [OutboxPageComponent],
      providers: [
        provideRouter([]),
        { provide: OfflineSyncService, useValue: sync },
        { provide: ConfirmDialogService, useValue: confirm },
        { provide: ActiveCompanyService, useValue: { availableCompanies: [{ id: 7, name: 'شرکت الف' }] } },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: vi.fn() } },
        { provide: StateService, useValue: { appState: {} } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem('wh_user_profile');
  });

  it('shows the empty state when nothing is queued, failed or sent', async () => {
    await create();
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-empty"]').textContent).toContain('صندوق خالی است');
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-row"]')).toBeNull();
  });

  it('lists only own rows in the four sections with title, company, time and file progress', async () => {
    queue = [
      queueRow({ id: 1, userId: 10, labelFa: 'هزینهٔ تنخواه', companyId: '7', status: 'pending', filesKey: 'fk1', fileCount: 1, appScope: 'finance' }),
      queueRow({ id: 2, userId: undefined, status: 'failed', labelFa: 'بدون صاحب' }),
      queueRow({ id: 3, userId: 99, labelFa: 'کاربر دیگر' }),
      queueRow({ id: 4, userId: 10, status: 'sending', labelFa: 'در حال رفتن' }),
    ];
    errors = [errorRow({ id: 9, userId: 10, labelFa: 'ردشده' }), errorRow({ id: 8, userId: 10, dismissed: 1, labelFa: 'کنار رفته' })];
    sentSpy.mockResolvedValue([{ id: 5, labelFa: 'رفته', method: 'POST', url: '/x/', doneAt: 1700000000000 }]);
    await create();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain('هزینهٔ تنخواه');
    expect(text).toContain('بدون صاحب');
    expect(text).not.toContain('کاربر دیگر');
    expect(text).not.toContain('کنار رفته');
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-pending"]').textContent).toContain('شرکت الف');
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-sending"]').textContent).toContain('در حال رفتن');
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-errors"]').textContent).toContain('ردشده');
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-sent"]').textContent).toContain('رفته');
    const bar = fixture.nativeElement.querySelector('[data-testid="outbox-progress"] progress') as HTMLProgressElement;
    expect(bar.value).toBe(40);
    // ردیف در حال ارسال دکمهٔ کنار گذاشتن ندارد
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-sending"] [data-testid="outbox-cancel"]')).toBeNull();
  });

  it('cancel: does nothing when the confirm resolves false; passes the row appScope when true', async () => {
    queue = [queueRow({ id: 5, userId: 10, appScope: 'finance', labelFa: 'الف' })];
    await create();
    const btn = () => fixture.nativeElement.querySelector('[data-testid="outbox-cancel"]') as HTMLButtonElement;

    confirm.open.mockResolvedValueOnce(false);
    btn().click();
    await fixture.whenStable();
    expect(confirm.open).toHaveBeenCalled();
    expect(sync.cancelQueueEntry).not.toHaveBeenCalled();

    btn().click();
    await fixture.whenStable();
    expect(sync.cancelQueueEntry).toHaveBeenCalledWith(5, 'finance');
  });

  it('cancel is fail-closed without a confirm dialog service', async () => {
    queue = [queueRow({ id: 5, userId: 10, labelFa: 'الف' })];
    await create();
    (component as any).confirm = null;
    await component.onCancelQueue(component.pending[0]);
    expect(sync.cancelQueueEntry).not.toHaveBeenCalled();
  });

  it('error row: retry calls retryError with its scope; edit navigates to the error page; discard asks confirm then deleteError', async () => {
    errors = [errorRow({ id: 9, userId: 10, appScope: 'finance', labelFa: 'ردشده' })];
    await create();
    const router = TestBed.inject(Router);
    const nav = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement;

    q('outbox-retry').click();
    await fixture.whenStable();
    expect(sync.retryError).toHaveBeenCalledWith(9, 'finance');

    q('outbox-edit').click();
    expect(nav).toHaveBeenCalledWith(['/app/outbox/error', 'finance', 9]);

    q('outbox-discard').click();
    await fixture.whenStable();
    expect(confirm.open).toHaveBeenCalled();
    expect(sync.deleteError).toHaveBeenCalledWith(9, 'finance');
  });

  it('send-all calls forceSync online and is disabled with an offline notice when offline', async () => {
    queue = [queueRow({ id: 1, userId: 10, labelFa: 'الف' })];
    await create();
    const btn = () => fixture.nativeElement.querySelector('[data-testid="outbox-send-all"]') as HTMLButtonElement;
    expect(btn().disabled).toBe(false);
    btn().click();
    await fixture.whenStable();
    expect(sync.forceSync).toHaveBeenCalledTimes(1);

    online$.next('offline');
    fixture.detectChanges();
    // online-only directive (step 12-b/13): aria-disabled, reason in the title, the click never reaches forceSync
    expect(btn().getAttribute('aria-disabled')).toBe('true');
    expect(btn().title).toContain('فقط وقتی به سرور وصل هستید');
    btn().click();
    await fixture.whenStable();
    expect(sync.forceSync).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-offline"]')).toBeTruthy();
  });

  it('reloads when the pending count changes', async () => {
    await create();
    queue = [queueRow({ id: 1, userId: 10, labelFa: 'تازه' })];
    pending$.next(1);
    await fixture.whenStable();
    await component.load();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('تازه');
  });
});
