import { Injectable, NgZone, inject, signal } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';
import { ToastService } from '../../shared/components/toast/toast.component';
import { ConfirmDialogService } from '../../shared/components/confirm-dialog/confirm-dialog.component';
import { NetworkStatusService } from './network-status.service';
import { USER_FILE_CACHE_NAMES } from './offline/viewed-file-cache';
import { WebUpdateService } from '../platform/web-update.service';

@Injectable({ providedIn: 'root' })
export class PwaUpdateService {
  private swUpdate = inject(SwUpdate);
  private webUpdate = inject(WebUpdateService);
  private toast = inject(ToastService);
  private confirmDialog = inject(ConfirmDialogService);
  private ngZone = inject(NgZone);

  /** نشان‌دهنده وضعیت در حال استعلام دستی نسخه */
  public isChecking = signal(false);

  /** پرچم جلوگیری از باز شدن همزمان مدال تایید در جریان بروزرسانی دستی (حل Race Condition) */
  private isManualUpdateInProgress = false;

  /** نسخهٔ تازه دانلود شده و آمادهٔ فعال‌سازی است */
  public readonly updateReady = this.webUpdate.updateReady;

  /** کاربر نوار نسخهٔ تازه را با «بعداً» بسته است (نشان کوچک در منوی کاربر می‌ماند) */
  public readonly updateDismissed = this.webUpdate.updateDismissed;

  /** نسخهٔ تازه پیدا شده و فایل‌هایش در حال دریافت است (از VERSION_DETECTED تا آماده یا ناموفق شدن) */
  public readonly updateDownloading = this.webUpdate.updateDownloading;

  /** درصد دریافت فایل‌های نسخهٔ تازه؛ null یعنی هنوز معلوم نیست */
  public readonly updateProgress = this.webUpdate.updateProgress;

  /** کاربر هنگام دریافت پس‌زمینه «بروزرسانی» زده است: پس از آماده شدن خودکار فعال شود */
  private applyWhenReady = false;

  /**
   * مقداردهی اولیه و رجیستر کردن شنوندگان سراسری PWA
   */
  public init(): void {
    if (!this.webUpdate.isEnabled) {
      console.log('[PwaUpdate] سرویس‌ورکر فعال نیست (محیط توسعه یا مرورگر پشتیبانی نمی‌کند).');
      return;
    }

    this.webUpdate.init({
      shouldBackgroundCheck: () => {
        const net = NetworkStatusService.getInstance();
        return net.isBrowserOnline && !net.isServerUnreachable;
      },
      onVersionReady: () => {
        if (this.applyWhenReady) {
          this.applyWhenReady = false;
          void this.applyUpdate();
        }
      },
      onVersionFailed: () => {
        if (this.applyWhenReady) {
          this.applyWhenReady = false;
          this.toast.show('error', 'دریافت نسخهٔ جدید کامل نشد. دوباره «بروزرسانی» را بزنید.');
        }
      },
      onUnrecoverable: async (reason) => {
        console.error('[PwaUpdate] 🚨 وضعیت غیرقابل بازیابی کش شناسایی شد:', reason);
        const confirmed = await this.confirmDialog.open({
          title: 'نیاز به نوسازی کش سامانه',
          message: 'به دلیل انتشار نسخه جدید سرور، کش محلی با اختلال مواجه شده است. لطفاً برای عملکرد صحیح، کش برنامه را بازنشانی فرمایید.',
          confirmText: 'بازنشانی و بارگذاری مجدد',
          type: 'danger'
        });

        if (confirmed) {
          await this.hardResetCache();
        }
      },
    });
  }

  /**
   * فعال‌سازی نسخهٔ آماده و بارگذاری دوبارهٔ صفحه (صف آفلاین در IndexedDB می‌ماند؛ کشی پاک نمی‌شود)
   */
  public applyUpdate(): Promise<void> {
    return this.webUpdate.applyUpdate();
  }

  /** بستن نوار نسخهٔ تازه تا وقتی کاربر از منو به‌روزرسانی کند */
  public dismissUpdate(): void {
    this.webUpdate.dismissUpdate();
  }

  private startDownloadTracking(hash: string): void {
    this.webUpdate.startDownloadTracking(hash);
  }

  private stopDownloadTracking(): void {
    this.webUpdate.stopDownloadTracking();
  }

