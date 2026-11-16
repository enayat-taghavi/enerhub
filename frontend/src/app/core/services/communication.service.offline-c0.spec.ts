// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { CommunicationService, ChatMessage, chatOnlineOnlyText } from './communication.service';
import { ImageCompressorService } from './image-compressor.service';
import { ConfigApiService } from '../api/config-api.service';
import { SKIP_OFFLINE } from '../interceptors/offline.interceptor';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';
import type { ChatOutboxRow } from './chat-outbox';

if (!(globalThis as any).indexedDB) {
  (globalThis as any).indexedDB = {} as any;
}

const { outboxDbMock, mockOutboxTable, MockDexie } = vi.hoisted(() => {
  const map = new Map<string, any>();
  const table = {
    get: vi.fn(async (id: string) => map.get(id)),
    put: vi.fn(async (row: any) => {
      map.set(row.tempId, { ...row });
      return row.tempId;
    }),
    update: vi.fn(async (tempId: string, changes: any) => {
      const existing = map.get(tempId);
      if (!existing) return 0;
      map.set(tempId, { ...existing, ...changes });
      return 1;
    }),
    delete: vi.fn(async (tempId: string) => {
      map.delete(tempId);
    }),
    where: vi.fn((field: string) => ({
      equals: vi.fn((val: any) => ({
        toArray: vi.fn(async () => {
          const rows = [...map.values()].filter(r => (r as any)[field] === val);
          return rows.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
        }),
        count: vi.fn(async () => {
          return [...map.values()].filter(r => (r as any)[field] === val).length;
        }),
        delete: vi.fn(async () => {
          for (const [k, v] of [...map.entries()]) {
            if ((v as any)[field] === val) {
              map.delete(k);
            }
          }
        })
      }))
    }))
  };

  class BaseMockDexie {
    constructor(public name: string) {
      return new Proxy(this, {
        get(target, prop, receiver) {
          if (prop === 'outbox') return table;
          return Reflect.get(target, prop, receiver);
        }
      });
    }
    version() {
      return {
        stores: () => {
          (this as any).outbox = table;
          return this;
        }
      };
    }
    // offline-db (imported through the service) chains .upgrade() after .stores()
    upgrade() {
      return this;
    }
    table(name: string) {
      if (name === 'outbox') return table;
      return table;
    }
  }

  return { outboxDbMock: map, mockOutboxTable: table, MockDexie: BaseMockDexie };
});

