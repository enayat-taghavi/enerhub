// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ɵresolveComponentResources } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { of } from 'rxjs';
import * as fs from 'fs';
import * as path from 'path';

import { OperationsSyncMonitorComponent } from './operations-sync-monitor';
import { SessionTabService } from '../../../../../core/services/session-tab.service';
import { ClientTelemetryService } from '../../../../../core/services/client-telemetry.service';
import { OfflineSyncService } from '../../../../../core/services/offline-sync.service';
import { WebSocketService } from '../../../../../core/http/websocket.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ModuleRegistryService } from '../../../../../core/modules/module-registry.service';
import { fakeModule, useFakeModules } from '../../../../../core/modules/testing/fake-modules';
import { PermissionService } from '../../../../../core/services/permission.service';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('OperationsSyncMonitorComponent DOM & Browser Unit Test (Type 1 Vitest + JSDOM)', () => {
  let fixture: ComponentFixture<OperationsSyncMonitorComponent>;
  let component: OperationsSyncMonitorComponent;
  const permsGranted = new Set<string>();
  const fleetSpy = vi.fn().mockResolvedValue([]);
  let restoreModules: () => void = () => {};

  // two fake modules with their own monitored queue (operations.syncMonitorScope); only stock provides a conflict sample
  const stock = fakeModule('stock', {
    extensions: { operations: { syncMonitorScope: 'stock', queueLabelFa: 'STOCK', queueOrder: 10, conflictSimulation: () => ({}) } },
  });
  const ledger = fakeModule('ledger', {
    extensions: { operations: { syncMonitorScope: 'ledger', queueLabelFa: 'LEDGER', queueOrder: 20 } },
  });

  beforeAll(async () => {
    let localStore: Record<string, string> = {};
    const mockLocalStorage = {
      getItem: (key: string) => localStore[key] || null,
      setItem: (key: string, val: string) => { localStore[key] = String(val); },
      removeItem: (key: string) => { delete localStore[key]; },
      clear: () => { localStore = {}; }
    };
    Object.defineProperty(window, 'localStorage', {
      value: mockLocalStorage,
      writable: true,
      configurable: true
    });

    await ɵresolveComponentResources(async (url) => {
      const filename = path.basename(url);
      const localPath = path.resolve(__dirname, filename);
      if (fs.existsSync(localPath)) {
        return fs.readFileSync(localPath, 'utf-8');
      }
      return '';
    });
  });

  beforeEach(async () => {
    restoreModules = useFakeModules(stock, ledger);
    permsGranted.clear();
    fleetSpy.mockClear();
    await TestBed.configureTestingModule({
      imports: [CommonModule, FormsModule, OperationsSyncMonitorComponent],
      providers: [
        { provide: SessionTabService, useValue: { tabId: 'tab-123' } },
        { provide: ClientTelemetryService, useValue: { loadFleetSessions: vi.fn().mockResolvedValue([]), getFleetSessions: fleetSpy, getDeviceInfo: vi.fn().mockResolvedValue({}) } },
        { provide: OfflineSyncService, useValue: { flushQueueNow: vi.fn() } },
        { provide: WebSocketService, useValue: { connect: vi.fn(), notifications$: of(), connected$: of(true) } },
        { provide: ToastService, useValue: { show: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
        { provide: PermissionService, useValue: { can: (c: string) => permsGranted.has(c) } }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(OperationsSyncMonitorComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.removeItem('wh_installed_modules');
    restoreModules();
    TestBed.resetTestingModule();
  });

  it('1. with both modules installed, both queues are in the summary in queueOrder', () => {
    component.queueCounts.set({ stock: 0, ledger: 0 });
    fixture.detectChanges();

    expect(component.queueSummaryText).toBe('STOCK: 0 | LEDGER: 0');
  });

  it('2. with only one module installed and nothing pending, the queue of the other module is not shown', () => {
    const registry = TestBed.inject(ModuleRegistryService);
    registry.setInstalledModules(['ledger']);

    component.queueCounts.set({ stock: 0, ledger: 0 });
    fixture.detectChanges();

    expect(component.isQueueShown('stock')).toBe(false);
    expect(component.isQueueShown('ledger')).toBe(true);
    expect(component.queueSummaryText).toBe('LEDGER: 0');

    registry.setInstalledModules(['stock']);
    fixture.detectChanges();

    expect(component.isQueueShown('stock')).toBe(true);
    expect(component.isQueueShown('ledger')).toBe(false);
    expect(component.queueSummaryText).toBe('STOCK: 0');
  });

  it('3. (R7) the queue of a module that is not installed is never hidden while it has pending records (no data loss)', () => {
    const registry = TestBed.inject(ModuleRegistryService);
    registry.setInstalledModules(['ledger']);

    component.queueCounts.set({ stock: 3, ledger: 1 });
    fixture.detectChanges();

    expect(component.isQueueShown('stock')).toBe(true);
    expect(component.isQueueShown('ledger')).toBe(true);
    expect(component.queueSummaryText).toBe('STOCK: 3 | LEDGER: 1');
  });

  it('4. pending records of a scope no module of this build declares are summed under the catch-all queue', () => {
    component.queueCounts.set({ stock: 0, ledger: 0, orphan_a: 2, orphan_b: 3 });
    fixture.detectChanges();

    expect(component.monitoredQueues.map(q => q.count)).toEqual([0, 0, 5]);
    expect(component.monitoredQueues[2].scope).toBe('');
  });

  it('5. (L16) the conflict simulation button shows only while the module that provides the sample is installed; otherwise nothing is written', async () => {
    const registry = TestBed.inject(ModuleRegistryService);
    const hasSimulateButton = () =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'))
        .some(b => (b.textContent || '').includes('شبیه‌سازی تداخل'));

    fixture.detectChanges();
    expect(hasSimulateButton()).toBe(true);
    expect(component.conflictSimulator?.scope).toBe('stock');

    registry.setInstalledModules(['ledger']);
    fixture.detectChanges();
    expect(hasSimulateButton()).toBe(false);

    const toast = TestBed.inject(ToastService) as any;
    toast.show.mockClear();
    await component.simulateConflictScenario();
    expect(toast.show).not.toHaveBeenCalled();
  });

  it('۶. بدون مجوز لاگ‌های امنیتی: پنل ناوگان پنهان است و درخواست ناوگان به سرور فرستاده نمی‌شود', async () => {
    expect(component.canViewFleet()).toBe(false);
    await component.refreshTelemetry(false);
    fixture.detectChanges();

    expect(fleetSpy).not.toHaveBeenCalled();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('ناوگان تبلت‌ها');
  });

  it('۷. با مجوز perm_sys_logs: پنل ناوگان دیده می‌شود', async () => {
    permsGranted.add('perm_sys_logs');
    fixture = TestBed.createComponent(OperationsSyncMonitorComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    fixture.detectChanges();

    expect(component.canViewFleet()).toBe(true);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('ناوگان تبلت‌ها');
  });
});
