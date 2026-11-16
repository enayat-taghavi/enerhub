// @vitest-environment jsdom
import { indexedDB as fakeIndexedDB, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import Dexie from 'dexie';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { CommunicationService } from './communication.service';
import { ImageCompressorService } from './image-compressor.service';
import { ConfigApiService } from '../api/config-api.service';
import {
  getChatDraftFiles, putChatDraftFiles, getChatOutbox, listChatConversations, listChatMessages, putChatConversations, putChatMessages, putChatOutbox,
} from './chat-outbox';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const iso = (n: number) => new Date(Date.UTC(2026, 10, 1, 0, 0, n)).toISOString();
const msg = (id: number | string, conv: string, n: number, extra: Record<string, unknown> = {}) =>
  ({ id, conversation: conv, sender: 99, text: `m${id}`, created_at: iso(n), ...extra });
const CONV_URL = '/api/communications/conversations/';
const MSG_URL = '/api/communications/messages/';

let uid = 100;

describe('CommunicationService chat local read store (11-a)', () => {
  let service: CommunicationService;
  let httpMock: HttpTestingController;
  let me: number;

  beforeAll(() => {
    (Dexie as any).dependencies.indexedDB = fakeIndexedDB;
    (Dexie as any).dependencies.IDBKeyRange = FakeIDBKeyRange;
    (globalThis as any).indexedDB = fakeIndexedDB;
  });

  beforeEach(() => {
    me = ++uid;
    sessionStorage.setItem('wh_access_token', 'tok');
    sessionStorage.setItem('wh_user_profile', JSON.stringify({ id: me }));
    TestBed.configureTestingModule({
      providers: [
        CommunicationService,
        ImageCompressorService,
        { provide: ConfigApiService, useValue: { getPublicConfig: () => of({ chat_enabled: true }) } },
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    service = TestBed.inject(CommunicationService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.match(() => true);
    service.disconnect();
    TestBed.resetTestingModule();
    sessionStorage.clear();
  });

  async function seedConversations() {
    await putChatConversations(me, [
      { id: 'c1', updated_at: iso(1), unread_count: 2 },
      { id: 'c2', updated_at: iso(2), unread_count: 3 },
    ]);
    // another user's rows on the same device are never shown
    await putChatConversations(me + 5000, [{ id: 'x9', updated_at: iso(9), unread_count: 40 }]);
  }

  it('paints the conversation list and unread total from the store, then the server answer wins', async () => {
    await seedConversations();
    const done = service.loadConversations();
    const req = httpMock.expectOne(r => r.url === CONV_URL);
    await vi.waitFor(() => expect(service.conversations$.value.length).toBe(2));
    expect(service.conversations$.value.map(c => c.id)).toEqual(['c2', 'c1']);
    expect(service.totalUnreadCount()).toBe(5);

    req.flush([{ id: 'c3', updated_at: iso(5), unread_count: 1 }]);
    await done;
    expect(service.conversations$.value.map(c => c.id)).toEqual(['c3']);
    expect(service.totalUnreadCount()).toBe(1);
    // write-through: the server row is added; the paginated answer never prunes the others
    await vi.waitFor(async () =>
      expect((await listChatConversations(me)).map(c => c['id']).sort()).toEqual(['c1', 'c2', 'c3']));
  });

  it('a server answer that arrives before the store read is never overwritten by the store copy', async () => {
    await seedConversations();
    const done = service.loadConversations();
    httpMock.expectOne(r => r.url === CONV_URL).flush([{ id: 'c7', updated_at: iso(7), unread_count: 0 }]);
    await done;
    await new Promise(r => setTimeout(r, 30));
    expect(service.conversations$.value.map(c => c.id)).toEqual(['c7']);
  });

  for (const status of [0, 503, 522]) {
    it(`failure (${status}) keeps the store copy visible and deletes nothing`, async () => {
      await seedConversations();
      const done = service.loadConversations();
      const req = httpMock.expectOne(r => r.url === CONV_URL);
      await vi.waitFor(() => expect(service.conversations$.value.length).toBe(2));
      req.flush(null, { status, statusText: 'x' });
      await done;
      expect(service.conversations$.value.length).toBe(2);
      expect(service.totalUnreadCount()).toBe(5);
      expect((await listChatConversations(me)).length).toBe(2);
    });
  }

  it('paints messages from the store, keeps them on unreachable server and writes the server page through', async () => {
    await putChatMessages(me, 'c1', [msg(1, 'c1', 1), msg(2, 'c1', 2)]);
    service.activeConversation$.next({ id: 'c1' } as any);

    let p = service.loadMessages('c1');
    let req = httpMock.expectOne(r => r.url === MSG_URL);
    await vi.waitFor(() => expect(service.activeMessages$.value.map(m => m.id)).toEqual([1, 2]));
    req.flush(null, { status: 522, statusText: 'x' });
    await p;
    expect(service.activeMessages$.value.map(m => m.id)).toEqual([1, 2]);
    expect((await listChatMessages(me, 'c1')).length).toBe(2);

    p = service.loadMessages('c1');
    req = httpMock.expectOne(r => r.url === MSG_URL);
    req.flush({ results: [msg(3, 'c1', 3), msg(2, 'c1', 2), msg(1, 'c1', 1)] });
    await p;
    expect(service.activeMessages$.value.map(m => m.id)).toEqual([1, 2, 3]);
    await vi.waitFor(async () => expect((await listChatMessages(me, 'c1')).map(m => m['id'])).toEqual([1, 2, 3]));
  });

  it('a 404 for the conversation removes its local copy', async () => {
    await putChatConversations(me, [{ id: 'gone', updated_at: iso(1) }]);
    await putChatMessages(me, 'gone', [msg(1, 'gone', 1)]);
    service.activeConversation$.next({ id: 'gone' } as any);
    const p = service.loadMessages('gone');
    httpMock.expectOne(r => r.url === MSG_URL).flush(null, { status: 404, statusText: 'x' });
    await p;
    await vi.waitFor(async () => expect(await listChatMessages(me, 'gone')).toEqual([]));
    expect(await listChatConversations(me)).toEqual([]);
  });

  it('the store copy never confirms or deletes an outbox message', async () => {
    await putChatOutbox({
      tempId: 'temp-k', userId: me, conversation: 'c1', message: { text: 'local' }, files: [],
      uploadedCount: 0, autoRetry: true, createdAt: iso(1),
    });
    await putChatMessages(me, 'c1', [msg(1, 'c1', 1), msg(9, 'c1', 2, { client_temp_id: 'temp-k' })]);
    (service as any).outgoingMessages.set('temp-k', {
      id: 'temp-k', client_temp_id: 'temp-k', conversation: 'c1', text: 'local', created_at: iso(2),
      is_me: true, is_pending: false, delivery_status: 'failed',
    });
    service.activeConversation$.next({ id: 'c1' } as any);
    const p = service.loadMessages('c1');
    const req = httpMock.expectOne(r => r.url === MSG_URL);
    await vi.waitFor(() => expect(service.activeMessages$.value.length).toBe(2));
    expect(service.activeMessages$.value.map(m => m.id)).toEqual([1, 'temp-k']);
    await new Promise(r => setTimeout(r, 30));
    expect(await getChatOutbox('temp-k')).toBeTruthy();
    req.flush(null, { status: 503, statusText: 'x' });
    await p;
    expect(await getChatOutbox('temp-k')).toBeTruthy();
  });

  it('deleted message and removed conversation events delete their local copies', async () => {
    await putChatConversations(me, [{ id: 'c1', updated_at: iso(1) }, { id: 'c2', updated_at: iso(2) }]);
    await putChatMessages(me, 'c1', [msg(1, 'c1', 1), msg(2, 'c1', 2)]);
    await putChatMessages(me, 'c2', [msg(5, 'c2', 5)]);

    (service as any).handleDeletedMessage('1', 'c1');
    await vi.waitFor(async () => expect((await listChatMessages(me, 'c1')).map(m => m['id'])).toEqual([2]));

    (service as any).handleConversationRemoved('c2');
    await vi.waitFor(async () => expect((await listChatConversations(me)).map(c => c['id'])).toEqual(['c1']));
    expect(await listChatMessages(me, 'c2')).toEqual([]);
  });

  it('a live message of the open conversation is written through; others only update the list row', async () => {
    service.conversations$.next([{ id: 'c1', unread_count: 0 } as any, { id: 'c2', unread_count: 0 } as any]);
    service.activeConversation$.next({ id: 'c1' } as any);
    (service as any).handleNewMessage(msg(11, 'c1', 11));
    (service as any).handleNewMessage(msg(12, 'c2', 12));
    await vi.waitFor(async () => expect((await listChatMessages(me, 'c1')).map(m => m['id'])).toEqual([11]));
    expect(await listChatMessages(me, 'c2')).toEqual([]);
    await vi.waitFor(async () => expect((await listChatConversations(me)).length).toBe(2));
  });
  it('11-b: the device draft files are dropped only after the outbox row holding them is written', async () => {
    const f = new File(['abc'], 'a.pdf', { type: 'application/pdf' });
    await putChatDraftFiles(me, 'draft_7', [{ blob: f, name: 'a.pdf', type: f.type, lastModified: 1 }]);
    const p = service.sendMessage('c1', '', undefined, [f], { clearDraftFilesOf: 'draft_7' });
    const req = httpMock.expectOne(r => r.url === MSG_URL && r.method === 'POST');
    const tempId = req.request.body.client_temp_id;
    await vi.waitFor(async () => expect(await getChatDraftFiles(me, 'draft_7')).toEqual([]));
    expect(await getChatOutbox(tempId)).toBeTruthy();
    req.error(new ProgressEvent('error'), { status: 0, statusText: 'Unknown Error' });
    await p;
  });

  it('11-b: without the option a send never touches the device draft files', async () => {
    const f = new File(['abc'], 'a.pdf', { type: 'application/pdf' });
    await putChatDraftFiles(me, 'c1', [{ blob: f, name: 'a.pdf', type: f.type, lastModified: 1 }]);
    const p = service.sendMessage('c1', '', undefined, [f]);
    const req = httpMock.expectOne(r => r.url === MSG_URL && r.method === 'POST');
    await vi.waitFor(async () => expect(await getChatOutbox(req.request.body.client_temp_id)).toBeTruthy());
    expect((await getChatDraftFiles(me, 'c1')).map(x => x.name)).toEqual(['a.pdf']);
    req.error(new ProgressEvent('error'), { status: 0, statusText: 'Unknown Error' });
    await p;
  });
});