vi.mock('dexie', () => ({
  Dexie: MockDexie,
  default: MockDexie,
}));

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('CommunicationService (offline C0)', () => {
  let service: CommunicationService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    (globalThis as any).indexedDB = {} as any;
    outboxDbMock.clear();
    mockOutboxTable.put.mockClear();
    mockOutboxTable.update.mockClear();
    mockOutboxTable.delete.mockClear();
    mockOutboxTable.where.mockClear();
    mockOutboxTable.get.mockImplementation(async (id: string) => outboxDbMock.get(id));

    TestBed.configureTestingModule({
      providers: [
        CommunicationService,
        ImageCompressorService,
        {
          provide: ConfigApiService,
          useValue: {
            getPublicConfig: () => of({ system_version: '1.0.0', system_name: 'Warehouse', chat_enabled: true })
          }
        },
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });
    service = TestBed.inject(CommunicationService);
    service.getCurrentUserId = () => 1;
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    if ('locks' in navigator) {
      delete (navigator as any).locks;
    }
    httpMock.match('/api/communications/capabilities/').forEach(r => r.flush({ can_create_group: false, chat_allowed: true }));
    httpMock.verify();
    service.disconnect();
    TestBed.resetTestingModule();
  });

  it('1. chatOnlineOnlyText returns correct text', () => {
    expect(chatOnlineOnlyText('حذف پیام')).toBe('حذف پیام نیاز به اتصال به اینترنت دارد');
  });

  it('2. with navigator.locks, sendMessage calls request once with chat-outbox:temp- and posts', async () => {
    const requestSpy = vi.fn((name: string, cb: () => any) => cb());
    Object.defineProperty(navigator, 'locks', {
      value: { request: requestSpy },
      configurable: true,
      writable: true
    });

    const p = service.sendMessage('c1', 'hi');

    expect(requestSpy).toHaveBeenCalledTimes(1);
    const lockName = requestSpy.mock.calls[0][0];
    expect(lockName.startsWith('chat-outbox:temp-')).toBe(true);

    const req = httpMock.expectOne('/api/communications/messages/');
    expect(req.request.method).toBe('POST');
    req.flush({ id: '101', conversation: 'c1', text: 'hi', sender: 1 });

    await p;
  });

  it('3. with navigator.locks storing callback, discardOutgoing before callback prevents POST', async () => {
    let storedCb: (() => any) | null = null;
    const requestSpy = vi.fn((name: string, cb: () => any) => {
      storedCb = cb;
      return new Promise<void>(resolve => {
        // Will be resolved when test completes
      });
    });
    Object.defineProperty(navigator, 'locks', {
      value: { request: requestSpy },
      configurable: true,
      writable: true
    });

    void service.sendMessage('c1', 'hi');

    expect(service.activeMessages$.value.length).toBe(1);
    const tempId = service.activeMessages$.value[0].client_temp_id!;
    expect(tempId).toBeDefined();

    service.discardOutgoing(tempId);

    expect(storedCb).toBeDefined();
    await storedCb!();

    httpMock.expectNone('/api/communications/messages/');
  });

  it('4. without navigator.locks, sendMessage posts directly', async () => {
    if ('locks' in navigator) {
      delete (navigator as any).locks;
    }

    const p = service.sendMessage('c1', 'hi');

    const req = httpMock.expectOne('/api/communications/messages/');
    expect(req.request.method).toBe('POST');
    req.flush({ id: '102', conversation: 'c1', text: 'hi', sender: 1 });

    await p;
  });

  it('5a. syncMissedMessages calls loadMessages when results has next page', async () => {
    vi.spyOn(service as any, 'loadConversations').mockResolvedValue(undefined);
    const loadMsgsSpy = vi.spyOn(service, 'loadMessages').mockResolvedValue(undefined as any);

    service.activeConversation$.next({ id: 'c1', conv_type: 'direct', title: 'تست', participants: [1, 2], is_active: true } as any);
    service.activeMessages$.next([
      { id: '10', conversation: 'c1', sender: 2, text: 'سرور قدیمی', created_at: '2026-11-01T10:00:00Z', is_me: false }
    ]);

    const p = (service as any).syncMissedMessages();

    const req = httpMock.expectOne(r => r.url === '/api/communications/messages/' && r.params.get('since_id') === '10');
    expect(req.request.method).toBe('GET');
    req.flush({
      results: [{ id: '11', conversation: 'c1', sender: 2, text: 'سرور جدید', created_at: '2026-11-01T10:01:00Z' }],
      next: 'x'
    });

    await p;

    expect(loadMsgsSpy).toHaveBeenCalledWith('c1');
  });

  it('5b. syncMissedMessages appends message without calling loadMessages when next is null', async () => {
    vi.spyOn(service as any, 'loadConversations').mockResolvedValue(undefined);
    const loadMsgsSpy = vi.spyOn(service, 'loadMessages').mockResolvedValue(undefined as any);

    service.activeConversation$.next({ id: 'c1', conv_type: 'direct', title: 'تست', participants: [1, 2], is_active: true } as any);
    service.activeMessages$.next([
      { id: '10', conversation: 'c1', sender: 2, text: 'سرور قدیمی', created_at: '2026-11-01T10:00:00Z', is_me: false }
    ]);

    const p = (service as any).syncMissedMessages();

    const req = httpMock.expectOne(r => r.url === '/api/communications/messages/' && r.params.get('since_id') === '10');
    expect(req.request.method).toBe('GET');
    req.flush({
      results: [{ id: '12', conversation: 'c1', sender: 2, text: 'سرور جدید ۲', created_at: '2026-11-01T10:02:00Z' }],
      next: null
    });

    await p;

    expect(loadMsgsSpy).not.toHaveBeenCalled();
    expect(service.activeMessages$.value.some(m => String(m.id) === '12')).toBe(true);
  });

  it('6. bulkDeleteMessages posts to bulk-delete and request context has SKIP_OFFLINE true', async () => {
    const p = service.bulkDeleteMessages(['5']);

    const req = httpMock.expectOne('/api/communications/messages/bulk-delete/');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ message_ids: [5] });
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(true);

    req.flush({ status: 'ok', count: 1 });
    await p;
  });

  it('6b. C3 hideMessages posts to hide (online only) and removes the messages from the open list', async () => {
    service.activeMessages$.next([
      { id: '5', conversation: 'c1', sender: 2, text: 'a', created_at: new Date().toISOString() } as any,
      { id: '6', conversation: 'c1', sender: 2, text: 'b', created_at: new Date().toISOString() } as any
    ]);
    const p = service.hideMessages(['5']);

    const req = httpMock.expectOne('/api/communications/messages/hide/');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ message_ids: [5] });
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(true);

    req.flush({ status: 'hidden', count: 1 });
    await p;
    expect(service.activeMessages$.value.map(m => String(m.id))).toEqual(['6']);
  });

  it('6c. C3 hideMessages failure keeps the messages in the list', async () => {
    service.activeMessages$.next([{ id: '5', conversation: 'c1', sender: 2, text: 'a', created_at: new Date().toISOString() } as any]);
    const p = service.hideMessages(['5']);
    httpMock.expectOne('/api/communications/messages/hide/').flush({}, { status: 404, statusText: 'Not Found' });
    await expect(p).rejects.toBeTruthy();
    expect(service.activeMessages$.value.map(m => String(m.id))).toEqual(['5']);
  });

  it('7. forwardMessages: request context has SKIP_OFFLINE true and SKIP_GLOBAL_ERROR_TOAST true', () => {
    service.forwardMessages([1], [2]).subscribe();

    const req = httpMock.expectOne('/api/communications/messages/forward/');
    expect(req.request.method).toBe('POST');
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(true);
    expect(req.request.context.get(SKIP_GLOBAL_ERROR_TOAST)).toBe(true);

    req.flush({ status: 'forwarded', count: 1, conversation_ids: [2] });
  });

  it('8. message POST answered with status 409 marks message failed with failure_reason and keeps in outbox', async () => {
    const p = service.sendMessage('c1', 'پیام ناموفق ۴۰۹');

    const req = httpMock.expectOne('/api/communications/messages/');
    expect(req.request.method).toBe('POST');
    req.flush(
      { detail: 'این پیام پیشتر حذف شده است.' },
      { status: 409, statusText: 'Conflict' }
    );

    await p;

    const msgs = service.activeMessages$.value;
    expect(msgs.length).toBe(1);
    expect(msgs[0].delivery_status).toBe('failed');
    expect(msgs[0].failure_reason).toBe('این پیام پیشتر حذف شده است.');

    const unsent = await service.unsentOutboxCount();
    expect(unsent).toBeGreaterThanOrEqual(1);
  });

  it('9a. outboxRowRemovedElsewhere: row deleted by another tab prevents POST and removes message', async () => {
    service.getCurrentUserId = () => 1;
    const tempId = 'temp-tab-9a';
    const row: ChatOutboxRow = {
      tempId,
      userId: 1,
      conversation: 'c1',
      message: {
        id: tempId,
        client_temp_id: tempId,
        conversation: 'c1',
        text: 'پیام از تب دیگر',
        delivery_status: 'failed'
      },
      files: [],
      uploadedCount: 0,
      autoRetry: false,
      createdAt: '2026-11-01T12:00:00.000Z'
    };
    outboxDbMock.set(tempId, row);

    await (service as any).restoreOutbox();

    let storedCb: (() => any) | null = null;
    Object.defineProperty(navigator, 'locks', {
      value: {
        request: vi.fn((name: string, cb: () => any) => {
          storedCb = cb;
          return new Promise<void>(resolve => {
            // Will be resolved when test completes
          });
        })
      },
      configurable: true,
      writable: true
    });

    void service.retryMessage(tempId);

    expect(storedCb).toBeDefined();
    outboxDbMock.delete(tempId);

    await storedCb!();

    httpMock.expectNone('/api/communications/messages/');
    expect(service.activeMessages$.value.some(m => m.client_temp_id === tempId)).toBe(false);
  });

  it('9b. outboxRowRemovedElsewhere: row kept in map proceeds with POST', async () => {
    service.getCurrentUserId = () => 1;
    const tempId = 'temp-tab-9b';
    const row: ChatOutboxRow = {
      tempId,
      userId: 1,
      conversation: 'c1',
      message: {
        id: tempId,
        client_temp_id: tempId,
        conversation: 'c1',
        text: 'پیام در صف',
        delivery_status: 'failed'
      },
      files: [],
      uploadedCount: 0,
      autoRetry: false,
      createdAt: '2026-11-01T12:00:00.000Z'
    };
    outboxDbMock.set(tempId, row);

    await (service as any).restoreOutbox();

    let storedCb: (() => any) | null = null;
    Object.defineProperty(navigator, 'locks', {
      value: {
        request: vi.fn((name: string, cb: () => any) => {
          storedCb = cb;
          return new Promise<void>(resolve => {
            // Will be resolved when test completes
          });
        })
      },
      configurable: true,
      writable: true
    });

    void service.retryMessage(tempId);

    expect(storedCb).toBeDefined();
    const p = (storedCb as any)!();
    await new Promise(r => setTimeout(r, 0));

    const req = httpMock.expectOne('/api/communications/messages/');
    expect(req.request.method).toBe('POST');
    req.flush({ id: '201', conversation: 'c1', text: 'پیام در صف', sender: 1 });
    await p;
  });

  it('9c. outboxRowRemovedElsewhere: read error (get rejects) never drops message and proceeds with POST', async () => {
    service.getCurrentUserId = () => 1;
    const tempId = 'temp-tab-9c';
    const row: ChatOutboxRow = {
      tempId,
      userId: 1,
      conversation: 'c1',
      message: {
        id: tempId,
        client_temp_id: tempId,
        conversation: 'c1',
        text: 'پیام با خطای دیتابیس',
        delivery_status: 'failed'
      },
      files: [],
      uploadedCount: 0,
      autoRetry: false,
      createdAt: '2026-11-01T12:00:00.000Z'
    };
    outboxDbMock.set(tempId, row);

    await (service as any).restoreOutbox();

    mockOutboxTable.get.mockRejectedValueOnce(new Error('IndexedDB failure'));

    let storedCb: (() => any) | null = null;
    Object.defineProperty(navigator, 'locks', {
      value: {
        request: vi.fn((name: string, cb: () => any) => {
          storedCb = cb;
          return new Promise<void>(resolve => {
            // Will be resolved when test completes
          });
        })
      },
      configurable: true,
      writable: true
    });

    void service.retryMessage(tempId);

    expect(storedCb).toBeDefined();
    const p = (storedCb as any)!();
    await new Promise(r => setTimeout(r, 0));

    const req = httpMock.expectOne('/api/communications/messages/');
    expect(req.request.method).toBe('POST');
    req.flush({ id: '202', conversation: 'c1', text: 'پیام با خطای دیتابیس', sender: 1 });
    await p;
  });

  it('9d. fresh sendMessage posts at once without calling get', async () => {
    mockOutboxTable.get.mockClear();

    const p = service.sendMessage('c1', 'پیام تازه بدون خواندن get');

    const req = httpMock.expectOne('/api/communications/messages/');
    expect(req.request.method).toBe('POST');
    req.flush({ id: '203', conversation: 'c1', text: 'پیام تازه بدون خواندن get', sender: 1 });

    await p;

    expect(mockOutboxTable.get).not.toHaveBeenCalled();
  });
});
