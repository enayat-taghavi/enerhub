import { Component, ElementRef, HostListener, OnDestroy, afterNextRender, input, output, signal, viewChild } from '@angular/core';
import { NgClass } from '@angular/common';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import type { MobileBottomNavItem } from './mobile-bottom-nav.component';

/** نگه داشتن انگشت به این مدت منوی گزینه را باز می‌کند */
export const MOBILE_MORE_LONG_PRESS_MS = 500;
/** حرکت بیشتر از این (پیکسل) یعنی کاربر در حال پیمایش است، نه نگه داشتن */
const LONG_PRESS_MOVE_PX = 10;

/**
 * پنل آیکونی «بیشتر» در موبایل: گزینه‌های منو که در نوار پایین جا نشده‌اند، در شبکهٔ چهارستونی.
 * از پایین باز می‌شود و تمام صفحه را تا بالای نوار پایین می‌گیرد (نوار برند و هدر را هم می‌پوشاند؛ حاشیهٔ امن بالا با pt-safe).
 * با انتخاب گزینه، Escape (و دکمهٔ برگشت اندروید)، لمس پس‌زمینه یا دکمهٔ بستن بسته می‌شود.
 * نگه داشتن انگشت روی گزینه (یا کلیک راست و کلید منوی صفحه‌کلید) منوی کوچکی باز می‌کند: باز کردن، سنجاق روی نوار یا برداشتن سنجاق.
 */
