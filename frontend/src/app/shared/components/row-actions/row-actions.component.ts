import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injectable,
  NgZone,
  TemplateRef,
  ViewEncapsulation,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { ActionButtonComponent } from '../action-button/action-button.component';
import {
  ROW_ACTION_MORE_COLUMN,
  RowActionDevice,
  placeRowActions,
} from './row-action-slots';

/** ستون ششم: نوشته‌ها و نشان‌های غیرکاری داخل قالب (مثل «قفل» یا دلیل ابطال)، بعد از «...» */
const LEAF_COLUMN = 6;

/**
 * ستون‌های به‌کاررفته در همهٔ ردیف‌های یک جدول؛ جدول آن را فراهم می‌کند تا ستونی که در هیچ ردیفی کاری ندارد
 * جا نگیرد و بقیه در همهٔ ردیف‌ها هم‌عرض و زیر هم بمانند.
 */
@Injectable()
export class RowActionsLayout {
  private nextId = 0;
  private readonly masks = signal<ReadonlyMap<number, { device: RowActionDevice; mask: number }>>(new Map());

  register(): number {
    return this.nextId++;
  }

  set(id: number, device: RowActionDevice, mask: number): void {
    const cur = this.masks().get(id);
    if (cur && cur.device === device && cur.mask === mask) return;
    const next = new Map(this.masks());
    next.set(id, { device, mask });
    this.masks.set(next);
  }

  remove(id: number): void {
    if (!this.masks().has(id)) return;
    const next = new Map(this.masks());
    next.delete(id);
    this.masks.set(next);
  }

  readonly desktopMask = computed(() => this.union('desktop'));
  readonly mobileMask = computed(() => this.union('mobile'));

  private union(device: RowActionDevice): number {
    let m = 0;
    for (const v of this.masks().values()) if (v.device === device) m |= v.mask;
    return m;
  }
}

let nextMenuId = 0;

/**
 * دکمه‌های یک ردیف: همیشه حداکثر ۴ دکمه در جاهای ثابت و «...» پنجم برای بقیه (چیدمان در `row-action-slots.ts`).
 *
 * قالب ردیف دو بار ساخته می‌شود: یک بار در ردیف (فقط ۴ دکمهٔ برگزیده دیده می‌شوند) و پس از نخستین باز شدن «...»
 * یک بار در منو (فقط بقیه دیده می‌شوند). هر دو دکمهٔ واقعی Angular با همان کلیک‌اند؛ گره‌ای جابه‌جا نمی‌شود.
 * منو پس از بسته شدن نگه داشته می‌شود تا کار نیمه‌تمام دکمه‌ای مثل چاپ یا همرسانی قطع نشود.
 */