  /**
   * استعلام و اعمال دستی آخرین نسخه برنامه (فراخوانی از منوی کاربری)
   */
  public async checkAndApplyManualUpdate(options?: { pendingCount?: number }): Promise<void> {
    if (this.isChecking()) {
      return;
    }

    // نسخهٔ تازه آماده است یا در حال دریافت است: به استعلام تازه از سرور نیازی نیست.
    // (هنگام دریافت، درخواست‌های کند دیگر ممکن است وضعیت را «سرور در دسترس نیست» کرده باشند)
    const alreadyFetching = this.swUpdate.isEnabled && (this.updateReady() || this.updateDownloading());

    const network = NetworkStatusService.getInstance();
    if (!alreadyFetching && (!network.isBrowserOnline || network.isServerUnreachable)) {
      this.toast.show(
        'warning',
        'سامانه در حالت آفلاین / عدم دسترسی به سرور است. امکان دریافت بروزرسانی در این وضعیت وجود ندارد.'
      );
      return;
    }

    // هشدار در صورت وجود رکوردهای آفلاین ذخیره‌نشده برای پیشگیری از تخریب اطلاعات
    if (options?.pendingCount && options.pendingCount > 0) {
      const proceed = await this.confirmDialog.open({
        title: 'تغییرات همگام‌سازی‌نشده آفلاین',
        message: `شما دارای ${options.pendingCount} رکورد ذخیره‌نشده در صف محلی هستید. رفرش صفحه ممکن است ثبت تغییرات را به تعویق بیندازد. آیا مایل به ادامه بروزرسانی هستید؟`,
        confirmText: 'ادامه و بروزرسانی',
        cancelText: 'انصراف',
        type: 'warning'
      });
      if (!proceed) {
        return;
      }
    }

    // نسخهٔ تازه از قبل دانلود شده است (نوار پایین صفحه): همان را فعال کن
    if (this.swUpdate.isEnabled && this.updateReady()) {
      await this.applyUpdate();
      return;
    }

    // نسخهٔ تازه همین حالا در پس‌زمینه دریافت می‌شود: پس از پایانش خودکار فعال شود
    if (this.swUpdate.isEnabled && this.updateDownloading()) {
      this.applyWhenReady = true;
      this.toast.show('info', 'نسخهٔ جدید در حال دریافت است؛ پس از پایان، برنامه خودکار به‌روز می‌شود.');
      return;
    }

    // در صورت غیرفعال بودن ورکر (محیط توسعه یا عدم پشتیبانی مرورگر)
    if (!this.swUpdate.isEnabled) {
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        try {
          const regs = await navigator.serviceWorker.getRegistrations();
          for (const reg of regs) {
            if (reg.waiting) {
              reg.waiting.postMessage({ type: 'SKIP_WAITING' });
              this.toast.show('success', 'نسخه جدید در انتظار فعال شد. در حال راه‌اندازی مجدد...');
              setTimeout(() => window.location.reload(), 1000);
              return;
            }
            await reg.update();
          }
        } catch {}
      }
      this.toast.show(
        'info',
        'سرویس‌ورکر در محیط توسعه فعال نیست؛ آخرین نسخه مستقیماً از وب‌سرور بارگذاری می‌شود.'
      );
      return;
    }

    this.isChecking.set(true);
    this.isManualUpdateInProgress = true;
    let reloading = false;

    let versionDetected = false;
    let versionReadyReceived = false;
    let versionInstallFailed = false;
    let onVersionDetected: (() => void) | null = null;

    // شنونده رویدادهای Service Worker در طول استعلام و دریافت نسخه
    const updateEventsSub = this.swUpdate.versionUpdates.subscribe((evt) => {
      if (evt.type === 'VERSION_DETECTED') {
        versionDetected = true;
        this.startDownloadTracking(evt.version?.hash ?? '');
        this.toast.show('info', 'نسخه جدید برنامه یافت شد؛ در حال دریافت بسته‌ها و فایل‌های به‌روزرسانی...');
        if (onVersionDetected) {
          onVersionDetected();
        }
      } else if (evt.type === 'VERSION_READY') {
        versionReadyReceived = true;
        this.ngZone.run(() => {
          this.updateReady.set(true);
          this.updateDismissed.set(false);
        });
      } else if (evt.type === 'VERSION_INSTALLATION_FAILED') {
        versionInstallFailed = true;
      }
    });

