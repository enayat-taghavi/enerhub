// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';

import { NotificationCenterComponent, NotificationItem, isInAppUrl } from './notification-center.component';
import { ModuleRegistryService } from '../../../core/modules/module-registry.service';
import { AuthService } from '../../../core/auth/auth.service';
import { WebSocketService } from '../../../core/http/websocket.service';
import { CommunicationService } from '../../../core/services/communication.service';
import { ActiveCompanyService } from '../../../core/services/active-company.service';
import { NotificationHandler } from '../../../core/modules/module-contract';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

// Handlers of two fake modules. The handlers of the real modules are pinned in
// cross-module-specs/notification-handlers.characterization.spec.ts
const ALPHA_HANDLERS: NotificationHandler[] = [
  {
    canHandle: item => item.target_model === 'FakeDoc',
    navigate: ctx => {
      ctx.router.navigate(['/app/alpha/docs'], {
        queryParams: { id: ctx.item.target_id, approver: ctx.userPerms.includes('can_approve_alpha'), superuser: ctx.isSuperuser }
      });
    }
  },
  { canHandle: item => item.target_model === 'FakeDoc', navigate: ctx => { ctx.router.navigate(['/app/alpha/never']); } },
];
const BETA_HANDLERS: NotificationHandler[] = [
  {
    canHandle: item => item.notification_type === 'fake_request',
    navigate: ctx => {
      ctx.router.navigate(['/app/beta/requests'], {
        queryParams: { superuser: ctx.isSuperuser, aliases: ctx.permissionAliases?.('no_such_capability').length }
      });
    }
  },
];

