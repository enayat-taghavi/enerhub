// @vitest-environment jsdom
import { indexedDB as fakeIndexedDB, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import Dexie from 'dexie';
import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { HttpRequest, HttpResponse } from '@angular/common/http';
import { editUnsentQueueEntry } from './offline-queue-edit';
import { OfflineDatabase, SyncQueueEntry } from '../offline-db';
import { offlineInterceptor } from '../../interceptors/offline.interceptor';
import { NetworkStatusService } from '../network-status.service';
import { OfflineSyncService } from '../offline-sync.service';

function createStorageMock() {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, val: string) => { store[key] = String(val); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
    get length() { return Object.keys(store).length; },
    key: (i: number) => Object.keys(store)[i] || null,
  };
}
if (!(globalThis as any).localStorage) (globalThis as any).localStorage = createStorageMock();
if (!(globalThis as any).sessionStorage) (globalThis as any).sessionStorage = createStorageMock();

const URL_ = '/api/v1/personnel/petty-cash-transactions/';
let db: OfflineDatabase;

function row(over: Partial<SyncQueueEntry>): SyncQueueEntry {
  return { method: 'POST', url: URL_, body: { sync_id: 's1', title: 'old', amount: 10 }, entitySyncId: 's1',
    createdAt: 1, retryCount: 0, status: 'pending', appScope: 'finance', ...over };
}

function mockLocks(available = true) {
  const locks = { request: vi.fn(async (_n: string, _o: unknown, cb: (lock: unknown) => unknown) => cb(available ? { name: _n } : null)) };
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
  return locks;
}

const pickS1 = (rows: SyncQueueEntry[]) => rows.find(r => r.entitySyncId === 's1');
const merge = (r: SyncQueueEntry) => ({ ...(r.body as object), title: 'new' });

describe('editUnsentQueueEntry', () => {
  const syncing$ = new BehaviorSubject(false);
  const deps = (over: { online?: boolean } = {}) => ({ isBrowserOnline: !!over.online, isSyncing$: syncing$, dbs: [db] });

  beforeAll(async () => {
    Object.assign((Dexie as any).dependencies, { indexedDB: fakeIndexedDB, IDBKeyRange: FakeIDBKeyRange });
    db = new OfflineDatabase('QueueEditSpecDB', 'finance');
    await db.open();
  });

  beforeEach(async () => {
    syncing$.next(false);
    await db.syncQueue.clear();
    mockLocks(true);
  });

  afterEach(() => {
    delete (navigator as any).locks;
    vi.restoreAllMocks();
  });

  it('offline, free lock, never-sent row: updates the body in place and keeps every other field', async () => {
    const id = await db.syncQueue.add(row({}));
    expect(await editUnsentQueueEntry(deps(), pickS1, merge)).toBe(true);
    const after = await db.syncQueue.get(id);
    expect(after?.body).toEqual({ sync_id: 's1', title: 'new', amount: 10 });
    expect(after?.status).toBe('pending');
    expect(await db.syncQueue.count()).toBe(1);
  });

  it('changes nothing when online, while syncing, or when another tab holds the queue lock', async () => {
    const id = await db.syncQueue.add(row({}));
    expect(await editUnsentQueueEntry(deps({ online: true }), pickS1, merge)).toBe(false);
    syncing$.next(true);
    expect(await editUnsentQueueEntry(deps(), pickS1, merge)).toBe(false);
    syncing$.next(false);
    mockLocks(false);
    expect(await editUnsentQueueEntry(deps(), pickS1, merge)).toBe(false);
    delete (navigator as any).locks;
    expect(await editUnsentQueueEntry(deps(), pickS1, merge)).toBe(false);
    expect((await db.syncQueue.get(id))?.body).toEqual({ sync_id: 's1', title: 'old', amount: 10 });
  });

  it('never touches a row that may have reached the server (tried, has an error, or is sending)', async () => {
    for (const over of [{ retryCount: 1 }, { lastError: 'در انتظار اتصال' }, { status: 'sending' as const }, { status: 'failed' as const }]) {
      await db.syncQueue.clear();
      const id = await db.syncQueue.add(row(over));
      expect(await editUnsentQueueEntry(deps(), pickS1, merge)).toBe(false);
      expect((await db.syncQueue.get(id))?.body).toEqual({ sync_id: 's1', title: 'old', amount: 10 });
    }
  });

  it('the list GET offline shows the edited queued row: no separate local copy can stay stale', async () => {
    const id = await db.syncQueue.add(row({}));
    expect(await editUnsentQueueEntry(deps(), pickS1, merge)).toBe(true);
    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue({ isBrowserOnline: false } as any);
    vi.spyOn(OfflineSyncService, 'getInstance').mockReturnValue({
      getCachedEntry: async () => ({ response: [{ id: 5, sync_id: 'server-5', title: 'server row' }], cachedAt: 1, isStale: false }),
      getQueueEntries: async () => db.syncQueue.toArray(),
    } as any);
    const res = await firstValueFrom(offlineInterceptor(new HttpRequest('GET', URL_), () => { throw new Error('no network'); }));
    const list = (res as HttpResponse<any[]>).body!;
    expect(list.map(r => r.title)).toEqual(['new', 'server row']);
    expect(list[0]).toMatchObject({ id: -id, sync_id: 's1', amount: 10, _offlinePending: true });
  });

  it('returns false when no row matches', async () => {
    await db.syncQueue.add(row({ entitySyncId: 'other' }));
    expect(await editUnsentQueueEntry(deps(), pickS1, merge)).toBe(false);
  });
});
