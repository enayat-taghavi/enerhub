import { Type, signal } from '@angular/core';

/**
 * بارگذاری تنبل کامپوننت‌های مشارکتی ماژول‌ها (`loadComponent` در نقطه‌های توسعه) برای پوسته:
 * هر کلید یک بار بارگذاری می‌شود؛ تا رسیدن آن null، و شکست بارگذاری تا «تلاش دوباره» به خاطر می‌ماند.
 * `onSettled` پس از هر بارگذاری (موفق یا ناموفق) صدا زده می‌شود، مثلاً برای `markForCheck`.
 */
export class LazyContributions {
  private readonly components = signal<Record<string, Type<unknown>>>({});
  private readonly failures = signal<Record<string, boolean>>({});
  private readonly loading = new Set<string>();

  constructor(private readonly onSettled: () => void = () => {}) {}

  /** کامپوننت بارگذاری‌شده؛ تا رسیدن آن null (و بارگذاری یک بار آغاز می‌شود) */
  component(key: string, loader: () => Promise<Type<unknown>>): Type<unknown> | null {
    const loaded = this.components()[key];
    if (loaded) return loaded;
    if (!this.failures()[key] && !this.loading.has(key)) {
      this.loading.add(key);
      loader()
        .then(component => this.components.update(c => ({ ...c, [key]: component })))
        .catch(() => this.failures.update(f => ({ ...f, [key]: true })))
        .finally(() => {
          this.loading.delete(key);
          this.onSettled();
        });
    }
    return null;
  }

  failed(key: string): boolean {
    return this.failures()[key] === true;
  }

  retry(key: string): void {
    this.failures.update(f => ({ ...f, [key]: false }));
  }
}