@Component({
  selector: 'app-mobile-more-sheet',
  standalone: true,
  imports: [NgClass, SvgIconDirective],
  template: `
    <div class="fixed inset-x-0 top-0 bottom-[var(--mobile-bottom-nav-height)] z-50 bg-slate-900/60 fade-in"
         (click)="closed.emit()" aria-hidden="true" data-testid="mobile-more-backdrop"></div>
    <div class="fixed inset-x-0 top-0 bottom-[var(--mobile-bottom-nav-height)] pt-safe z-50 flex flex-col bg-surface animate-[slideInUp_0.25s_cubic-bezier(0.16,1,0.3,1)]"
         #panel dir="rtl" role="dialog" aria-modal="true" aria-labelledby="mobile-more-sheet-title" data-back-closes data-testid="mobile-more-sheet"
         (keydown.tab)="trapFocus($event)" (keydown.shift.tab)="trapFocus($event)">
      <div class="relative shrink-0 h-14 px-2 flex items-center border-b border-line">
        <h2 id="mobile-more-sheet-title" class="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-sm font-black text-fg pointer-events-none">همهٔ بخش‌ها</h2>
        <button #closeBtn type="button" (click)="closed.emit()"
                class="tap-target ms-auto w-10 h-10 flex items-center justify-center rounded-xl text-fg-muted hover:bg-surface-muted cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                title="بستن" aria-label="بستن" data-testid="mobile-more-close">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" appIcon="x"></svg>
        </button>
      </div>
      <div class="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 pt-3 pb-4">
        @if (items().length) {
          <p class="mb-3 text-center text-[11px] text-fg-muted" data-testid="mobile-more-hint">برای سنجاق روی نوار پایین، بخش را نگه دارید.</p>
          <ul class="grid grid-cols-4 gap-x-1 gap-y-4" role="list" data-testid="mobile-more-grid">
            @for (it of items(); track it.id) {
              <li>
                <button type="button" (click)="onItem(it.id)"
                        (pointerdown)="onPressStart(it, $event)" (pointermove)="onPressMove($event)"
                        (pointerup)="cancelPress()" (pointercancel)="cancelPress()" (pointerleave)="cancelPress()"
                        (contextmenu)="onContextMenu(it, $event)"
                        class="w-full min-h-[72px] flex flex-col items-center gap-1 rounded-xl p-1 cursor-pointer select-none [-webkit-touch-callout:none] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                        [title]="itemTitle(it)" [attr.aria-label]="itemTitle(it)"
                        [attr.aria-current]="it.active ? 'page' : null"
                        [attr.data-testid]="'mobile-more-item-' + it.id">
                  <span class="relative w-12 h-12 flex items-center justify-center rounded-2xl transition-colors"
                        [ngClass]="it.active ? 'bg-indigo-50 text-indigo-600 ring-1 ring-indigo-200' : 'bg-surface-muted text-fg-muted'">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" [appIcon]="it.icon"></svg>
                    @if (isPinned(it.id)) {
                      <span class="absolute -top-1 -end-1 w-5 h-5 rounded-full bg-indigo-600 text-white flex items-center justify-center border-2 border-surface"
                            aria-hidden="true" [attr.data-testid]="'mobile-more-pinned-' + it.id">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" appIcon="pin"></svg>
                      </span>
                    }
                  </span>
                  <span class="w-full text-[11px] leading-tight text-center line-clamp-2"
                        [ngClass]="it.active ? 'font-black text-indigo-700' : 'font-bold text-fg'">{{ it.label }}</span>
                </button>
              </li>
            }
          </ul>
        } @else {
          <p class="py-10 text-center text-xs font-bold text-fg-muted" data-testid="mobile-more-empty">گزینهٔ دیگری نیست</p>
        }
      </div>

      @if (menuFor(); as m) {
        <div class="absolute inset-0 z-10 bg-slate-900/40 fade-in" (click)="closeMenu()" aria-hidden="true" data-testid="mobile-more-menu-backdrop"></div>
        <div #menu class="absolute inset-x-0 bottom-0 z-10 flex flex-col gap-1 p-3 pb-safe-3 bg-surface rounded-t-3xl border-t border-line shadow-2xl animate-[slideInUp_0.2s_cubic-bezier(0.16,1,0.3,1)]"
             role="menu" [attr.aria-label]="m.title" data-testid="mobile-more-menu">
          <div class="flex items-center gap-2 px-2 pb-2">
            <span class="w-9 h-9 shrink-0 flex items-center justify-center rounded-xl bg-surface-muted text-fg-muted">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" [appIcon]="m.icon"></svg>
            </span>
            <p class="min-w-0 truncate text-sm font-black text-fg">{{ m.title }}</p>
          </div>
          <button type="button" role="menuitem" (click)="openFromMenu(m.id)"
                  class="tap-target min-h-[48px] flex items-center gap-3 px-3 rounded-xl text-sm font-bold text-fg hover:bg-surface-muted cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  data-testid="mobile-more-menu-open">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" appIcon="chevron-left"></svg>
            <span>باز کردن</span>
          </button>
          <button type="button" role="menuitem" (click)="pinFromMenu(m.id)"
                  class="tap-target min-h-[48px] flex items-center gap-3 px-3 rounded-xl text-sm font-bold text-indigo-700 hover:bg-indigo-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  data-testid="mobile-more-menu-pin">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" appIcon="pin"></svg>
            <span>{{ isPinned(m.id) ? 'برداشتن سنجاق' : 'سنجاق روی نوار' }}</span>
          </button>
          <button type="button" role="menuitem" (click)="closeMenu()"
                  class="tap-target min-h-[48px] flex items-center gap-3 px-3 rounded-xl text-sm font-bold text-fg-muted hover:bg-surface-muted cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  data-testid="mobile-more-menu-cancel">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" appIcon="x"></svg>
            <span>انصراف</span>
          </button>
        </div>
      }
    </div>
  `
})
export class MobileMoreSheetComponent implements OnDestroy {
  /** گزینه‌هایی که در نوار پایین نیامده‌اند (و سنجاق‌شده‌ها، برای برداشتن سنجاق) */
  readonly items = input<MobileBottomNavItem[]>([]);
  /** گزینه‌های سنجاق‌شده روی نوار پایین */
  readonly pinnedIds = input<string[]>([]);

