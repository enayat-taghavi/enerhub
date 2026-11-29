import { Component, ElementRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NgClass } from '@angular/common';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs';
import { CommunicationService } from '../../../core/services/communication.service';
import { WorkflowTasksService } from '../../../core/services/workflow-tasks.service';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import { ACTION_ICONS, PLATFORM_ENTITY_ICONS } from '../../icons/semantic-icons';
import { ToastService } from '../toast/toast.component';
import { MobileMoreSheetComponent } from './mobile-more-sheet.component';
import { MobileNavService } from './mobile-nav.service';

/** یک گزینهٔ منوی فعال برای تب‌های پویای نوار پایین */
export interface MobileBottomNavItem {
  id: string;
  /** نام مختصر زیر آیکون (shortLabel منو) */
  label: string;
  /** نام کامل برای title و aria-label */
  title: string;
  icon: string;
  active: boolean;
  /** مسیر گزینه (گزینهٔ بیرون از منوی پوسته، مثل «برنامه‌ها»، با همین مسیر باز می‌شود) */
  url?: string;
}

/** مسیر صفحهٔ یکپارچهٔ «کارهای من / کارها» */
export const MY_TASKS_URL = '/app/tasks';
export const isMyTasksUrl = (url: string | undefined): boolean => {
  const path = (url ?? '').split(/[?#]/)[0];
  return path === '/app/tasks' || path.startsWith('/app/tasks/') || path === '/app/my-tasks';
};

/** «برنامه‌ها» از منوی کاربر: تنها گزینهٔ صفحه‌دار آن منو (جز «کارهای من» که خودش تب است)؛ ته فهرست و سنجاق‌شدنی */
export const LAUNCHER_ITEM: MobileBottomNavItem = {
  id: '__launcher', label: 'برنامه‌ها', title: 'همهٔ برنامه‌ها', icon: PLATFORM_ENTITY_ICONS.dashboard, active: false, url: '/app/launcher'
};

interface BottomTab {
  kind: 'work' | 'chat' | 'item' | 'more';
  id: string;
  label: string;
  title: string;
  ariaLabel: string;
  icon: string;
  active: boolean;
  badge: string | null;
  badgeClass: string;
  dot: boolean;
}

function badgeText(n: number): string | null {
  return n > 0 ? (n > 99 ? '+99' : String(n)) : null;
}

/**
 * نوار تب‌های پایین موبایل (فقط زیر md)، از راست: کار من، چت، دو دکمهٔ پویا و «بیشتر» (اعلان در ردیف دوم هدر است).
 * بدون دسترسی به چت، دکمهٔ پویای سوم جای آن را می‌گیرد. روی فهرست گفتگوهای چت می‌ماند و فقط داخل یک گفتگو پنهان می‌شود.
 * دکمه‌های پویا: سنجاق کاربر (تا دو)، وگرنه پراستفاده‌ترین بخش‌ها (پایدار، `MobileNavService`)، وگرنه ترتیب منو.
 * پوسته فهرست کامل گزینه‌ها را می‌دهد؛ «برنامه‌ها» (منوی کاربر) ته فهرست می‌آید تا سنجاق‌شدنی باشد.
 */
@Component({
  selector: 'app-mobile-bottom-nav',
  standalone: true,
  imports: [NgClass, SvgIconDirective, MobileMoreSheetComponent],
  host: { class: 'md:hidden shrink-0 relative z-[45]' },
  template: `
    @if (!commService.hasActiveConversation()) {
      <nav class="mobile-bottom-nav flex items-stretch pt-[3px] bg-surface border-t border-line shadow-[0_-2px_8px_rgba(15,23,42,0.06)]"
           dir="rtl" aria-label="ناوبری اصلی" data-testid="mobile-bottom-nav">
        @for (entry of tabs(); track entry.id) {
          <button type="button"
                  (click)="onTab(entry)"
                  class="tap-target flex-1 min-w-0 min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  [attr.data-testid]="'bottom-nav-' + entry.id"
                  [title]="entry.title"
                  [attr.aria-label]="entry.ariaLabel"
                  [attr.aria-current]="(entry.kind === 'item' || entry.kind === 'work') && entry.active ? 'page' : null"
                  [attr.aria-expanded]="entry.kind === 'item' || entry.kind === 'work' ? null : entry.active">
            <span class="relative flex items-center justify-center w-12 h-7 rounded-full transition-colors"
                  [ngClass]="entry.active ? 'bg-indigo-50 text-indigo-600' : 'text-fg-muted'">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" [appIcon]="entry.icon"></svg>
              @if (entry.badge) {
                <span class="absolute -top-1 end-0.5 min-w-[18px] h-[18px] px-1 rounded-full text-white text-[10px] font-black flex items-center justify-center border-2 border-surface"
                      [ngClass]="entry.badgeClass" aria-hidden="true">{{ entry.badge }}</span>
              }
              @if (entry.dot) {
                <span class="absolute top-0 end-2 w-2 h-2 rounded-full bg-indigo-500" aria-hidden="true" data-testid="bottom-nav-more-dot"></span>
              }
            </span>
            <span class="text-[10px] leading-tight truncate max-w-[68px]"
                  [ngClass]="entry.active ? 'font-black text-indigo-700' : 'font-bold text-fg-muted'">{{ entry.label }}</span>
          </button>
        }
      </nav>
    }
    @if (sheetOpen() && !commService.isChatDrawerOpen()) {
      <app-mobile-more-sheet [items]="sheetItems()" [pinnedIds]="pinnedIds()"
                             (itemSelect)="onSheetItem($event)" (pinToggle)="onPinToggle($event)" (closed)="closeSheet()" />
    }
  `
})
export class MobileBottomNavComponent {
  readonly commService = inject(CommunicationService);
  private readonly workflowTasks = inject(WorkflowTasksService);
  private readonly navService = inject(MobileNavService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);

  /** همهٔ گزینه‌های منوی فعال پوسته به ترتیب منو؛ دکمه‌های پویا از میان آن‌ها و باقی در پنل «بیشتر» */
  readonly items = input<MobileBottomNavItem[]>([]);

  readonly itemSelect = output<string>();
  /** چت یا پنل «بیشتر» باز شد؛ پوسته منوی کامل را می‌بندد */
  readonly overlayOpen = output<void>();

  /** پنل آیکونی «بیشتر» باز است */
  readonly sheetOpen = signal(false);

  /** صفحهٔ «کارهای من» باز است (تب «کار من» فعال) */
  private readonly myTasksPage = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map(e => isMyTasksUrl(e.urlAfterRedirects))
    ),
    { initialValue: isMyTasksUrl(this.router.url) }
  );

  /** تعداد دکمه‌های پویا: دو تا با چت، سه تا بدون چت */
  readonly dynamicCount = computed(() => (this.commService.isChatAvailable() ? 2 : 3));

  /** گزینه‌های مؤثر: منوی پوسته و پس از آن «برنامه‌ها» از منوی کاربر */
  private readonly effectiveItems = computed<MobileBottomNavItem[]>(() => {
    const items = this.items();
    return items.some(i => i.id === LAUNCHER_ITEM.id) ? items : [...items, LAUNCHER_ITEM];
  });
  readonly dynamicItems = computed(() => this.navService.pick(this.effectiveItems(), this.dynamicCount()));
  /** سنجاق‌هایی که واقعاً روی نوار آمده‌اند (سنجاق اضافه، مثلاً پس از روشن شدن چت، نشان داده نمی‌شود) */
  readonly pinnedIds = computed(() => this.dynamicItems().filter(i => this.navService.isPinned(i.id)).map(i => i.id));
  /** پنل «بیشتر» به ترتیب منو: گزینه‌هایی که روی نوار نیستند و سنجاق‌شده‌ها (برای برداشتن سنجاق) */
  readonly sheetItems = computed(() => {
    const onBar = new Set(this.dynamicItems().map(i => i.id));
    const pinned = new Set(this.pinnedIds());
    return this.effectiveItems().filter(i => pinned.has(i.id) || !onBar.has(i.id));
  });

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    // چت از راه دیگری (مثلاً اعلان) باز شد: پنل «بیشتر» بسته می‌شود تا پس از بستن چت دوباره پیدا نشود
    effect(() => {
      if (this.commService.isChatDrawerOpen()) untracked(() => this.sheetOpen.set(false));
    });
    // شمارش استفاده: عوض شدن گزینهٔ فعال پوسته یک بار ثبت می‌شود
    effect(() => {
      const items = this.items();
      untracked(() => this.navService.publish(items));
    });
  }

  readonly tabs = computed<BottomTab[]>(() => {
    const tabs: BottomTab[] = [];
    const chatOn = this.commService.isChatAvailable();
    const chatOpen = this.commService.isChatDrawerOpen();
    const moreOpen = this.sheetOpen() && !chatOpen;
    const overlay = chatOpen || moreOpen;
    const workActive = !overlay && this.myTasksPage();

    const w = this.workflowTasks.count();
    tabs.push({
      kind: 'work', id: 'work', label: 'کار من', title: 'کارهای من — کارهای منتظر اقدام شما',
      ariaLabel: w > 0 ? `کار من — ${w} کار منتظر اقدام شما` : 'کار من — کارهای منتظر اقدام شما',
      icon: 'clipboard-check', active: workActive, badge: badgeText(w), badgeClass: 'bg-rose-600', dot: false
    });
    if (chatOn) {
      const n = this.commService.totalUnreadCount();
      tabs.push({
        kind: 'chat', id: 'chat', label: 'چت', title: 'پیام‌رسان سازمانی',
        ariaLabel: n > 0 ? `چت — پیام‌رسان سازمانی، ${n} پیام نخوانده` : 'چت — پیام‌رسان سازمانی',
        icon: PLATFORM_ENTITY_ICONS.chat, active: chatOpen, badge: badgeText(n),
        badgeClass: this.commService.hasNewIncomingPulse() ? 'animate-bounce bg-rose-600' : 'bg-blue-600', dot: false
      });
    }
    const items = this.dynamicItems();
    for (const it of items) {
      tabs.push({
        kind: 'item', id: 'item-' + it.id, label: it.label, title: it.title, ariaLabel: it.title,
        icon: it.icon, active: !overlay && it.active, badge: null, badgeClass: '', dot: false
      });
    }
    tabs.push({
      kind: 'more', id: 'more', label: 'بیشتر', title: 'همهٔ بخش‌ها', ariaLabel: 'بیشتر — همهٔ بخش‌ها',
      icon: ACTION_ICONS.more, active: moreOpen, badge: null, badgeClass: '',
      // صفحهٔ فعلی جزو تب‌های نوار نیست: نقطه روی «بیشتر»
      dot: !overlay && !workActive && !items.some(i => i.active)
    });
    return tabs;
  });

  onTab(tab: BottomTab): void {
    switch (tab.kind) {
      case 'work': {
        this.closeChat();
        this.sheetOpen.set(false);
        const currentPath = (this.router.url ?? '').split(/[?#]/)[0];
        if (currentPath !== MY_TASKS_URL) void this.router.navigateByUrl(MY_TASKS_URL);
        break;
      }
      case 'chat':
        this.sheetOpen.set(false);
        this.overlayOpen.emit();
        this.commService.toggleChatDrawer();
        break;
      case 'item':
        this.closeChat();
        this.sheetOpen.set(false);
        this.selectItem(tab.id.slice('item-'.length));
        break;
      case 'more':
        this.closeChat();
        if (!this.sheetOpen()) this.overlayOpen.emit();
        this.sheetOpen.update(v => !v);
        break;
    }
  }

  /** بستن پنل با Escape، پس‌زمینه یا دکمهٔ بستن؛ فوکوس به «بیشتر» برمی‌گردد */
  closeSheet(): void {
    if (!this.sheetOpen()) return;
    this.sheetOpen.set(false);
    this.host.nativeElement.querySelector<HTMLButtonElement>('[data-testid="bottom-nav-more"]')?.focus();
  }

  onSheetItem(id: string): void {
    this.sheetOpen.set(false);
    this.selectItem(id);
  }

  onPinToggle(id: string): void {
    const pinned = this.navService.togglePin(id, this.dynamicCount());
    // پنل بسته می‌شود تا نتیجه روی نوار دیده شود و گزینه‌های پنل زیر انگشت جابه‌جا نشوند
    this.closeSheet();
    this.toast.show('info', pinned ? 'سنجاق شد' : 'سنجاق برداشته شد', 2500);
  }

  /** گزینهٔ منوی پوسته را پوسته باز می‌کند؛ «برنامه‌ها» (منوی کاربر) با مسیر خودش */
  private selectItem(id: string): void {
    if (id === LAUNCHER_ITEM.id) {
      void this.router.navigateByUrl(LAUNCHER_ITEM.url!);
      return;
    }
    this.itemSelect.emit(id);
  }

  /** روی فهرست گفتگوها تب دیگری زده شد: کشوی چت بسته می‌شود */
  private closeChat(): void {
    if (this.commService.isChatDrawerOpen()) this.commService.toggleChatDrawer();
  }
}