describe('NotificationCenterComponent DOM & Browser Unit Test (Type 1 Vitest + JSDOM)', () => {
  let fixture: ComponentFixture<NotificationCenterComponent>;
  let component: NotificationCenterComponent;

  let mockHttp: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
  let mockRouter: { navigate: ReturnType<typeof vi.fn>; navigateByUrl: ReturnType<typeof vi.fn> };
  let mockAuth: { user: ReturnType<typeof vi.fn> };
  let mockWs: { notifications$: Subject<any>; resume$: Subject<void>; liveRefresh$: () => Subject<void> };
  let mockRegistry: { getExtensions: ReturnType<typeof vi.fn> };
  let mockCommService: { isChatDrawerOpen: { set: ReturnType<typeof vi.fn> } };

  let currentUnreadCount: number;
  let currentNotifications: NotificationItem[];

  beforeAll(() => {
    let localStore: Record<string, string> = {};
    const mockLocalStorage = {
      getItem: (key: string) => localStore[key] || null,
      setItem: (key: string, val: string) => { localStore[key] = String(val); },
      removeItem: (key: string) => { delete localStore[key]; },
      clear: () => { localStore = {}; }
    };
    Object.defineProperty(window, 'localStorage', {
      value: mockLocalStorage,
      writable: true,
      configurable: true
    });
  });

  beforeEach(async () => {
    currentUnreadCount = 0;
    currentNotifications = [];

    mockHttp = {
      get: vi.fn().mockImplementation((url: string) => {
        if (url.includes('/notifications/unread-count/')) {
          return of({ unread_count: currentUnreadCount });
        }
        if (url.includes('/notifications/')) {
          return of(currentNotifications);
        }
        return of({});
      }),
      post: vi.fn().mockReturnValue(of({}))
    };

    mockRouter = {
      navigate: vi.fn(),
      navigateByUrl: vi.fn()
    };

    mockAuth = {
      user: vi.fn().mockReturnValue({ permissions: [], is_superuser: false })
    };

    const resume$ = new Subject<void>();
    mockWs = {
      notifications$: new Subject<any>(),
      resume$,
      liveRefresh$: () => resume$
    };

    mockCommService = {
      isChatDrawerOpen: {
        set: vi.fn()
      }
    };

    mockRegistry = {
      getExtensions: vi.fn().mockImplementation((point: string) => {
        if (point === 'notificationHandlers') {
          return [
            { module: { code: 'alpha' } as any, moduleCode: 'alpha', extension: ALPHA_HANDLERS },
            { module: { code: 'beta' } as any, moduleCode: 'beta', extension: BETA_HANDLERS },
          ];
        }
        return [];
      })
    };

    await TestBed.configureTestingModule({
      imports: [NotificationCenterComponent],
      providers: [
        { provide: HttpClient, useValue: mockHttp },
        { provide: Router, useValue: mockRouter },
        { provide: AuthService, useValue: mockAuth },
        { provide: WebSocketService, useValue: mockWs },
        { provide: ModuleRegistryService, useValue: mockRegistry },
        { provide: CommunicationService, useValue: mockCommService }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(NotificationCenterComponent);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    try {
      localStorage.clear();
    } catch {}
    vi.useRealTimers();
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  function openPanel(): void {
    const triggerBtn = fixture.nativeElement.querySelector('button[aria-label="مرکز اعلان‌های سامانه"]') as HTMLButtonElement;
    triggerBtn.click();
    fixture.detectChanges();
  }

  function getNotificationRow(title: string): HTMLElement {
    const rows = fixture.nativeElement.querySelectorAll('.max-h-80 > div.cursor-pointer') as NodeListOf<HTMLElement>;
    const match = Array.from(rows).find(r => r.textContent?.includes(title));
    if (!match) {
      throw new Error(`Notification element with title "${title}" not found in DOM`);
    }
    return match;
  }

  it('a) The list renders one row per notification and the unread badge shows the unread count', () => {
    currentUnreadCount = 2;
    currentNotifications = [
      {
        id: 101,
        title: 'اعلان اول',
        message: 'پیام تست ۱',
        notification_type: 'info',
        target_model: null,
        target_id: null,
        is_read: false,
        created_at: '2026-10-16T10:00:00Z'
      },
      {
        id: 102,
        title: 'اعلان دوم',
        message: 'پیام تست ۲',
        notification_type: 'info',
        target_model: null,
        target_id: null,
        is_read: false,
        created_at: '2026-10-16T10:00:00Z'
      },
      {
        id: 103,
        title: 'اعلان سوم',
        message: 'پیام تست ۳',
        notification_type: 'info',
        target_model: null,
        target_id: null,
        is_read: true,
        created_at: '2026-10-16T10:00:00Z'
      }
    ];

    fixture.detectChanges();

    const badge = fixture.nativeElement.querySelector('button[aria-label="مرکز اعلان‌های سامانه"] span');
    expect(badge).toBeTruthy();
    expect(badge.textContent.trim()).toBe('2');

    openPanel();

    const rows = fixture.nativeElement.querySelectorAll('.max-h-80 > div.cursor-pointer');
    expect(rows.length).toBe(3);
    expect(rows[0].textContent).toContain('اعلان اول');
    expect(rows[0].textContent).toContain('پیام تست ۱');
    expect(rows[1].textContent).toContain('اعلان دوم');
    expect(rows[1].textContent).toContain('پیام تست ۲');
    expect(rows[2].textContent).toContain('اعلان سوم');
    expect(rows[2].textContent).toContain('پیام تست ۳');
  });

  it('b) A click goes to the first module handler that can handle the item, with the user permissions in its context', () => {
    mockAuth.user.mockReturnValue({ permissions: ['can_approve_alpha'], is_superuser: false });

    const docItem: NotificationItem = {
      id: 201,
      title: 'fake doc notice',
      message: 'a document waits for approval',
      notification_type: 'workflow',
      target_model: 'FakeDoc',
      target_id: '12',
      is_read: false,
      created_at: '2026-10-16T10:00:00Z'
    };
    currentUnreadCount = 1;
    currentNotifications = [docItem];

    fixture.detectChanges();
    openPanel();

    getNotificationRow('fake doc notice').click();
    fixture.detectChanges();

    // the second handler also matches FakeDoc but must not run
    expect(mockRouter.navigate).toHaveBeenCalledTimes(1);
    expect(mockRouter.navigate).toHaveBeenCalledWith(
      ['/app/alpha/docs'],
      { queryParams: { id: '12', approver: true, superuser: false } }
    );
  });

  it('c) A handler of a second module is reached when no earlier handler matches; the context carries the alias resolver', () => {
    mockAuth.user.mockReturnValue({ permissions: [], is_superuser: true });

    const requestItem: NotificationItem = {
      id: 301,
      title: 'fake request notice',
      message: 'a change request was filed',
      notification_type: 'fake_request',
      target_model: null,
      target_id: null,
      is_read: false,
      created_at: '2026-10-16T10:00:00Z'
    };
    currentUnreadCount = 1;
    currentNotifications = [requestItem];

    fixture.detectChanges();
    openPanel();

    getNotificationRow('fake request notice').click();
    fixture.detectChanges();

    expect(mockRouter.navigate).toHaveBeenCalledTimes(1);
    expect(mockRouter.navigate).toHaveBeenCalledWith(
      ['/app/beta/requests'],
      { queryParams: { superuser: true, aliases: 0 } }
    );
  });

  it('e) An item with url calls Router.navigateByUrl with that url and no handler navigation', () => {
    mockAuth.user.mockReturnValue({
      permissions: ['perm_approve_personnel_supervisor'],
      is_superuser: false
    });

    const urlItem: NotificationItem = {
      id: 501,
      title: 'لینک مستقیم سامانه',
      message: 'هدایت به مرکز عملیات و پدافند',
      notification_type: 'system',
      target_model: 'PersonnelProfile',
      target_id: '88',
      url: '/app/operations/cockpit',
      is_read: false,
      created_at: '2026-10-16T10:00:00Z'
    };
    currentUnreadCount = 1;
    currentNotifications = [urlItem];

    fixture.detectChanges();
    openPanel();

    const row = getNotificationRow('لینک مستقیم سامانه');
    row.click();
    fixture.detectChanges();

    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('/app/operations/cockpit');
    expect(mockRouter.navigate).not.toHaveBeenCalled();
  });

  it('e2) A workflow document link with ?cid= goes through ActiveCompanyService.openInCompany (switches to that company first)', () => {
    const openSpy = vi.spyOn(TestBed.inject(ActiveCompanyService), 'openInCompany').mockResolvedValue(true);
    const docItem: NotificationItem = {
      id: 502,
      title: 'صورت‌حساب برگشت خورد',
      message: 'صورت‌حساب تنخواه',
      notification_type: 'workflow',
      target_model: 'WorkflowInstance',
      target_id: '9',
      url: '/app/finance/petty-statement/20?cid=2',
      is_read: false,
      created_at: '2026-11-08T10:00:00Z'
    };
    currentUnreadCount = 1;
    currentNotifications = [docItem];

    fixture.detectChanges();
    openPanel();
    getNotificationRow('صورت‌حساب برگشت خورد').click();
    fixture.detectChanges();

    expect(openSpy).toHaveBeenCalledWith('/app/finance/petty-statement/20?cid=2');
    expect(mockRouter.navigateByUrl).not.toHaveBeenCalled();
  });

  it('f) Warehouse-only registry: clicking a PersonnelProfile item marks it read, closes the panel, calls neither navigate nor navigateByUrl, and throws nothing', () => {
    mockRegistry.getExtensions.mockImplementation(() => []);

    const profileItem: NotificationItem = {
      id: 601,
      title: 'پرونده پرسنلی فقط انبار',
      message: 'اعلان بدون ماژول حسابداری',
      notification_type: 'workflow',
      target_model: 'PersonnelProfile',
      target_id: '88',
      is_read: false,
      created_at: '2026-10-16T10:00:00Z'
    };
    currentUnreadCount = 1;
    currentNotifications = [profileItem];

    fixture.detectChanges();
    openPanel();

    const row = getNotificationRow('پرونده پرسنلی فقط انبار');
    expect(() => {
      row.click();
      fixture.detectChanges();
    }).not.toThrow();

    expect(mockRouter.navigate).not.toHaveBeenCalled();
    expect(mockRouter.navigateByUrl).not.toHaveBeenCalled();
    expect(component.isOpen()).toBe(false);
    expect(profileItem.is_read).toBe(true);
    expect(mockHttp.post).toHaveBeenCalledWith(
      expect.stringContaining('/notifications/601/mark-read/'),
      {},
      expect.any(Object)
    );
  });

  it('g) Every click marks the item read (visible read state in the DOM and the mocked mark-read HTTP call)', () => {
    const unreadItem: NotificationItem = {
      id: 701,
      title: 'اعلان نیازمند مطالعه',
      message: 'بررسی علامت‌گذاری خوانده‌شده',
      notification_type: 'info',
      target_model: null,
      target_id: null,
      is_read: false,
      created_at: '2026-10-16T10:00:00Z'
    };
    currentUnreadCount = 1;
    currentNotifications = [unreadItem];

    fixture.detectChanges();
    openPanel();

    const rowBefore = getNotificationRow('اعلان نیازمند مطالعه');
    const markBtnBefore = rowBefore.querySelector('button[title="علامت‌گذاری به عنوان خوانده‌شده"]');
    expect(markBtnBefore).toBeTruthy();

    rowBefore.click();
    fixture.detectChanges();

    expect(mockHttp.post).toHaveBeenCalledWith(
      expect.stringContaining('/notifications/701/mark-read/'),
      {},
      expect.any(Object)
    );
    expect(unreadItem.is_read).toBe(true);
    expect(component.unreadCount()).toBe(0);

    // پنل مجدداً باز می‌شود تا وضعیت خوانده‌شده در DOM بررسی گردد
    openPanel();
    const rowAfter = getNotificationRow('اعلان نیازمند مطالعه');
    const markBtnAfter = rowAfter.querySelector('button[title="علامت‌گذاری به عنوان خوانده‌شده"]');
    expect(markBtnAfter).toBeNull();
  });

  it('g2) A login alert this device may not close (403) goes back to unread', () => {
    const alert: NotificationItem = {
      id: 702, title: 'ورود از دستگاه تازه', message: 'm', notification_type: 'new_device_login',
      target_model: 'UserLoginLog', target_id: '9', is_read: false, created_at: '2026-11-18T10:00:00Z'
    };
    currentUnreadCount = 1;
    currentNotifications = [alert];
    mockHttp.post.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 403 })));
    fixture.detectChanges();
    openPanel();

    component.markAsRead(alert);

    expect(alert.is_read).toBe(false);
    expect(component.unreadCount()).toBe(1);
  });

  it('g3) Mark-all-read reloads the list and the count from the server', () => {
    fixture.detectChanges();
    mockHttp.get.mockClear();
    component.markAllAsRead();
    const urls = mockHttp.get.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(urls.some((u: string) => u.endsWith('/notifications/'))).toBe(true);
    expect(urls.some((u: string) => u.includes('/notifications/unread-count/'))).toBe(true);
  });

  it('h) Clicking a chat notification (target_model === Conversation or notification_type === chat_message) opens the chat drawer', () => {
    const chatItem: NotificationItem = {
      id: 801,
      title: 'پیام چت جدید',
      message: 'سلام، لطفاً بررسی کنید',
      notification_type: 'chat_message',
      target_model: 'Conversation',
      target_id: 'conv-123',
      is_read: false,
      created_at: '2026-10-16T10:00:00Z'
    };
    currentUnreadCount = 1;
    currentNotifications = [chatItem];

    fixture.detectChanges();
    openPanel();

    const row = getNotificationRow('پیام چت جدید');
    row.click();
    fixture.detectChanges();

    expect(mockCommService.isChatDrawerOpen.set).toHaveBeenCalledWith(true);
    expect(mockRouter.navigate).not.toHaveBeenCalled();
    expect(mockRouter.navigateByUrl).not.toHaveBeenCalled();
    expect(component.isOpen()).toBe(false);
  });

  it('h2) Clicking a chat reminder notification opens that conversation at its message (C5)', () => {
    const openConv = vi.fn();
    (mockCommService as any).openConversationFromNotification = openConv;
    const reminder = {
      id: 802,
      title: 'یادآوری پیام علی',
      message: 'متن',
      notification_type: 'chat_reminder',
      target_model: 'Conversation',
      target_id: 5,
      message_id: 9,
      is_read: false,
      created_at: '2026-10-16T10:00:00Z'
    } as unknown as NotificationItem;
    currentUnreadCount = 1;
    currentNotifications = [reminder];

    fixture.detectChanges();
    openPanel();

    getNotificationRow('یادآوری پیام علی').click();
    fixture.detectChanges();

    expect(openConv).toHaveBeenCalledWith(5, 9);
    expect(mockCommService.isChatDrawerOpen.set).toHaveBeenCalledWith(true);
    expect(component.isOpen()).toBe(false);
  });

  it('i) A titled websocket message reloads the count from the server after the debounce, not by +1', () => {
    vi.useFakeTimers();
    try {
      currentUnreadCount = 2;
      fixture.detectChanges();
      expect(component.unreadCount()).toBe(2);

      currentUnreadCount = 5;
      mockWs.notifications$.next({
        type: 'send_notification',
        type_str: 'workflow_task',
        title: 'کار تازه',
        url: '/app/my-tasks'
      });

      // Before 500 ms debounce finishes
      expect(component.unreadCount()).toBe(2);
      expect(component.hasNewPulse()).toBe(true);

      vi.advanceTimersByTime(500);

      // Reloaded from server (5), not local increment (3)
      expect(component.unreadCount()).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('j) A burst of three messages makes exactly one unread-count request', () => {
    vi.useFakeTimers();
    try {
      currentUnreadCount = 1;
      fixture.detectChanges();

      const initialCalls = mockHttp.get.mock.calls.filter((c: any[]) =>
        typeof c[0] === 'string' && c[0].includes('/notifications/unread-count/')
      ).length;

      // Burst of three messages 100 ms apart
      mockWs.notifications$.next({ title: 'پیام ۱' });
      vi.advanceTimersByTime(100);
      mockWs.notifications$.next({ title: 'پیام ۲' });
      vi.advanceTimersByTime(100);
      mockWs.notifications$.next({ title: 'پیام ۳' });

      // Advance debounce delay
      vi.advanceTimersByTime(500);

      const callsAfter = mockHttp.get.mock.calls.filter((c: any[]) =>
        typeof c[0] === 'string' && c[0].includes('/notifications/unread-count/')
      ).length;

      expect(callsAfter - initialCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('k) Open panel: a titled message also reloads the list', () => {
    vi.useFakeTimers();
    try {
      currentUnreadCount = 1;
      currentNotifications = [];
      fixture.detectChanges();

      openPanel();

      const newItem: NotificationItem = {
        id: 991,
        title: 'اعلان بارگذاری مجدد',
        message: 'متن اعلان تستی برای ریلود لیست',
        notification_type: 'info',
        target_model: null,
        target_id: null,
        is_read: false,
        created_at: '2026-10-16T10:00:00Z'
      };
      currentNotifications = [newItem];

      mockWs.notifications$.next({ title: 'پیام تازه' });
      vi.advanceTimersByTime(500);
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.textContent).toContain('اعلان بارگذاری مجدد');
      expect(el.textContent).toContain('متن اعلان تستی برای ریلود لیست');
    } finally {
      vi.useRealTimers();
    }
  });

  it('k2) Back to the app or socket reconnect: count and open list reload without a websocket message', () => {
    vi.useFakeTimers();
    try {
      currentUnreadCount = 1;
      fixture.detectChanges();
      openPanel();

      currentUnreadCount = 3;
      currentNotifications = [{
        id: 992, title: 'اعلان زمان پس‌زمینه', message: 'رسیده هنگام قطع سوکت', notification_type: 'info',
        target_model: null, target_id: null, is_read: false, created_at: '2026-11-19T10:00:00Z'
      }];
      mockWs.resume$.next();
      vi.advanceTimersByTime(500);
      fixture.detectChanges();

      expect(component.unreadCount()).toBe(3);
      expect((fixture.nativeElement as HTMLElement).textContent).toContain('اعلان زمان پس‌زمینه');
    } finally {
      vi.useRealTimers();
    }
  });

  it('k3) The refresh button reloads count and list and keeps the panel open', () => {
    currentUnreadCount = 0;
    fixture.detectChanges();
    openPanel();

    currentUnreadCount = 2;
    currentNotifications = [{
      id: 993, title: 'اعلان با نوسازی', message: 'متن', notification_type: 'info',
      target_model: null, target_id: null, is_read: false, created_at: '2026-11-19T10:00:00Z'
    }];
    const btn = fixture.nativeElement.querySelector('button[aria-label="نوسازی اعلان‌ها"]') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    btn.click();
    fixture.detectChanges();

    expect(component.unreadCount()).toBe(2);
    expect(component.isOpen()).toBe(true);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('اعلان با نوسازی');
  });

  it('l) Offline: when the server is unreachable the count and list stay and nothing throws', () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error');
    try {
      currentUnreadCount = 4;
      const initialItem: NotificationItem = {
        id: 404,
        title: 'اعلان پایدار آفلاین',
        message: 'اطلاعات در زمان قطعی سرور حفظ می‌شود',
        notification_type: 'info',
        target_model: null,
        target_id: null,
        is_read: false,
        created_at: '2026-10-16T10:00:00Z'
      };
      currentNotifications = [initialItem];
      fixture.detectChanges();
      openPanel();

      expect(component.unreadCount()).toBe(4);
      expect(component.notifications().length).toBe(1);

      mockHttp.get.mockImplementation(() => throwError(() => new HttpErrorResponse({ status: 0 })));

      expect(() => {
        mockWs.notifications$.next({ title: 'پیام در حالت آفلاین' });
        vi.advanceTimersByTime(500);
        fixture.detectChanges();
      }).not.toThrow();

      expect(component.unreadCount()).toBe(4);
      expect(component.notifications().length).toBe(1);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('m) Click with an in-app url navigates; an external url does not', () => {
    mockRegistry.getExtensions.mockReturnValue([]);

    const inAppItem: NotificationItem = {
      id: 901,
      title: 'پیوند درون‌برنامه',
      message: 'هدایت به کارتابل',
      notification_type: 'info',
      target_model: null,
      target_id: null,
      url: '/app/my-tasks',
      is_read: false,
      created_at: '2026-10-16T10:00:00Z'
    };

    const externalItem: NotificationItem = {
      id: 902,
      title: 'پیوند بیرونی فیشینگ',
      message: 'تلاش برای هدایت به بیرون',
      notification_type: 'info',
      target_model: null,
      target_id: null,
      url: 'https://evil.example/x',
      is_read: false,
      created_at: '2026-10-16T10:00:00Z'
    };

    currentUnreadCount = 2;
    currentNotifications = [inAppItem, externalItem];
    fixture.detectChanges();
    openPanel();

    // 1. Click inAppItem
    const inAppRow = getNotificationRow('پیوند درون‌برنامه');
    inAppRow.click();
    fixture.detectChanges();

    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('/app/my-tasks');
    expect(inAppItem.is_read).toBe(true);
    expect(mockHttp.post).toHaveBeenCalledWith(
      expect.stringContaining('/notifications/901/mark-read/'),
      {},
      expect.any(Object)
    );

    // 2. Re-open panel and click externalItem
    openPanel();
    const externalRow = getNotificationRow('پیوند بیرونی فیشینگ');
    externalRow.click();
    fixture.detectChanges();

    expect(mockRouter.navigateByUrl).not.toHaveBeenCalledWith('https://evil.example/x');
    expect(externalItem.is_read).toBe(true);
    expect(mockHttp.post).toHaveBeenCalledWith(
      expect.stringContaining('/notifications/902/mark-read/'),
      {},
      expect.any(Object)
    );
  });

  it('n) 360px and accessibility', () => {
    const unreadItem: NotificationItem = {
      id: 911,
      title: 'اعلان تستی دسترس‌پذیری',
      message: 'بررسی کلاس‌ها و نشان‌ها',
      notification_type: 'info',
      target_model: null,
      target_id: null,
      is_read: false,
      created_at: '2026-10-16T10:00:00Z'
    };
    currentUnreadCount = 1;
    currentNotifications = [unreadItem];
    fixture.detectChanges();

    const bellBtn = fixture.nativeElement.querySelector('button[aria-label="مرکز اعلان‌های سامانه"]') as HTMLButtonElement;
    expect(bellBtn).toBeTruthy();
    expect(bellBtn.classList.contains('w-10')).toBe(true);
    expect(bellBtn.classList.contains('h-10')).toBe(true);
    expect(bellBtn.getAttribute('aria-label')).toBe('مرکز اعلان‌های سامانه');
    expect(bellBtn.getAttribute('title')).toBe('مرکز اعلان‌های سامانه');

    openPanel();

    const panel = fixture.nativeElement.querySelector('#notification-center-panel') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.classList.contains('fixed')).toBe(true);
    expect(panel.classList.contains('inset-x-2')).toBe(true);
    expect(panel.classList.contains('sm:w-96')).toBe(true);
    expect(panel.classList.contains('w-80')).toBe(false);
    expect(panel.classList.contains('sm:right-0')).toBe(true);
    expect(panel.classList.contains('sm:left-auto')).toBe(true);
    expect(panel.classList.contains('sm:left-0')).toBe(false);

    const markReadBtn = fixture.nativeElement.querySelector('.notification-item button') as HTMLButtonElement;
    expect(markReadBtn).toBeTruthy();
    expect(markReadBtn.classList.contains('w-10')).toBe(true);
    expect(markReadBtn.classList.contains('h-10')).toBe(true);
    const markReadAriaLabel = markReadBtn.getAttribute('aria-label');
    expect(markReadAriaLabel).toBeTruthy();
    expect(markReadAriaLabel?.trim().length).toBeGreaterThan(0);

    const items = fixture.nativeElement.querySelectorAll('.notification-item') as NodeListOf<HTMLElement>;
    expect(items.length).toBeGreaterThan(0);
    items.forEach((item: HTMLElement) => {
      expect(item.getAttribute('role')).toBe('button');
      expect(item.getAttribute('tabindex')).toBe('0');
    });
  });

  it('o) isInAppUrl', () => {
    expect(isInAppUrl('/app/x')).toBe(true);
    expect(isInAppUrl('/app/finance/employee-fleet')).toBe(true);

    expect(isInAppUrl('//evil.example/app/')).toBe(false);
    expect(isInAppUrl('https://a.b/app/x')).toBe(false);
    expect(isInAppUrl('/admin')).toBe(false);
    expect(isInAppUrl('')).toBe(false);
    expect(isInAppUrl(null)).toBe(false);
    expect(isInAppUrl(undefined)).toBe(false);
    expect(isInAppUrl(42)).toBe(false);
  });
});
