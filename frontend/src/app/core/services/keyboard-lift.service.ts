import { Injectable, NgZone, OnDestroy, inject } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { isTouchDevice } from '../platform/platform';

/**
 * بالا آوردن فهرست‌های بازشونده از زیر صفحه‌کلید گوشی (سراسری).
 *
 * روی دستگاه لمسی، وقتی فیلد جست‌وجوی یک فهرست انتخابی فوکوس می‌گیرد، صفحه‌کلید باز می‌شود
 * و مرورگر فقط خودِ فیلد را نشان می‌دهد؛ فهرستِ زیر آن پشت صفحه‌کلید می‌ماند. این سرویس
 * پس از باز شدن صفحه‌کلید، ظرف‌های اسکرول را آن‌قدر بالا می‌برد که پایین فهرست دیده شود
 * (فیلد هرگز زیر سربرگ چسبان نمی‌رود). اگر صفحه جای اسکرول نداشته باشد، تا بسته شدن
 * صفحه‌کلید یک فاصلهٔ موقت به پایین ظرف اضافه می‌شود.
 *
 * فیلدهای مشمول: `role="combobox"` (search-select، person-role-picker، انتخاب مسئول کار…)
 * یا ویژگی `data-keyboard-lift`. فهرست از `aria-controls` فیلد پیدا می‌شود؛ فهرستِ رو به بالا
 * (`openUp`) دست نمی‌خورد.
 */
const LIFT_SELECTOR = [
  'input[role="combobox"]',
  'textarea[role="combobox"]',
  'input[data-keyboard-lift]',
  'textarea[data-keyboard-lift]',
].join(', ');
const GAP = 8;
const FIRST_CHECK_MS = 350;
const SETTLE_MS = 150;
const CLEANUP_MS = 400;
const KEYBOARD_MIN_PX = 150;
const KEYBOARD_OPEN_CLASS = 'keyboard-open';
const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'image', 'hidden']);

@Injectable({ providedIn: 'root' })
export class KeyboardLiftService implements OnDestroy {
  private readonly zone = inject(NgZone);
  private readonly doc = inject(DOCUMENT);

  private started = false;
  private active: HTMLElement | null = null;
  private checkTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanupTimer: ReturnType<typeof setTimeout> | null = null;
  private observer: MutationObserver | null = null;
  private padded: { el: HTMLElement; inline: string; base: number; extra: number } | null = null;
  private flagTimer: ReturnType<typeof setTimeout> | null = null;
  private baseline = 0;
  private baselineWidth = 0;

  start(): void {
    const win = this.doc.defaultView;
    if (this.started || !win) return;
    this.started = true;
    this.updateKeyboardFlag();
    this.zone.runOutsideAngular(() => {
      this.doc.addEventListener('focusin', this.onFocusIn, true);
      this.doc.addEventListener('focusout', this.onFocusOut, true);
      win.addEventListener('resize', this.onResize);
      win.visualViewport?.addEventListener('resize', this.onResize);
    });
  }

  ngOnDestroy(): void {
    const win = this.doc.defaultView;
    this.doc.removeEventListener('focusin', this.onFocusIn, true);
    this.doc.removeEventListener('focusout', this.onFocusOut, true);
    win?.removeEventListener('resize', this.onResize);
    win?.visualViewport?.removeEventListener('resize', this.onResize);
    this.observer?.disconnect();
    this.clearTimer('check');
    this.clearTimer('cleanup');
    if (this.flagTimer !== null) clearTimeout(this.flagTimer);
    this.flagTimer = null;
    this.removePadding();
    this.doc.documentElement.classList.remove(KEYBOARD_OPEN_CLASS);
    this.started = false;
  }

