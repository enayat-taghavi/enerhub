import { Injectable, NgZone, OnDestroy, inject, isDevMode, signal } from '@angular/core';
import { SwUpdate, provideServiceWorker } from '@angular/service-worker';
import { Subscription, fromEvent } from 'rxjs';
import { isNativePlatform } from './platform';

/** ثبت مشترک Service Worker برای همهٔ وب‌اپ‌های یک پروژه (پنل اصلی و هر اپ وب دیگر) */
export function provideAppServiceWorker() {
  return provideServiceWorker('ngsw-worker.js', {
    enabled: !isDevMode() && !isNativePlatform(),
    registrationStrategy: 'registerImmediately',
  });
}

export interface WebUpdateHooks {
  onVersionDetected?: (hash: string) => void;
  onVersionReady?: () => void;
  onVersionFailed?: () => void;
  onUnrecoverable?: (reason: string) => void | Promise<void>;
  shouldBackgroundCheck?: () => boolean;
}

/**
 * سرویس سبک و مشترک پایش نسخهٔ PWA برای وب‌اپ‌ها (بدون وابستگی به صف آفلاین یا دیالوگ‌های پنل).
 */
@Injectable({ providedIn: 'root' })
export class WebUpdateService implements OnDestroy {
  private swUpdate = inject(SwUpdate);
  private ngZone = inject(NgZone);

  public readonly updateReady = signal(false);
  public readonly updateDismissed = signal(false);
  public readonly updateDownloading = signal(false);
  public readonly updateProgress = signal<number | null>(null);

  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private subs: Subscription[] = [];
  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;

  public get isEnabled(): boolean {
    return this.swUpdate.isEnabled;
  }

  public init(hooks: WebUpdateHooks = {}): void {
    this.cleanup();
    if (!this.swUpdate.isEnabled) {
      return;
    }

    const versionSub = this.swUpdate.versionUpdates.subscribe((evt) => {
      if (evt.type === 'VERSION_DETECTED') {
        const hash = evt.version.hash;
        this.startDownloadTracking(hash);
        hooks.onVersionDetected?.(hash);
      } else if (evt.type === 'VERSION_READY') {
        this.stopDownloadTracking();
        this.ngZone.run(() => {
          this.updateReady.set(true);
          this.updateDismissed.set(false);
        });
        hooks.onVersionReady?.();
      } else if (evt.type === 'VERSION_INSTALLATION_FAILED') {
        this.stopDownloadTracking();
        hooks.onVersionFailed?.();
      }
    });
    this.subs.push(versionSub);

    const unrecSub = this.swUpdate.unrecoverable.subscribe((evt) => {
      if (hooks.onUnrecoverable) {
        void hooks.onUnrecoverable(evt.reason);
      } else {
        // بی پاک کردن خاموش کش: نوار «نسخهٔ تازه» از کاربر می‌خواهد خودش صفحه را تازه کند (applyUpdate)
        this.ngZone.run(() => {
          this.updateReady.set(true);
          this.updateDismissed.set(false);
        });
      }
    });
    this.subs.push(unrecSub);

    const checkNow = () => void this.backgroundCheck(hooks.shouldBackgroundCheck);

    this.ngZone.runOutsideAngular(() => {
      this.initialTimer = setTimeout(checkNow, 10000);
      this.periodicTimer = setInterval(checkNow, 60 * 60 * 1000);
    });

    if (typeof window !== 'undefined') {
      const onlineSub = fromEvent(window, 'online').subscribe(checkNow);
      this.subs.push(onlineSub);
    }
  }

  public async applyUpdate(): Promise<void> {
    try {
      await this.swUpdate.activateUpdate();
    } catch (err) {
      console.error('[WebUpdate] خطا در فعال‌سازی نسخه:', err);
    }
    window.location.reload();
  }

  public dismissUpdate(): void {
    this.updateDismissed.set(true);
  }

  public startDownloadTracking(hash: string): void {
    if (this.updateDownloading()) return;
    this.ngZone.run(() => {
      this.updateDownloading.set(true);
      this.updateProgress.set(null);
    });
    if (typeof caches === 'undefined' || typeof fetch === 'undefined') return;
    void this.trackDownloadProgress(hash);
  }

  public stopDownloadTracking(): void {
    if (this.progressTimer) {
      clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
    this.ngZone.run(() => {
      this.updateDownloading.set(false);
      this.updateProgress.set(null);
    });
  }

  private async trackDownloadProgress(hash: string): Promise<void> {
    let groups: { name: string; urls: number }[] = [];
    try {
      const res = await fetch(`/ngsw.json?ngsw-bypass=true&t=${Date.now()}`, { cache: 'no-store' });
      const manifest = await res.json();
      groups = (manifest?.assetGroups || [])
        .filter((g: any) => g?.installMode === 'prefetch' && Array.isArray(g.urls))
        .map((g: any) => ({ name: String(g.name), urls: g.urls.length }));
    } catch {
      return;
    }
    const total = groups.reduce((sum, g) => sum + g.urls, 0);
    if (!total || !this.updateDownloading()) return;

    const read = async () => {
      try {
        const names = await caches.keys();
        let done = 0;
        for (const g of groups) {
          const name = names.find((n) => n.endsWith(`:${hash}:assets:${g.name}:cache`));
          if (name) done += (await (await caches.open(name)).keys()).length;
        }
        const percent = Math.min(99, Math.floor((done * 100) / total));
        if (this.updateDownloading()) {
          this.ngZone.run(() => this.updateProgress.set(percent));
        }
      } catch {}
    };
    if (this.progressTimer) clearInterval(this.progressTimer);
    this.ngZone.runOutsideAngular(() => {
      this.progressTimer = setInterval(() => void read(), 1500);
    });
    void read();
  }

  private async backgroundCheck(shouldCheck?: () => boolean): Promise<void> {
    try {
      if (!this.swUpdate.isEnabled) return;
      const online = shouldCheck ? shouldCheck() : (typeof navigator === 'undefined' || navigator.onLine);
      if (online) {
        await this.swUpdate.checkForUpdate();
      }
    } catch (err) {
      console.warn('[WebUpdate] Background check failed:', err);
    }
  }

  public async hardResetCache(
    keepCacheNames: readonly string[] = [],
    options?: { reload?: boolean; reloadDelayMs?: number }
  ): Promise<void> {
    if (typeof caches !== 'undefined') {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => !keepCacheNames.includes(key)).map((key) => caches.delete(key)));
    }
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((reg) => reg.unregister()));
    }
    if (options?.reload !== false && typeof window !== 'undefined') {
      const delay = options?.reloadDelayMs ?? 0;
      if (delay > 0) {
        setTimeout(() => window.location.reload(), delay);
      } else {
        window.location.reload();
      }
    }
  }

  private cleanup(): void {
    this.subs.forEach((sub) => sub.unsubscribe());
    this.subs = [];
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
    if (this.progressTimer) {
      clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  }

  ngOnDestroy(): void {
    this.cleanup();
  }
}
