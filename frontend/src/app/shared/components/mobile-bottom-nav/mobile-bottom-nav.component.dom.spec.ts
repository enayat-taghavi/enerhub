// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal, WritableSignal } from '@angular/core';
import { MobileBottomNavComponent, MobileBottomNavItem, LAUNCHER_ITEM } from './mobile-bottom-nav.component';
import { CommunicationService } from '../../../core/services/communication.service';
import { NavigationEnd, Router } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { WorkflowTasksService } from '../../../core/services/workflow-tasks.service';
import { ToastService } from '../toast/toast.component';
import { MobileNavService } from './mobile-nav.service';
import { MOBILE_MORE_LONG_PRESS_MS } from './mobile-more-sheet.component';

// jsdom here has no usable localStorage: a small in-memory one
if (typeof (globalThis as any).localStorage?.clear !== 'function') {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
}

interface MockCommService {
  isChatAvailable: WritableSignal<boolean>;
  isChatDrawerOpen: WritableSignal<boolean>;
  totalUnreadCount: WritableSignal<number>;
  hasNewIncomingPulse: WritableSignal<boolean>;
  hasActiveConversation: WritableSignal<boolean>;
  toggleChatDrawer: ReturnType<typeof vi.fn>;
}

describe('MobileBottomNavComponent (DOM specs)', () => {
  let fixture: ComponentFixture<MobileBottomNavComponent>;
  let component: MobileBottomNavComponent;
  let mockComm: MockCommService;
  let taskCount: WritableSignal<number>;
  let toastShow: ReturnType<typeof vi.fn>;

  const sampleItems: MobileBottomNavItem[] = [
    { id: 'item1', label: 'کالاها', title: 'فهرست کالاهای انبار', icon: 'package', active: false },
    { id: 'item2', label: 'انبارها', title: 'فهرست انبارهای فعال', icon: 'grid', active: false },
    { id: 'item3', label: 'کاربران', title: 'مدیریت کاربران و دسترسی‌ها', icon: 'users', active: false },
  ];

  beforeEach(async () => {
    localStorage.clear();
    taskCount = signal(0);
    toastShow = vi.fn();
    mockComm = {
      isChatAvailable: signal(true),
      isChatDrawerOpen: signal(false),
      totalUnreadCount: signal(0),
      hasNewIncomingPulse: signal(false),
      hasActiveConversation: signal(false),
      toggleChatDrawer: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [MobileBottomNavComponent],
      providers: [
        { provide: CommunicationService, useValue: mockComm },
        { provide: WorkflowTasksService, useValue: { count: taskCount } },
        { provide: AuthService, useValue: { user: signal({ id: 7 }) } },
        { provide: ToastService, useValue: { show: toastShow } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(MobileBottomNavComponent);
    component = fixture.componentInstance;
  });

  it('1. chat available + 3 items: tab order is my work, chat, items 1 and 2, more; item 3 is absent and there is no notifications tab', () => {
    mockComm.isChatAvailable.set(true);
    fixture.componentRef.setInput('items', sampleItems);
    fixture.detectChanges();

    const buttons = Array.from(fixture.nativeElement.querySelectorAll('nav[data-testid="mobile-bottom-nav"] button')) as HTMLElement[];
    const testIds = buttons.map(b => b.getAttribute('data-testid'));
    expect(testIds).toEqual([
      'bottom-nav-work',
      'bottom-nav-chat',
      'bottom-nav-item-item1',
      'bottom-nav-item-item2',
      'bottom-nav-more',
    ]);
    expect(fixture.nativeElement.querySelector('[data-testid="bottom-nav-notifications"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="bottom-nav-item-item3"]')).toBeNull();
  });

  it('2. chat unavailable: my work, 3 item tabs, more; no chat tab', () => {
    mockComm.isChatAvailable.set(false);
    fixture.componentRef.setInput('items', sampleItems);
    fixture.detectChanges();

    const buttons = Array.from(fixture.nativeElement.querySelectorAll('nav[data-testid="mobile-bottom-nav"] button')) as HTMLElement[];
    const testIds = buttons.map(b => b.getAttribute('data-testid'));
    expect(testIds).toEqual([
      'bottom-nav-work',
      'bottom-nav-item-item1',
      'bottom-nav-item-item2',
      'bottom-nav-item-item3',
      'bottom-nav-more',
    ]);
    expect(fixture.nativeElement.querySelector('[data-testid="bottom-nav-chat"]')).toBeNull();
  });

  it('3. hasActiveConversation true: no element [data-testid="mobile-bottom-nav"]', () => {
    mockComm.hasActiveConversation.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="mobile-bottom-nav"]')).toBeNull();
  });

  it('3b. chat drawer open on the conversation list (no active conversation): the bar stays visible and the chat tab is expanded', () => {
    mockComm.hasActiveConversation.set(false);
    mockComm.isChatDrawerOpen.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="mobile-bottom-nav"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="bottom-nav-chat"]').getAttribute('aria-expanded')).toBe('true');
  });

  it('4. clicking the chat tab calls toggleChatDrawer once and emits overlayOpen', () => {
    mockComm.isChatAvailable.set(true);
    mockComm.hasActiveConversation.set(false);
    fixture.componentRef.setInput('items', sampleItems);
    fixture.detectChanges();

    let overlayOpened = false;
    component.overlayOpen.subscribe(() => {
      overlayOpened = true;
    });

    const chatBtn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-chat"]') as HTMLButtonElement;
    expect(chatBtn).not.toBeNull();
    chatBtn.click();

    expect(mockComm.toggleChatDrawer).toHaveBeenCalledTimes(1);
    expect(overlayOpened).toBe(true);
  });

  it('5. with the chat drawer open on the list, tapping my work closes the drawer first and navigates to /app/tasks', () => {
    const nav = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    mockComm.isChatAvailable.set(true);
    mockComm.isChatDrawerOpen.set(true);
    fixture.componentRef.setInput('items', sampleItems);
    fixture.detectChanges();

    (fixture.nativeElement.querySelector('[data-testid="bottom-nav-work"]') as HTMLButtonElement).click();

    expect(mockComm.toggleChatDrawer).toHaveBeenCalledTimes(1);
    expect(nav).toHaveBeenCalledWith('/app/tasks');
  });

  it('6. clicking an item tab emits itemSelect with the item id; clicking more opens the more sheet', () => {
    mockComm.isChatAvailable.set(true);
    mockComm.hasActiveConversation.set(false);
    fixture.componentRef.setInput('items', sampleItems);
    fixture.detectChanges();

    let selectedId: string | null = null;
    component.itemSelect.subscribe(id => {
      selectedId = id;
    });

    const item1Btn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-item-item1"]') as HTMLButtonElement;
    item1Btn.click();
    expect(selectedId).toBe('item1');

    const moreBtn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-more"]') as HTMLButtonElement;
    moreBtn.click();
    fixture.detectChanges();
    expect(component.sheetOpen()).toBe(true);
    expect(moreBtn.getAttribute('aria-expanded')).toBe('true');
    expect(fixture.nativeElement.querySelector('[data-testid="mobile-more-sheet"]')).not.toBeNull();
  });

  it('7. the active item tab has aria-current="page"; the more dot is shown when no item is active and hidden when one is active', () => {
    mockComm.isChatAvailable.set(true);
    mockComm.hasActiveConversation.set(false);

    // Case A: one item is active -> aria-current="page" and more dot hidden
    const itemsWithActive: MobileBottomNavItem[] = [
      { id: 'item1', label: 'کالاها', title: 'فهرست کالاها', icon: 'package', active: true },
      { id: 'item2', label: 'انبارها', title: 'فهرست انبارها', icon: 'grid', active: false },
    ];
    fixture.componentRef.setInput('items', itemsWithActive);
    fixture.detectChanges();

    const item1Btn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-item-item1"]') as HTMLButtonElement;
    expect(item1Btn.getAttribute('aria-current')).toBe('page');
    expect(fixture.nativeElement.querySelector('[data-testid="bottom-nav-work"]').getAttribute('aria-current')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="bottom-nav-more-dot"]')).toBeNull();

    // Case B: no item is active -> more dot is visible
    const itemsNoneActive: MobileBottomNavItem[] = [
      { id: 'item1', label: 'کالاها', title: 'فهرست کالاها', icon: 'package', active: false },
      { id: 'item2', label: 'انبارها', title: 'فهرست انبارها', icon: 'grid', active: false },
    ];
    fixture.componentRef.setInput('items', itemsNoneActive);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="bottom-nav-more-dot"]')).not.toBeNull();
  });

  it('8. labels: an item tab shows its short label as text and its full title in title and aria-label; unread count 5 shows badge text 5 on chat and 120 shows +99', () => {
    mockComm.isChatAvailable.set(true);
    mockComm.hasActiveConversation.set(false);
    mockComm.totalUnreadCount.set(5);

    const testItems: MobileBottomNavItem[] = [
      { id: 'test1', label: 'کوتاه', title: 'عنوان کامل برای عنوان و شناسه دسترس‌پذیری', icon: 'box', active: false },
    ];
    fixture.componentRef.setInput('items', testItems);
    fixture.detectChanges();

    const itemBtn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-item-test1"]') as HTMLButtonElement;
    expect(itemBtn.textContent).toContain('کوتاه');
    expect(itemBtn.getAttribute('title')).toBe('عنوان کامل برای عنوان و شناسه دسترس‌پذیری');
    expect(itemBtn.getAttribute('aria-label')).toBe('عنوان کامل برای عنوان و شناسه دسترس‌پذیری');

    const chatBtn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-chat"]') as HTMLButtonElement;
    expect(chatBtn.textContent).toContain('5');

    mockComm.totalUnreadCount.set(120);
    fixture.detectChanges();
    expect(chatBtn.textContent).toContain('+99');
  });

  describe('Mobile more sheet integration (6 items)', () => {
    const sixItems: MobileBottomNavItem[] = [
      { id: 'it1', label: 'یک', title: 'مورد یک', icon: 'package', active: false },
      { id: 'it2', label: 'دو', title: 'مورد دو', icon: 'grid', active: false },
      { id: 'it3', label: 'سه', title: 'مورد سه', icon: 'users', active: false },
      { id: 'it4', label: 'چهار', title: 'مورد چهار', icon: 'settings', active: false },
      { id: 'it5', label: 'پنج', title: 'مورد پنج', icon: 'box', active: false },
      { id: 'it6', label: 'شش', title: 'مورد شش', icon: 'activity', active: false },
    ];

    it('(1) chat available: after clicking bottom-nav-more, the sheet shows items 3 to 6 and the launcher, not items 1 and 2', () => {
      mockComm.isChatAvailable.set(true);
      fixture.componentRef.setInput('items', sixItems);
      fixture.detectChanges();

      const moreBtn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-more"]') as HTMLButtonElement;
      expect(moreBtn).not.toBeNull();
      moreBtn.click();
      fixture.detectChanges();

      expect(component.sheetOpen()).toBe(true);
      const sheet = fixture.nativeElement.querySelector('[data-testid="mobile-more-sheet"]');
      expect(sheet).not.toBeNull();

      expect(sheet.querySelector('[data-testid="mobile-more-item-it1"]')).toBeNull();
      expect(sheet.querySelector('[data-testid="mobile-more-item-it2"]')).toBeNull();
      expect(sheet.querySelector('[data-testid="mobile-more-item-it3"]')).not.toBeNull();
      expect(sheet.querySelector('[data-testid="mobile-more-item-it4"]')).not.toBeNull();
      expect(sheet.querySelector('[data-testid="mobile-more-item-it5"]')).not.toBeNull();
      expect(sheet.querySelector('[data-testid="mobile-more-item-it6"]')).not.toBeNull();
      expect(sheet.querySelector('[data-testid="mobile-more-item-__launcher"]')).not.toBeNull();
    });

    it('(2) chat not available: the sheet shows items 4 to 6 and the launcher', () => {
      mockComm.isChatAvailable.set(false);
      fixture.componentRef.setInput('items', sixItems);
      fixture.detectChanges();

      const moreBtn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-more"]') as HTMLButtonElement;
      expect(moreBtn).not.toBeNull();
      moreBtn.click();
      fixture.detectChanges();

      expect(component.sheetOpen()).toBe(true);
      const sheet = fixture.nativeElement.querySelector('[data-testid="mobile-more-sheet"]');
      expect(sheet).not.toBeNull();

      expect(sheet.querySelector('[data-testid="mobile-more-item-it1"]')).toBeNull();
      expect(sheet.querySelector('[data-testid="mobile-more-item-it2"]')).toBeNull();
      expect(sheet.querySelector('[data-testid="mobile-more-item-it3"]')).toBeNull();
      expect(sheet.querySelector('[data-testid="mobile-more-item-it4"]')).not.toBeNull();
      expect(sheet.querySelector('[data-testid="mobile-more-item-it5"]')).not.toBeNull();
      expect(sheet.querySelector('[data-testid="mobile-more-item-it6"]')).not.toBeNull();
      expect(sheet.querySelector('[data-testid="mobile-more-item-__launcher"]')).not.toBeNull();
    });

    it('(3) clicking a sheet item emits itemSelect with its id and the sheet is gone (sheetOpen() false)', () => {
      mockComm.isChatAvailable.set(true);
      fixture.componentRef.setInput('items', sixItems);
      fixture.detectChanges();

      const moreBtn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-more"]') as HTMLButtonElement;
      moreBtn.click();
      fixture.detectChanges();
      expect(component.sheetOpen()).toBe(true);

      let selectedId: string | null = null;
      component.itemSelect.subscribe(id => {
        selectedId = id;
      });

      const sheetItem = fixture.nativeElement.querySelector('[data-testid="mobile-more-item-it3"]') as HTMLButtonElement;
      expect(sheetItem).not.toBeNull();
      sheetItem.click();
      fixture.detectChanges();

      expect(selectedId).toBe('it3');
      expect(component.sheetOpen()).toBe(false);
      expect(fixture.nativeElement.querySelector('[data-testid="mobile-more-sheet"]')).toBeNull();
    });

    it('(4) clicking bottom-nav-more emits overlayOpen; clicking it again closes the sheet', () => {
      mockComm.isChatAvailable.set(true);
      fixture.componentRef.setInput('items', sixItems);
      fixture.detectChanges();

      let overlayCount = 0;
      component.overlayOpen.subscribe(() => {
        overlayCount++;
      });

      const moreBtn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-more"]') as HTMLButtonElement;
      moreBtn.click();
      fixture.detectChanges();

      expect(overlayCount).toBe(1);
      expect(component.sheetOpen()).toBe(true);

      moreBtn.click();
      fixture.detectChanges();

      expect(component.sheetOpen()).toBe(false);
    });

    it('(5) Escape on document closes the sheet', () => {
      mockComm.isChatAvailable.set(true);
      fixture.componentRef.setInput('items', sixItems);
      fixture.detectChanges();

      const moreBtn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-more"]') as HTMLButtonElement;
      moreBtn.click();
      fixture.detectChanges();
      expect(component.sheetOpen()).toBe(true);

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      fixture.detectChanges();

      expect(component.sheetOpen()).toBe(false);
    });

    it('(6) with the sheet open, clicking bottom-nav-chat closes it', () => {
      mockComm.isChatAvailable.set(true);
      fixture.componentRef.setInput('items', sixItems);
      fixture.detectChanges();

      const moreBtn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-more"]') as HTMLButtonElement;
      moreBtn.click();
      fixture.detectChanges();
      expect(component.sheetOpen()).toBe(true);

      const chatBtn = fixture.nativeElement.querySelector('[data-testid="bottom-nav-chat"]') as HTMLButtonElement;
      expect(chatBtn).not.toBeNull();
      chatBtn.click();
      fixture.detectChanges();

      expect(component.sheetOpen()).toBe(false);
    });

    it('(7) long press on a sheet item opens its menu instead of opening it; pinning puts it on the bar, closes the sheet and survives a new bar', () => {
      vi.useFakeTimers();
      try {
        mockComm.isChatAvailable.set(true);
        fixture.componentRef.setInput('items', sixItems);
        fixture.detectChanges();
        let selectedId: string | null = null;
        component.itemSelect.subscribe(id => { selectedId = id; });

        (fixture.nativeElement.querySelector('[data-testid="bottom-nav-more"]') as HTMLButtonElement).click();
        fixture.detectChanges();
        const it4 = fixture.nativeElement.querySelector('[data-testid="mobile-more-item-it4"]') as HTMLButtonElement;
        it4.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        vi.advanceTimersByTime(MOBILE_MORE_LONG_PRESS_MS + 10);
        it4.dispatchEvent(new Event('pointerup', { bubbles: true }));
        it4.click(); // the click after a long press must not open the item
        fixture.detectChanges();

        expect(selectedId).toBeNull();
        const menu = fixture.nativeElement.querySelector('[data-testid="mobile-more-menu"]') as HTMLElement;
        expect(menu).not.toBeNull();
        (menu.querySelector('[data-testid="mobile-more-menu-pin"]') as HTMLButtonElement).click();
        fixture.detectChanges();

        expect(toastShow).toHaveBeenCalledTimes(1);
        expect(component.sheetOpen()).toBe(false);
        expect(fixture.nativeElement.querySelector('[data-testid="bottom-nav-item-it4"]')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="bottom-nav-item-it1"]')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="bottom-nav-item-it2"]')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('(8) a short tap still opens the item; moving the finger cancels the long press', () => {
      vi.useFakeTimers();
      try {
        mockComm.isChatAvailable.set(true);
        fixture.componentRef.setInput('items', sixItems);
        fixture.detectChanges();
        let selectedId: string | null = null;
        component.itemSelect.subscribe(id => { selectedId = id; });
        (fixture.nativeElement.querySelector('[data-testid="bottom-nav-more"]') as HTMLButtonElement).click();
        fixture.detectChanges();

        const it3 = fixture.nativeElement.querySelector('[data-testid="mobile-more-item-it3"]') as HTMLButtonElement;
        const down = Object.assign(new Event('pointerdown', { bubbles: true }), { clientX: 10, clientY: 10 });
        const move = Object.assign(new Event('pointermove', { bubbles: true }), { clientX: 10, clientY: 60 });
        it3.dispatchEvent(down);
        it3.dispatchEvent(move);
        vi.advanceTimersByTime(MOBILE_MORE_LONG_PRESS_MS + 10);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="mobile-more-menu"]')).toBeNull();

        it3.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        it3.dispatchEvent(new Event('pointerup', { bubbles: true }));
        it3.click();
        expect(selectedId).toBe('it3');
      } finally {
        vi.useRealTimers();
      }
    });

    it('(9) right click / context-menu key opens the menu; unpin from a fresh bar (app reopened) restores the usual item', () => {
      mockComm.isChatAvailable.set(true);
      TestBed.inject(MobileNavService).togglePin('it4', 1);
      fixture.componentRef.setInput('items', sixItems);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('[data-testid="bottom-nav-item-it4"]')).not.toBeNull();

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        imports: [MobileBottomNavComponent],
        providers: [
          { provide: CommunicationService, useValue: mockComm },
          { provide: WorkflowTasksService, useValue: { count: taskCount } },
          { provide: AuthService, useValue: { user: signal({ id: 7 }) } },
          { provide: ToastService, useValue: { show: toastShow } },
        ],
      });
      const fresh = TestBed.createComponent(MobileBottomNavComponent);
      fresh.componentRef.setInput('items', sixItems);
      fresh.detectChanges();
      expect(fresh.nativeElement.querySelector('[data-testid="bottom-nav-item-it4"]')).not.toBeNull();

      (fresh.nativeElement.querySelector('[data-testid="bottom-nav-more"]') as HTMLButtonElement).click();
      fresh.detectChanges();
      expect(fresh.nativeElement.querySelector('[data-testid="mobile-more-pinned-it4"]')).not.toBeNull();
      const it4 = fresh.nativeElement.querySelector('[data-testid="mobile-more-item-it4"]') as HTMLButtonElement;
      const ctx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      it4.dispatchEvent(ctx);
      fresh.detectChanges();
      expect(ctx.defaultPrevented).toBe(true);
      const pinBtn = fresh.nativeElement.querySelector('[data-testid="mobile-more-menu-pin"]') as HTMLButtonElement;
      expect(pinBtn.textContent).toContain('برداشتن سنجاق');
      pinBtn.click();
      fresh.detectChanges();
      expect(fresh.nativeElement.querySelector('[data-testid="bottom-nav-item-it1"]')).not.toBeNull();
      expect(fresh.nativeElement.querySelector('[data-testid="bottom-nav-item-it2"]')).not.toBeNull();
      expect(fresh.nativeElement.querySelector('[data-testid="bottom-nav-item-it4"]')).toBeNull();
    });
  });

  describe('my work tab', () => {
    it('(1) shows the open task count as a badge (+99 above 99) with the count in aria-label', () => {
      taskCount.set(3);
      fixture.componentRef.setInput('items', sampleItems);
      fixture.detectChanges();
      const work = fixture.nativeElement.querySelector('[data-testid="bottom-nav-work"]') as HTMLButtonElement;
      expect(work.textContent).toContain('3');
      expect(work.getAttribute('aria-label')).toContain('3');
      taskCount.set(150);
      fixture.detectChanges();
      expect(work.textContent).toContain('+99');
    });

    it('(2) in a shell, clicking it navigates to /app/tasks and it is not active', () => {
      const nav = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
      fixture.componentRef.setInput('items', sampleItems);
      fixture.detectChanges();
      const work = fixture.nativeElement.querySelector('[data-testid="bottom-nav-work"]') as HTMLButtonElement;
      expect(work.getAttribute('aria-current')).toBeNull();
      work.click();
      expect(nav).toHaveBeenCalledWith('/app/tasks');
    });

    it('(3) work tab is active on /app/tasks, /app/tasks/42, and legacy /app/my-tasks; tapping on /app/tasks/42 goes back to /app/tasks', () => {
      const router = TestBed.inject(Router);
      const nav = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
      fixture.componentRef.setInput('items', sampleItems);
      fixture.detectChanges();
      const work = () => fixture.nativeElement.querySelector('[data-testid="bottom-nav-work"]') as HTMLButtonElement;
      expect(work().getAttribute('aria-current')).toBeNull();

      (router.events as any).next(new NavigationEnd(1, '/app/tasks', '/app/tasks'));
      fixture.detectChanges();
      expect(work().getAttribute('aria-current')).toBe('page');
      expect(fixture.nativeElement.querySelector('[data-testid="bottom-nav-more-dot"]')).toBeNull();

      (router.events as any).next(new NavigationEnd(2, '/app/tasks/42', '/app/tasks/42'));
      fixture.detectChanges();
      expect(work().getAttribute('aria-current')).toBe('page');

      // شبیه‌سازی قرار داشتن روی زیرمسیر /app/tasks/42 هنگام زدن «کار من»
      Object.defineProperty(router, 'url', { configurable: true, get: () => '/app/tasks/42' });
      work().click();
      expect(nav).toHaveBeenCalledWith('/app/tasks');

      (router.events as any).next(new NavigationEnd(3, '/app/my-tasks', '/app/my-tasks'));
      fixture.detectChanges();
      expect(work().getAttribute('aria-current')).toBe('page');

      (router.events as any).next(new NavigationEnd(4, '/app/wh/items', '/app/wh/items'));
      fixture.detectChanges();
      expect(work().getAttribute('aria-current')).toBeNull();
    });

    it('(4) the launcher item is last in the more sheet; opening it navigates to /app/launcher and does not emit itemSelect', () => {
      const nav = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
      fixture.componentRef.setInput('items', [
        { id: 'a', label: 'الف', title: 'مورد الف', icon: 'package', active: false },
        { id: 'b', label: 'ب', title: 'مورد ب', icon: 'grid', active: false },
        { id: 'c', label: 'ج', title: 'مورد ج', icon: 'users', active: false },
        { id: 'd', label: 'د', title: 'مورد د', icon: 'box', active: false },
      ] as MobileBottomNavItem[]);
      fixture.detectChanges();
      let emitted: string | null = null;
      component.itemSelect.subscribe(id => { emitted = id; });

      (fixture.nativeElement.querySelector('[data-testid="bottom-nav-more"]') as HTMLButtonElement).click();
      fixture.detectChanges();
      const ids = (Array.from(fixture.nativeElement.querySelectorAll('[data-testid^="mobile-more-item-"]')) as HTMLElement[])
        .map(b => b.getAttribute('data-testid'));
      expect(ids[ids.length - 1]).toBe('mobile-more-item-' + LAUNCHER_ITEM.id);

      (fixture.nativeElement.querySelector('[data-testid="mobile-more-item-' + LAUNCHER_ITEM.id + '"]') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(nav).toHaveBeenCalledWith('/app/launcher');
      expect(emitted).toBeNull();
      expect(component.sheetOpen()).toBe(false);
    });

    it('(5) with the chat drawer open on the list, tapping more closes the drawer first', () => {
      mockComm.isChatAvailable.set(true);
      mockComm.isChatDrawerOpen.set(true);
      fixture.componentRef.setInput('items', sampleItems);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('[data-testid="mobile-bottom-nav"]')).not.toBeNull();

      (fixture.nativeElement.querySelector('[data-testid="bottom-nav-more"]') as HTMLButtonElement).click();
      expect(mockComm.toggleChatDrawer).toHaveBeenCalledTimes(1);
    });

    it('(6) the bar is hidden while a conversation is active', () => {
      mockComm.isChatDrawerOpen.set(true);
      mockComm.hasActiveConversation.set(true);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('[data-testid="mobile-bottom-nav"]')).toBeNull();
    });
  });
});