@Component({
  selector: 'app-row-actions',
  standalone: true,
  imports: [NgTemplateOutlet, ActionButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: { class: 'contents' },
  template: `
    <div
      #grid
      data-row-slots
      [attr.data-device]="device()"
      [style.grid-template-columns]="gridColumns()"
    >
      <ng-container *ngTemplateOutlet="tpl(); context: ctx()"></ng-container>
      @if (overflowCount() > 0) {
        <button
          #moreBtn
          type="button"
          appAction="more"
          display="icon"
          size="sm"
          label="کارهای بیشتر"
          data-row-slots-more
          [style.grid-column]="moreColumn"
          [attr.aria-expanded]="open()"
          [attr.aria-controls]="menuId"
          (click)="toggle($event)"
        ></button>
      }
    </div>
    @if (menuRendered()) {
      <div
        #menu
        [id]="menuId"
        popover="manual"
        data-row-slots-menu
        role="group"
        aria-label="کارهای بیشتر"
        class="no-row-click fixed m-0 z-50 min-w-[11rem] max-w-[calc(100vw-1rem)] rounded-2xl border border-line bg-surface p-1.5 shadow-xl flex-col gap-1"
        [class.flex]="open()"
        [class.hidden]="!open()"
        (focusout)="onMenuFocusOut($event)"
        [style.top]="menuTop() !== null ? menuTop() + 'px' : 'auto'"
        [style.bottom]="menuBottom() !== null ? menuBottom() + 'px' : 'auto'"
        [style.right]="menuRight() !== null ? menuRight() + 'px' : 'auto'"
        style="left: auto"
        (keydown)="onMenuKeydown($event)"
      >
        <ng-container *ngTemplateOutlet="tpl(); context: ctx()"></ng-container>
      </div>
    }
  `,
  styles: [
    `
      [data-row-slots] {
        display: inline-grid;
        grid-auto-flow: column;
        align-items: center;
        justify-items: center;
        column-gap: 0;
      }
      [data-row-slots] [data-row-slots-wrap],
      [data-row-slots-menu] [data-row-slots-wrap] {
        display: contents;
      }
      [data-row-slots] [data-row-slot-col],
      [data-row-slots] [data-row-slots-more] {
        grid-row: 1;
        margin-inline: 0.125rem;
      }
      [data-row-slots] [data-row-slot-hidden],
      [data-row-slots-menu] [data-row-slot-hidden] {
        display: none !important;
      }
      [data-row-slots-menu] [data-row-slot-item] {
        width: 100%;
        height: auto;
        min-height: 40px;
        justify-content: flex-start;
        gap: 0.5rem;
        padding: 0.5rem 0.75rem;
        border-radius: 0.75rem;
      }
      [data-row-slots-menu] [data-row-slot-item] > span {
        display: inline;
        margin: 0;
      }
      [data-row-slots-menu] [data-row-slot-item][data-row-slot-text]::after {
        content: attr(aria-label);
        font-weight: 500;
        white-space: nowrap;
      }
    `,
  ],
})
export class RowActionsComponent implements AfterViewInit {
  readonly tpl = input.required<TemplateRef<unknown>>();
  readonly ctx = input<unknown>(null);
  /** desktop: ردیف جدول؛ mobile: کارت موبایل؛ auto: از روی عرض صفحه (مثل سرگروه که در هر دو هست) */
  readonly device = input<RowActionDevice | 'auto'>('desktop');
  /** هم‌ترازی ستون‌ها با بقیهٔ ردیف‌های جدول (سرگروه: false) */
  readonly alignColumns = input(true);

  readonly menuId = `row-actions-menu-${nextMenuId++}`;
  readonly moreColumn = String(ROW_ACTION_MORE_COLUMN);

  readonly overflowCount = signal(0);
  readonly open = signal(false);
  readonly menuRendered = signal(false);
  readonly menuTop = signal<number | null>(null);
  readonly menuBottom = signal<number | null>(null);
  readonly menuRight = signal<number | null>(null);
  private readonly ownMask = signal(0);

  private readonly gridRef = viewChild.required<ElementRef<HTMLElement>>('grid');
  // دکمهٔ «...» خودش کامپوننت است؛ بی read: ElementRef نمونهٔ کامپوننت برمی‌گشت، نه عنصر
  private readonly moreRef = viewChild('moreBtn', { read: ElementRef<HTMLButtonElement> });
  private readonly menuRef = viewChild<ElementRef<HTMLElement>>('menu');

  private readonly layout = inject(RowActionsLayout, { optional: true });
  private readonly layoutId = this.layout?.register() ?? -1;
  private readonly zone = inject(NgZone);
  private readonly destroyRef = inject(DestroyRef);

  private gridObserver: MutationObserver | null = null;
  private menuObserver: MutationObserver | null = null;

  /** دستگاه واقعی (auto از روی عرض صفحه، همان مرز md جدول) */
  private resolvedDevice(): RowActionDevice {
    const d = this.device();
    if (d !== 'auto') return d;
    return typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767.98px)').matches ? 'mobile' : 'desktop';
  }

  readonly gridColumns = computed(() => {
    const device = this.device() === 'mobile' ? 'mobile' : 'desktop';
    const shared = this.alignColumns() && this.layout
      ? (device === 'mobile' ? this.layout.mobileMask() : this.layout.desktopMask())
      : 0;
    const mask = shared | this.ownMask();
    // عرض دکمه + حاشیهٔ دو طرف (۲px)، تا خانهٔ خالی هم‌عرض خانهٔ پر باشد
    const min = device === 'mobile' ? '2.75rem' : '2.25rem';
    const cols: string[] = [];
    for (let c = 1; c <= ROW_ACTION_MORE_COLUMN; c++) {
      cols.push(mask & (1 << c) ? `minmax(${min}, max-content)` : '0px');
    }
    cols.push('auto');
    return cols.join(' ');
  });

  ngAfterViewInit(): void {
    const grid = this.gridRef().nativeElement;
    this.arrange(grid, 'inline');
    this.gridObserver = this.observe(grid, () => this.arrange(grid, 'inline'));
    // device=auto (سرگروه): با چرخاندن گوشی یا تغییر عرض، چاپ و همرسانی جایشان را عوض می‌کنند
    const mq = this.device() === 'auto' && typeof window !== 'undefined' ? window.matchMedia?.('(max-width: 767.98px)') : null;
    const onMq = () => {
      this.arrange(grid, 'inline');
      const menu = this.menuRef()?.nativeElement;
      if (menu) this.arrange(menu, 'menu');
    };
    mq?.addEventListener?.('change', onMq);
    this.destroyRef.onDestroy(() => {
      mq?.removeEventListener?.('change', onMq);
      this.gridObserver?.disconnect();
      this.menuObserver?.disconnect();
      this.unlisten();
      if (this.layout) this.layout.remove(this.layoutId);
    });
  }

  private observe(root: HTMLElement, cb: () => void): MutationObserver | null {
    if (typeof MutationObserver === 'undefined') return null;
    const obs = new MutationObserver(() => cb());
    obs.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-action-key', 'class', 'hidden'] });
    return obs;
  }

  /**
   * کارهای قالب را پیدا می‌کند و جای هرکدام را می‌گذارد. «کار» = دکمه یا پیوند؛ پوسته‌های میانی (div، میزبان
   * کامپوننت‌ها) `display: contents` می‌گیرند تا دکمه‌ها مستقیم در خانه‌های جدول‌واره بنشینند؛ نوشته‌های بی‌دکمه
   * (برگ) در ستون ششم می‌مانند.
   */
  private arrange(root: HTMLElement, mode: 'inline' | 'menu'): void {
    const actions: HTMLElement[] = [];
    const leaves: HTMLElement[] = [];
    const visit = (el: HTMLElement): void => {
      for (const child of Array.from(el.children) as HTMLElement[]) {
        if (child.hasAttribute('data-row-slots-more') || child.hasAttribute('popover')) continue;
        if (isHiddenByMarkup(child)) continue;
        if (child.matches('button, a[href]')) {
          actions.push(child);
          continue;
        }
        if (child.querySelector('button, a[href]')) {
          mark(child, 'data-row-slots-wrap', true);
          visit(child);
          continue;
        }
        mark(child, 'data-row-slots-wrap', false);
        leaves.push(child);
      }
    };
    visit(root);

    const device = this.resolvedDevice();
    const placement = placeRowActions(actions.map(a => a.getAttribute('data-action-key')), device);
    let overflow = 0;
    let mask = 0;
    actions.forEach((el, i) => {
      const { column, menuOrder } = placement[i];
      if (column === null) overflow++;
      else mask |= 1 << column;
      if (mode === 'inline') {
        mark(el, 'data-row-slot-hidden', column === null);
        el.style.gridColumn = column === null ? '' : String(column);
        mark(el, 'data-row-slot-col', column !== null);
      } else {
        mark(el, 'data-row-slot-hidden', column !== null);
        mark(el, 'data-row-slot-item', column === null);
        // دکمهٔ فقط‌نماد در منو عنوانش را (از aria-label) کنار نماد نشان می‌دهد
        mark(el, 'data-row-slot-text', column === null && !el.querySelector(':scope > span') && !!el.getAttribute('aria-label'));
        el.style.order = column === null ? String(menuOrder) : '';
      }
    });
    if (mode === 'menu') {
      leaves.forEach(el => mark(el, 'data-row-slot-hidden', true));
      return;
    }
    leaves.forEach(el => {
      el.style.gridColumn = String(LEAF_COLUMN);
      mark(el, 'data-row-slot-col', true);
    });
    if (overflow > 0) mask |= 1 << ROW_ACTION_MORE_COLUMN;
    this.zone.run(() => {
      this.overflowCount.set(overflow);
      this.ownMask.set(mask);
      if (this.layout && this.alignColumns()) this.layout.set(this.layoutId, device, mask);
      if (overflow === 0 && this.open()) this.close(false);
    });
  }

  toggle(event: MouseEvent): void {
    event.stopPropagation();
    if (this.open()) {
      this.close(true);
      return;
    }
    this.place();
    this.open.set(true);
    if (!this.menuRendered()) this.menuRendered.set(true);
    // منو پس از ساخته شدن (همین چرخه) چیده و در لایهٔ رویی مرورگر نشان داده می‌شود
    setTimeout(() => this.show(), 0);
  }

  /**
   * جای منو: زیر «...»، لبهٔ راستش هم‌راستای دکمه (راست‌به‌چپ). اگر پایین جا نیست، بالای دکمه.
   * جدول ممکن است zoom داشته باشد و منو هم همان zoom را می‌گیرد؛ پس مختصات بر zoom تقسیم می‌شود. zoom از خودِ
   * قاب ردیف خوانده می‌شود، نه از دکمه، چون دکمه هنگام کلیک active:scale-95 دارد.
   */
  private place(): void {
    const btn = this.moreRef()?.nativeElement;
    const grid = this.gridRef().nativeElement;
    const rect = btn?.getBoundingClientRect();
    const gridRect = grid.getBoundingClientRect();
    if (!btn || !rect || rect.width <= 0 || typeof window === 'undefined') {
      this.menuTop.set(null);
      this.menuBottom.set(null);
      this.menuRight.set(null);
      return;
    }
    const zoom = grid.offsetWidth > 0 ? gridRect.width / grid.offsetWidth : 1;
    const z = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
    const gap = 4;
    const edge = 8;
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const round = (v: number) => Math.round((v / z) * 100) / 100;
    const below = vh - rect.bottom - gap - edge;
    const above = rect.top - gap - edge;
    const guessH = (this.overflowCount() * 44 + 12) * z;
    if (guessH > below && above > below) {
      this.menuTop.set(null);
      this.menuBottom.set(round(vh - rect.top + gap));
    } else {
      this.menuTop.set(round(rect.bottom + gap));
      this.menuBottom.set(null);
    }
    this.menuRight.set(round(Math.max(edge, vw - rect.right)));
  }

  private show(): void {
    const menu = this.menuRef()?.nativeElement;
    if (!menu || !this.open()) return;
    if (!this.menuObserver) {
      this.arrange(menu, 'menu');
      this.menuObserver = this.observe(menu, () => this.arrange(menu, 'menu'));
    }
    try {
      (menu as HTMLElement & { showPopover?: () => void }).showPopover?.();
    } catch {
      /* already shown */
    }
    this.keepInViewport(menu);
    this.listen();
    this.menuItems()[0]?.focus({ preventScroll: true });
  }

  /** پس از نمایش، اندازهٔ واقعی منو را می‌سنجد و اگر از لبهٔ صفحه بیرون زده، آن را تو می‌کشد */
  private keepInViewport(menu: HTMLElement): void {
    if (typeof window === 'undefined') return;
    const r = menu.getBoundingClientRect();
    if (r.width <= 0) return;
    const z = menu.offsetWidth > 0 ? r.width / menu.offsetWidth : 1;
    const edge = 8;
    const vw = window.innerWidth || 1024;
    const right = this.menuRight();
    let next: number | null = null;
    if (right !== null && r.left < edge) {
      next = Math.max(0, Math.round((right - (edge - r.left) / z) * 100) / 100);
    } else if (right !== null && r.right > vw - edge) {
      next = Math.round((right + (r.right - (vw - edge)) / z) * 100) / 100;
    }
    if (next === null) return;
    // همان لحظه روی عنصر هم نوشته می‌شود تا منو حتی یک قاب بیرون صفحه دیده نشود
    menu.style.right = `${next}px`;
    this.menuRight.set(next);
  }

  private menuItems(): HTMLElement[] {
    const menu = this.menuRef()?.nativeElement;
    if (!menu) return [];
    return (Array.from(menu.querySelectorAll<HTMLElement>('[data-row-slot-item]')) as HTMLElement[])
      .filter(el => !(el as HTMLButtonElement).disabled)
      .sort((a, b) => Number(a.style.order || 0) - Number(b.style.order || 0));
  }

  onMenuKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close(true);
      return;
    }
    const items = this.menuItems();
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = (idx + 1) % items.length;
    else if (event.key === 'ArrowUp') next = (idx - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    if (next < 0) return;
    event.preventDefault();
    items[next].focus();
  }

  /** Tab از آخرین گزینه یا رفتن فوکوس به جای دیگر منو را می‌بندد (مثل کلیک بیرون) */
  onMenuFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget as Node | null;
    if (!next) return;
    const menu = this.menuRef()?.nativeElement;
    const more = this.moreRef()?.nativeElement;
    if ((menu && menu.contains(next)) || (more && more.contains(next))) return;
    this.close(false);
  }

  close(returnFocus: boolean): void {
    if (!this.open()) return;
    this.open.set(false);
    const menu = this.menuRef()?.nativeElement;
    try {
      (menu as (HTMLElement & { hidePopover?: () => void }) | undefined)?.hidePopover?.();
    } catch {
      /* already hidden */
    }
    this.unlisten();
    if (returnFocus) this.moreRef()?.nativeElement.focus({ preventScroll: true });
  }

  private listening = false;

  private readonly onDocClick = (ev: Event): void => {
    const t = ev.target as Node | null;
    const menu = this.menuRef()?.nativeElement;
    const more = this.moreRef()?.nativeElement;
    if (t && more && more.contains(t)) return;
    if (t && menu && menu.contains(t)) {
      // کلیک روی کاری از منو: منو بسته می‌شود، مگر آن کار خودش زیرمنو باز کند (مثل «چاپ کدام سند»؛
      // دکمهٔ سند واریز پس از بار شدن فهرست شاید زیرمنو باز کند و با data-row-slots-keep-open خبر می‌دهد)
      const btn = (t as Element).closest?.('button, a[href]');
      if (
        btn && btn.closest('[data-row-slot-item]') === btn
        && !btn.hasAttribute('aria-haspopup') && !btn.hasAttribute('data-row-slots-keep-open')
      ) {
        this.zone.run(() => this.close(false));
      }
      return;
    }
    this.zone.run(() => this.close(false));
  };

  private readonly onViewportChange = (ev: Event): void => {
    const t = ev.target as Node | null;
    const menu = this.menuRef()?.nativeElement;
    if (t && menu && t instanceof Node && menu.contains(t)) return;
    this.zone.run(() => this.close(false));
  };

  private readonly onEscape = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') this.zone.run(() => this.close(true));
  };

  private listen(): void {
    if (this.listening || typeof document === 'undefined') return;
    this.listening = true;
    document.addEventListener('click', this.onDocClick, true);
    document.addEventListener('keydown', this.onEscape);
    window.addEventListener('scroll', this.onViewportChange, true);
    window.addEventListener('resize', this.onViewportChange);
  }

  private unlisten(): void {
    if (!this.listening || typeof document === 'undefined') return;
    this.listening = false;
    document.removeEventListener('click', this.onDocClick, true);
    document.removeEventListener('keydown', this.onEscape);
    window.removeEventListener('scroll', this.onViewportChange, true);
    window.removeEventListener('resize', this.onViewportChange);
  }
}

function mark(el: HTMLElement, attr: string, on: boolean): void {
  if (on) {
    if (!el.hasAttribute(attr)) el.setAttribute(attr, '');
  } else if (el.hasAttribute(attr)) {
    el.removeAttribute(attr);
  }
}

/** پنهان‌شده با نشانه‌گذاری خود قالب (نه با این کامپوننت) */
function isHiddenByMarkup(el: HTMLElement): boolean {
  return el.hidden === true || el.classList.contains('hidden');
}
