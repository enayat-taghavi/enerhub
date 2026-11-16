// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ɵresolveComponentResources } from '@angular/core';
import { provideRouter, Router } from '@angular/router';
import * as fs from 'fs';
import * as path from 'path';

import { MyDevicesPageComponent, lastSeenFa } from './my-devices-page';
import { ClientTelemetryService, MyDeviceItem } from '../../../../core/services/client-telemetry.service';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const device = (o: Partial<MyDeviceItem>): MyDeviceItem => ({
  id: 1, device_model: 'Windows PC', os_name: 'Windows', browser_name: 'Chrome', ip_address: '10.0.0.1',
  tab_count: 1, is_online: false, is_current: false, last_heartbeat_iso: '', last_heartbeat_seconds_ago: 7200,
  created_at_iso: '', ...o,
});

describe('MyDevicesPageComponent: DOM (Vitest + JSDOM)', () => {
  let fixture: ComponentFixture<MyDevicesPageComponent>;
  let telemetry: { getMyDevices: ReturnType<typeof vi.fn>; endMyDevice: ReturnType<typeof vi.fn> };
  let confirm: { open: ReturnType<typeof vi.fn> };
  let toast: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const qa = (id: string) => Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${id}"]`)) as HTMLElement[];
  const render = async () => {
    fixture = TestBed.createComponent(MyDevicesPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeAll(async () => {
    await ɵresolveComponentResources(async (url) => {
      const localPath = path.resolve(__dirname, path.basename(url));
      return fs.existsSync(localPath) ? fs.readFileSync(localPath, 'utf-8') : '';
    });
  });

  beforeEach(() => {
    TestBed.resetTestingModule();
    telemetry = {
      getMyDevices: vi.fn().mockResolvedValue([
        device({ id: 1, is_current: true, is_online: true, tab_count: 2 }),
        device({ id: 2, device_model: 'Galaxy A54', os_name: 'Android' }),
      ]),
      endMyDevice: vi.fn().mockResolvedValue({ success: true, message: 'نشست آن دستگاه بسته شد.' }),
    };
    confirm = { open: vi.fn().mockResolvedValue(true) };
    toast = { success: vi.fn(), error: vi.fn() };
    TestBed.configureTestingModule({
      imports: [MyDevicesPageComponent],
      providers: [
        provideRouter([]),
        { provide: ClientTelemetryService, useValue: telemetry },
        { provide: ConfirmDialogService, useValue: confirm },
        { provide: ToastService, useValue: toast },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: vi.fn() } },
      ],
    });
  });

  it('lists devices, marks the current one and offers "end session" only for the others', async () => {
    await render();
    expect(qa('my-device-row').length).toBe(2);
    expect(qa('my-device-title').map((e) => e.textContent?.trim())).toEqual(['Windows PC', 'Galaxy A54']);
    expect(qa('my-device-current').length).toBe(1);
    expect(qa('my-device-end').length).toBe(1);
    expect(qa('my-device-last-seen')[0].textContent).toContain('همین حالا فعال');
    expect(qa('my-device-last-seen')[1].textContent).toContain('ساعت پیش');
  });

  it('ends another device only after confirmation, then reloads the list', async () => {
    await render();
    qa('my-device-end')[0].click();
    await fixture.whenStable();
    expect(confirm.open).toHaveBeenCalledTimes(1);
    expect(telemetry.endMyDevice).toHaveBeenCalledWith(2);
    expect(toast.success).toHaveBeenCalled();
    expect(telemetry.getMyDevices).toHaveBeenCalledTimes(2);
  });

  it('does nothing when the confirmation is cancelled', async () => {
    confirm.open.mockResolvedValue(false);
    await render();
    qa('my-device-end')[0].click();
    await fixture.whenStable();
    expect(telemetry.endMyDevice).not.toHaveBeenCalled();
  });

  it('shows the server message when ending fails and keeps the row', async () => {
    telemetry.endMyDevice.mockResolvedValue({ success: false, message: 'بستن نشست انجام نشد.' });
    await render();
    qa('my-device-end')[0].click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(toast.error).toHaveBeenCalledWith('بستن نشست انجام نشد.');
    expect(qa('my-device-row').length).toBe(2);
  });

  it('shows an error state with retry when the list cannot be read', async () => {
    telemetry.getMyDevices.mockRejectedValue({ status: 0 });
    await render();
    expect(q('my-devices-load-failed')).not.toBeNull();
    expect(q('my-devices-list')).toBeNull();
  });

  it('shows the empty state and the change-password hint', async () => {
    telemetry.getMyDevices.mockResolvedValue([]);
    await render();
    expect(q('my-devices-empty')).not.toBeNull();
    const router = TestBed.inject(Router);
    const nav = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    q('my-devices-change-password')!.click();
    expect(nav).toHaveBeenCalledWith(['/change-password']);
  });

  it('lastSeenFa formats minutes, hours and days', () => {
    expect(lastSeenFa(10)).toBe('همین حالا');
    expect(lastSeenFa(600)).toContain('دقیقه پیش');
    expect(lastSeenFa(7200)).toContain('ساعت پیش');
    expect(lastSeenFa(200000)).toContain('روز پیش');
  });
});
