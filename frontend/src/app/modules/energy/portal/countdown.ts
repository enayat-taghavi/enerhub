import { DestroyRef, Signal, computed, inject, signal } from '@angular/core';
import { faCountdown } from '../energy-format';

export interface Countdown {
  /** ثانیه‌ی باقی‌مانده؛ صفر یعنی تمام */
  readonly seconds: Signal<number>;
  /** «۱:۰۵» */
  readonly text: Signal<string>;
  start(seconds: number): void;
  stop(): void;
}

/** بیشترین شمارش (ثانیه)؛ مهار پاسخ نادرست یا ساعت نادرست دستگاه */
const MAX_SECONDS = 600;

/** شمارش معکوس روی ساعت همین دستگاه؛ فقط در سازنده‌ی کامپوننت ساخته شود (با بسته شدن صفحه می‌ایستد) */
export function createCountdown(): Countdown {
  const now = signal(Date.now());
  const until = signal(0);
  const timer = setInterval(() => now.set(Date.now()), 1000);
  inject(DestroyRef).onDestroy(() => clearInterval(timer));
  const seconds = computed(() => Math.max(0, Math.ceil((until() - now()) / 1000)));
  return {
    seconds,
    text: computed(() => faCountdown(seconds())),
    start(value: number) {
      const s = Number.isFinite(value) ? Math.min(Math.max(value, 0), MAX_SECONDS) : 0;
      now.set(Date.now());
      until.set(Date.now() + s * 1000);
    },
    stop() {
      until.set(0);
    },
  };
}