  private readonly onFocusIn = (event: FocusEvent): void => {
    this.scheduleFlag(FIRST_CHECK_MS);
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches(LIFT_SELECTOR) || !isTouchDevice()) return;
    this.clearTimer('cleanup');
    this.active = target;
    this.observe();
    this.schedule(FIRST_CHECK_MS);
  };

  private readonly onFocusOut = (event: FocusEvent): void => {
    this.scheduleFlag(SETTLE_MS);
    if (event.target !== this.active) return;
    this.active = null;
    this.observer?.disconnect();
    this.observer = null;
    this.clearTimer('check');
    this.cleanupTimer = setTimeout(() => this.removePadding(), CLEANUP_MS);
  };

  private readonly onResize = (): void => {
    this.updateKeyboardFlag();
    if (this.active) this.schedule(SETTLE_MS);
  };


  /** فیلدی که با فوکوس، صفحه‌کلید گوشی را باز می‌کند. */
  private isTextField(el: Element | null): boolean {
    if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
    if (el instanceof HTMLInputElement) return !el.readOnly && !el.disabled && !NON_TEXT_INPUTS.has(el.type);
    return el instanceof HTMLElement && el.isContentEditable;
  }

  private scheduleFlag(ms: number): void {
    if (this.flagTimer !== null) clearTimeout(this.flagTimer);
    this.flagTimer = setTimeout(() => {
      this.flagTimer = null;
      this.updateKeyboardFlag();
    }, ms);
  }

  /**
   * کلاس `keyboard-open` روی `<html>`: فیلد متنی فوکوس دارد و ارتفاع دیدنی صفحه (به‌خاطر
   * صفحه‌کلید) دست‌کم ۱۵۰ پیکسل از بیشترین ارتفاعِ دیده‌شده در همین عرض کمتر است. CSS با آن
   * نوار پایین موبایل را پنهان و نوارهای چسبان پایین فرم را آزاد می‌کند (styles.css).
   */
  private updateKeyboardFlag(): void {
    const win = this.doc.defaultView;
    if (!win) return;
    const height = win.visualViewport?.height ?? win.innerHeight;
    if (win.innerWidth !== this.baselineWidth) {
      this.baselineWidth = win.innerWidth;
      this.baseline = 0;
    }
    this.baseline = Math.max(this.baseline, height);
    const open = isTouchDevice() && this.isTextField(this.doc.activeElement) && height < this.baseline - KEYBOARD_MIN_PX;
    this.doc.documentElement.classList.toggle(KEYBOARD_OPEN_CLASS, open);
  }

  /** فهرست بعد از جست‌وجو یا بارگذاری دیرتر رندر می‌شود؛ تا وقتی فیلد فوکوس دارد دوباره بررسی می‌کنیم. */
  private observe(): void {
    this.observer?.disconnect();
    const Observer = this.doc.defaultView?.MutationObserver;
    if (!Observer || !this.doc.body) return;
    this.observer = new Observer(() => this.schedule(SETTLE_MS));
    this.observer.observe(this.doc.body, { childList: true, subtree: true });
  }

  private schedule(ms: number): void {
    this.clearTimer('check');
    this.checkTimer = setTimeout(() => this.lift(), ms);
  }

  private clearTimer(which: 'check' | 'cleanup'): void {
    const timer = which === 'check' ? this.checkTimer : this.cleanupTimer;
    if (timer !== null) clearTimeout(timer);
    if (which === 'check') this.checkTimer = null;
    else this.cleanupTimer = null;
  }

  private lift(): void {
    this.checkTimer = null;
    const field = this.active;
    const win = this.doc.defaultView;
    if (!field || !field.isConnected || !win) return;
    if (field.getAttribute('aria-expanded') === 'false') return;

    const listId = field.getAttribute('aria-controls');
    const list = listId ? this.doc.getElementById(listId) : null;
    if (!list) return;

    const fieldRect = field.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    if (listRect.height <= 0 || listRect.bottom <= fieldRect.top + 1) return; // بسته یا رو به بالا

    const vv = win.visualViewport;
    let visibleTop = vv ? vv.offsetTop : 0;
    let visibleBottom = vv ? vv.offsetTop + vv.height : win.innerHeight;
    // ظرف‌های اسکرولِ بیرونی هم لبه دارند (مثلاً نوار پایین موبایل زیر ظرف محتوا)
    for (let node = field.parentElement; node && node !== this.doc.body; node = node.parentElement) {
      if (node === this.doc.scrollingElement || !this.isScrollContainer(node)) continue;
      const box = node.getBoundingClientRect();
      if (box.height <= 0) continue;
      visibleTop = Math.max(visibleTop, box.top);
      visibleBottom = Math.min(visibleBottom, box.bottom);
    }
    const needed = Math.max(listRect.bottom, fieldRect.bottom) + GAP - visibleBottom;
    const allowed = fieldRect.top - (this.coveredTop(field, visibleTop) + GAP);
    const delta = Math.min(needed, allowed);
    if (delta <= 1) return;

    const remaining = this.scrollAncestors(field, delta);
    if (remaining > 1) this.padAndScroll(field, remaining);
  }

  /** پایینِ سربرگ چسبان/ثابتی که بالای ناحیهٔ دیدنی را پوشانده است. */
  private coveredTop(field: HTMLElement, visibleTop: number): number {
    const win = this.doc.defaultView!;
    const rect = field.getBoundingClientRect();
    const probe = this.doc.elementFromPoint?.(rect.left + rect.width / 2, visibleTop + 1);
    for (let node: Element | null = probe ?? null; node && node !== this.doc.body; node = node.parentElement) {
      const position = win.getComputedStyle(node).position;
      if (position === 'sticky' || position === 'fixed') {
        return node.contains(field) ? visibleTop : Math.max(visibleTop, node.getBoundingClientRect().bottom);
      }
    }
    return visibleTop;
  }

  private isScrollContainer(node: Element): boolean {
    const overflowY = this.doc.defaultView!.getComputedStyle(node).overflowY;
    return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
  }

  /** از نزدیک‌ترین ظرف اسکرول تا خود صفحه، به‌اندازهٔ لازم پایین می‌برد؛ مقدار جبران‌نشده را برمی‌گرداند. */
  private scrollAncestors(field: HTMLElement, delta: number): number {
    let remaining = delta;
    const root = this.doc.scrollingElement;
    for (let node = field.parentElement; node && remaining > 1; node = node.parentElement) {
      if (node === root || !this.isScrollContainer(node) || node.scrollHeight <= node.clientHeight) continue;
      remaining -= this.scrollBy(node, remaining);
    }
    if (remaining > 1 && root) remaining -= this.scrollBy(root, remaining);
    return remaining;
  }

  private scrollBy(node: Element, amount: number): number {
    const before = node.scrollTop;
    node.scrollTop = before + amount;
    return node.scrollTop - before;
  }

  /** صفحه جای اسکرول ندارد: فاصلهٔ موقت پایین ظرف اسکرول، تا بسته شدن صفحه‌کلید. */
  private padAndScroll(field: HTMLElement, amount: number): void {
    let container: HTMLElement | null = null;
    for (let node = field.parentElement; node && node !== this.doc.body; node = node.parentElement) {
      if (node !== this.doc.scrollingElement && this.isScrollContainer(node)) {
        container = node;
        break;
      }
    }
    const padTarget = container ?? this.doc.body;
    if (!padTarget) return;
    if (this.padded && this.padded.el !== padTarget) this.removePadding();
    if (!this.padded) {
      const base = parseFloat(this.doc.defaultView!.getComputedStyle(padTarget).paddingBottom) || 0;
      this.padded = { el: padTarget, inline: padTarget.style.paddingBottom, base, extra: 0 };
    }
    this.padded.extra += Math.ceil(amount);
    padTarget.style.paddingBottom = `${this.padded.base + this.padded.extra}px`;
    const scroller = container ?? this.doc.scrollingElement;
    if (scroller) this.scrollBy(scroller, amount);
  }

  private removePadding(): void {
    this.cleanupTimer = null;
    if (!this.padded) return;
    this.padded.el.style.paddingBottom = this.padded.inline;
    this.padded = null;
  }
}