  readonly itemSelect = output<string>();
  readonly pinToggle = output<string>();
  readonly closed = output<void>();

  /** گزینه‌ای که منوی نگه‌داشتنش باز است */
  readonly menuFor = signal<MobileBottomNavItem | null>(null);

  private readonly closeBtn = viewChild<ElementRef<HTMLButtonElement>>('closeBtn');
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  private readonly menu = viewChild<ElementRef<HTMLElement>>('menu');

  private pressTimer: ReturnType<typeof setTimeout> | null = null;
  private pressStart: { x: number; y: number } | null = null;
  /** کلیکی که پس از نگه داشتن می‌آید گزینه را باز نکند */
  private suppressClick = false;

  constructor() {
    afterNextRender(() => this.closeBtn()?.nativeElement.focus());
  }

  ngOnDestroy(): void {
    this.cancelPress();
  }

  isPinned(id: string): boolean {
    return this.pinnedIds().includes(id);
  }

  itemTitle(it: MobileBottomNavItem): string {
    return this.isPinned(it.id) ? `${it.title} (سنجاق‌شده)` : it.title;
  }

  onItem(id: string): void {
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    this.itemSelect.emit(id);
  }

  onPressStart(it: MobileBottomNavItem, event: PointerEvent): void {
    this.suppressClick = false;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    this.cancelPress();
    this.pressStart = { x: event.clientX, y: event.clientY };
    this.pressTimer = setTimeout(() => {
      this.pressTimer = null;
      this.suppressClick = true;
      this.openMenu(it);
    }, MOBILE_MORE_LONG_PRESS_MS);
  }

  onPressMove(event: PointerEvent): void {
    if (!this.pressTimer || !this.pressStart) return;
    if (Math.hypot(event.clientX - this.pressStart.x, event.clientY - this.pressStart.y) > LONG_PRESS_MOVE_PX) this.cancelPress();
  }

  cancelPress(): void {
    if (this.pressTimer) clearTimeout(this.pressTimer);
    this.pressTimer = null;
    this.pressStart = null;
  }

  /** کلیک راست، کلید منوی صفحه‌کلید یا نگه داشتن در اندروید */
  onContextMenu(it: MobileBottomNavItem, event: Event): void {
    event.preventDefault();
    this.cancelPress();
    this.openMenu(it);
  }

  openFromMenu(id: string): void {
    this.menuFor.set(null);
    this.itemSelect.emit(id);
  }

  /** سنجاق یا برداشتن آن؛ نوار پس از آن پنل را می‌بندد تا گزینه‌ها زیر انگشت جابه‌جا نشوند */
  pinFromMenu(id: string): void {
    this.menuFor.set(null);
    this.pinToggle.emit(id);
  }

  closeMenu(): void {
    const id = this.menuFor()?.id;
    this.menuFor.set(null);
    if (id) {
      setTimeout(() => this.panel()?.nativeElement.querySelector<HTMLButtonElement>(`[data-testid="mobile-more-item-${id}"]`)?.focus());
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.menuFor()) this.closeMenu();
    else this.closed.emit();
  }

  /** فوکوس صفحه‌کلید درون پنل (یا منوی باز) می‌چرخد (aria-modal) */
  trapFocus(event: Event): void {
    const root = this.menu()?.nativeElement ?? this.panel()?.nativeElement;
    const buttons = Array.from(root?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    if (!buttons.length) return;
    const first = buttons[0], last = buttons[buttons.length - 1];
    const back = (event as KeyboardEvent).shiftKey;
    if (back && document.activeElement === first) { last.focus(); event.preventDefault(); }
    else if (!back && document.activeElement === last) { first.focus(); event.preventDefault(); }
  }

  private openMenu(it: MobileBottomNavItem): void {
    this.menuFor.set(it);
    setTimeout(() => this.menu()?.nativeElement.querySelector<HTMLButtonElement>('button')?.focus());
  }
}
