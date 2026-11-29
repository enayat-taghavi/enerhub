import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { CommandCenterComponent } from '../../../../shared/components/command-center/command-center.component';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { LoadingSkeletonComponent } from '../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';
import { ClientTelemetryService, MyDeviceItem } from '../../../../core/services/client-telemetry.service';
import { faNumber } from '../../../../core/utils/fa-number';
import { FaNumberPipe } from '../../../../shared/pipes/fa-number.pipe';

const MOBILE_OS = /android|ios|iphone|ipad/i;

/** «همین حالا»، «۵ دقیقه پیش»، «۳ ساعت پیش»، «۲ روز پیش» */
export function lastSeenFa(secondsAgo: number): string {
  const s = Math.max(0, Math.floor(secondsAgo || 0));
  if (s < 90) return 'همین حالا';
  if (s < 3600) return `${faNumber(Math.floor(s / 60))} دقیقه پیش`;
  if (s < 86400) return `${faNumber(Math.floor(s / 3600))} ساعت پیش`;
  return `${faNumber(Math.floor(s / 86400))} روز پیش`;
}

/**
 * «دستگاه‌های من»: دستگاه‌هایی که با حساب همین کاربر باز هستند و بستن نشست دستگاه‌های دیگر.
 * صفحهٔ کامل با نشانی خودش (بدون پنجرهٔ روی پنجره)؛ فقط تأیید کوچک پیش از بستن نشست.
 */
@Component({
  selector: 'app-my-devices-page',
  standalone: true,
  imports: [FaNumberPipe, CommonModule, CommandCenterComponent, ActionButtonComponent, LoadingSkeletonComponent, SvgIconDirective],
  templateUrl: './my-devices-page.html',
})
export class MyDevicesPageComponent implements OnInit {
  private telemetry = inject(ClientTelemetryService);
  private router = inject(Router);
  private cdr = inject(ChangeDetectorRef);
  private confirm = inject(ConfirmDialogService, { optional: true });
  private toast = inject(ToastService, { optional: true });
  private navHistory = inject(NavigationHistoryService, { optional: true });

  loading = true;
  loadFailed = false;
  devices: MyDeviceItem[] = [];
  endingId: number | null = null;

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  async load(): Promise<void> {
    this.loading = true;
    this.loadFailed = false;
    this.cdr.markForCheck();
    try {
      this.devices = await this.telemetry.getMyDevices();
    } catch {
      this.loadFailed = true;
    } finally {
      this.loading = false;
      this.cdr.markForCheck();
    }
  }

  iconOf(d: MyDeviceItem): string {
    return MOBILE_OS.test(`${d.os_name} ${d.device_model}`) ? 'smartphone' : 'monitor';
  }

  titleOf(d: MyDeviceItem): string {
    const model = (d.device_model || '').trim();
    return model && model !== 'ناشناخته' ? model : 'دستگاه ناشناخته';
  }

  detailOf(d: MyDeviceItem): string {
    return [d.browser_name, d.os_name].filter((x) => x && x !== 'Unknown').join(' · ');
  }

  lastSeen(d: MyDeviceItem): string {
    return d.is_online ? 'همین حالا فعال' : lastSeenFa(d.last_heartbeat_seconds_ago);
  }

  async onEnd(d: MyDeviceItem): Promise<void> {
    if (d.is_current || this.endingId !== null) return;
    if (this.confirm) {
      const ok = await this.confirm.open({
        title: 'پایان نشست',
        message: `نشست «${this.titleOf(d)}» بسته می‌شود و آن دستگاه باید دوباره وارد شود. کارهای ارسال‌نشدهٔ آن پاک نمی‌شود.`,
        confirmText: 'پایان نشست',
        cancelText: 'انصراف',
        type: 'danger',
      });
      if (ok !== true) return;
    }
    this.endingId = d.id;
    this.cdr.markForCheck();
    const res = await this.telemetry.endMyDevice(d.id);
    this.endingId = null;
    if (res.success) {
      this.toast?.success(res.message);
      await this.load();
    } else {
      this.toast?.error(res.message);
      this.cdr.markForCheck();
    }
  }

  goChangePassword(): void {
    void this.router.navigate(['/change-password']);
  }

  goBack(): void {
    if (this.navHistory?.canGoBack?.()) {
      this.navHistory.back();
      return;
    }
    void this.router.navigate(['/app/launcher']);
  }
}