    try {
      this.toast.show('info', 'در حال استعلام آخرین نسخه برنامه از سرور...');

      let manifestTimer: ReturnType<typeof setTimeout> | null = null;

      const checkPromise = this.swUpdate.checkForUpdate();

      // سقف ۱۵ ثانیه فقط برای پاسخ اولیهٔ سرور (جلوگیری از انجماد Lie-Fi).
      // با VERSION_DETECTED این سقف برداشته می‌شود: دریافت فایل‌ها هر چقدر طول بکشد صبر می‌کنیم
      // و نوار «در حال دریافت نسخهٔ جدید» تا پایان دیده می‌شود.
      const timeoutPromise = new Promise<never>((_, reject) => {
        manifestTimer = setTimeout(() => {
          reject(new Error('TIMEOUT_SERVER_UNRESPONSIVE'));
        }, 15000);

        const cancelManifestTimer = () => {
          if (manifestTimer) {
            clearTimeout(manifestTimer);
            manifestTimer = null;
          }
        };

        if (versionDetected) {
          cancelManifestTimer();
        } else {
          onVersionDetected = cancelManifestTimer;
        }
      });

      const updateFound = await Promise.race([
        checkPromise,
        timeoutPromise
      ]).finally(() => {
        if (manifestTimer) clearTimeout(manifestTimer);
      });

      if (updateFound || versionReadyReceived || this.updateReady()) {
        reloading = true;
        this.toast.show('info', 'نسخه جدید دریافت شد! در حال فعال‌سازی دارایی‌ها...');
        try {
          await this.swUpdate.activateUpdate();
        } catch (actErr) {
          console.warn('[PwaUpdate] activateUpdate warning:', actErr);
        }
        this.toast.show('success', 'سامانه با موفقیت به آخرین نسخه بروزرسانی شد. در حال بازنشانی...');
        setTimeout(() => {
          window.location.reload();
        }, 1200);
        return;
      }

      if (versionInstallFailed || versionDetected) {
        this.toast.show('error', 'دریافت برخی از فایل‌های نسخه جدید با اختلال مواجه شد. لطفاً بعداً دوباره امتحان کنید.');
        return;
      }

      this.toast.show('success', 'شما هم‌اکنون در حال استفاده از آخرین نسخه برنامه هستید.');
    } catch (err: any) {
      console.warn('[PwaUpdate] خطا در بررسی دستی نسخه:', err);
      const errMsg = String(err?.message || err || '');

      const isCloudflareOrNetErr =
        /50[234]|52[0-9]|530|Failed to fetch|NetworkError|TIMEOUT_SERVER_UNRESPONSIVE|Failed to update a ServiceWorker|bad HTTP response/i.test(
          errMsg
        );

      if (versionDetected) {
        // نسخهٔ تازه پیدا شده بود، پس سرور در دسترس بود: هرگز «آفلاین» گزارش نشود
        this.toast.show('error', 'خطا در تکمیل دانلود نسخه جدید. نسخه محلی بدون اختلال به کار خود ادامه می‌دهد.');
      } else if (isCloudflareOrNetErr) {
        network.reportServerUnreachable();
        this.toast.show(
          'warning',
          'سرور اصلی موقتاً در دسترس نیست (کد ۵xx یا خطای شبکه). نسخه محلی برنامه فعال و پایدار است.'
        );
      } else {
        this.toast.show('error', 'عدم امکان بررسی نسخه جدید: ' + (err?.message || 'پاسخی از سرور دریافت نشد'));
      }
    } finally {
      updateEventsSub.unsubscribe();
      if (!reloading) {
        this.stopDownloadTracking();
      }
      this.isChecking.set(false);
      this.isManualUpdateInProgress = false;
    }
  }

  /**
   * بازنشانی کامل و اجباری کش‌های محلی و رهایی از خطاهای پایدار
   */
  public async hardResetCache(): Promise<void> {
    try {
      await this.webUpdate.hardResetCache(USER_FILE_CACHE_NAMES, { reload: false });
      this.toast.show('success', 'کش محلی سامانه پاکسازی شد. در حال بارگذاری مجدد...');
      setTimeout(() => window.location.reload(), 800);
    } catch (err: any) {
      this.toast.show('error', 'خطا در پاکسازی کش: ' + (err?.message || 'مشکل ناشناخته'));
    }
  }

  ngOnDestroy(): void {
    this.webUpdate.ngOnDestroy();
  }
}
