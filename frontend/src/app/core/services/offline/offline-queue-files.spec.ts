// @vitest-environment node
// node, not jsdom: fake-indexeddb clones Blobs with structuredClone, which keeps Node Blobs but empties jsdom ones.
import '@angular/compiler';
import 'zone.js';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

// Minimal browser globals the services touch at construction (runs before the imports below).
vi.hoisted(() => {
  const g: any = globalThis;
  g.window ??= g;
  g.addEventListener ??= () => {};
  g.removeEventListener ??= () => {};
  g.dispatchEvent ??= () => true;
});

import { indexedDB as fakeIndexedDB, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import Dexie from 'dexie';
import { sendEntry, cancelQueueEntry } from './offline-queue-runner';
import { retryError, deleteError } from './offline-conflict-manager';
import { rebuildFormData, unpackFormData, compressQueueFiles, OfflineStorageFullError, findQueuedFilesBySyncId } from './offline-queue-files';
import { financeOfflineDb, warehouseOfflineDb, SyncQueueEntry } from '../offline-db';
import { OfflineSyncService } from '../offline-sync.service';
import { listSentOps } from './outbox-sent-log';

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

const db = financeOfflineDb;
const URL_ = '/api/personnel/petty-cash/expenses/';
const network: any = { isBrowserOnline: true, reportServerReachable: () => {}, reportServerUnreachable: () => {} };

function sampleForm(): FormData {
  const form = new FormData();
  form.append('amount', '1200');
  form.append('tags', 'a');
  form.append('tags', 'b');
  form.append('receipt', new File(['receipt-bytes'], 'r.pdf', { type: 'application/pdf' }));
  form.append('extra', new File(['x2'], 'e.txt', { type: 'text/plain' }));
  return form;
}

async function enqueueSample(): Promise<SyncQueueEntry> {
  const { fields, files } = unpackFormData(sampleForm());
  return OfflineSyncService.getInstance().enqueue('POST', URL_, fields, { appScope: 'finance' }, files);
}

function mockFetchStatus(status: number) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ id: 7, detail: 'x' }),
  } as any);
}

describe('offline queue files (step 4, simple path)', () => {
  beforeAll(async () => {
    const deps = { indexedDB: fakeIndexedDB, IDBKeyRange: FakeIDBKeyRange };
    Object.assign((Dexie as any).dependencies, deps);
    // the outbox «sent» log opens its own small DB only when IndexedDB exists
    (globalThis as any).indexedDB ??= fakeIndexedDB;
    for (const d of [warehouseOfflineDb, financeOfflineDb] as any[]) {
      d.close();
      d._deps = { ...d._deps, ...deps };
      await d.open();
    }
  });

  beforeEach(async () => {
    sessionStorage.clear();
    localStorage.clear();
    await Promise.all([db.syncQueue.clear(), db.syncErrors.clear(), db.queueFiles.clear(), db.opResults.clear()]);
    vi.spyOn(OfflineSyncService.getInstance(), 'refreshCounts').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('unpack + rebuild keeps text fields, repeated keys and file order', async () => {
    const { fields, files } = unpackFormData(sampleForm());
    expect(fields).toEqual({ amount: '1200', tags: ['a', 'b'] });
    expect(files.map((f) => [f.field, f.name, f.order])).toEqual([['receipt', 'r.pdf', 0], ['extra', 'e.txt', 1]]);
    const rebuilt = rebuildFormData({ ...fields, sync_id: 's1' }, files.reverse());
    expect(rebuilt.getAll('tags')).toEqual(['a', 'b']);
    expect(rebuilt.get('sync_id')).toBe('s1');
    const keys: string[] = [];
    rebuilt.forEach((v, k) => { if (v instanceof Blob) keys.push(k); });
    expect(keys).toEqual(['receipt', 'extra']);
    expect((rebuilt.get('receipt') as File).name).toBe('r.pdf');
  });

  it('enqueue stores the row and its files together, linked by filesKey', async () => {
    const entry = await enqueueSample();
    expect(entry.bodyKind).toBe('formdata');
    expect(entry.fileCount).toBe(2);
    expect(entry.filesKey).toBe(entry.opId);
    const stored = await db.queueFiles.where('filesKey').equals(entry.filesKey!).toArray();
    expect(stored.map((f) => f.name).sort()).toEqual(['e.txt', 'r.pdf']);
    expect(stored.every((f) => f.status === 'pending')).toBe(true);
  });

  it('findQueuedFilesBySyncId returns the queued files of that entity in order and reads nothing else (local preview, step 6)', async () => {
    const { fields, files } = unpackFormData(sampleForm());
    await OfflineSyncService.getInstance().enqueue('POST', URL_, { ...fields, sync_id: 'sid-6' }, { appScope: 'finance', entitySyncId: 'sid-6' }, files);
    await enqueueSample();
    const found = await findQueuedFilesBySyncId('sid-6', [db]);
    expect(found.map((f) => f.name)).toEqual(['r.pdf', 'e.txt']);
    expect(await findQueuedFilesBySyncId('other', [db])).toEqual([]);
    expect(await findQueuedFilesBySyncId(null, [db])).toEqual([]);
    expect(await db.queueFiles.count()).toBe(4);
  });

  it('not enough space: nothing is stored half-way', async () => {
    const storage = { estimate: async () => ({ quota: 1000, usage: 999 }), persist: async () => true };
    vi.stubGlobal('navigator', { ...navigator, storage });
    try {
      await expect(enqueueSample()).rejects.toBeInstanceOf(OfflineStorageFullError);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(await db.syncQueue.count()).toBe(0);
    expect(await db.queueFiles.count()).toBe(0);
  });

  it('a failed file write rolls the queue row back too (one transaction)', async () => {
    vi.spyOn(db.queueFiles, 'bulkAdd').mockRejectedValue(Object.assign(new Error('full'), { name: 'QuotaExceededError' }));
    await expect(enqueueSample()).rejects.toBeTruthy();
    expect(await db.syncQueue.count()).toBe(0);
  });

  it('replay sends multipart (no JSON content type, same Idempotency-Key) and 2xx deletes row and files', async () => {
    const entry = await enqueueSample();
    const fetchSpy = mockFetchStatus(201);
    expect(await sendEntry(entry, db, false, network)).toBe('sent');
    const init = fetchSpy.mock.calls[0][1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBeUndefined();
    expect(headers['Idempotency-Key']).toBe(entry.opId);
    expect(init.body).toBeInstanceOf(FormData);
    expect(((init.body as FormData).get('receipt') as File).name).toBe('r.pdf');
    expect((init.body as FormData).get('amount')).toBe('1200');
    expect(await db.syncQueue.count()).toBe(0);
    expect(await db.queueFiles.count()).toBe(0);
    // outbox step 7: the accepted op is reported as «sent» (after the row is gone)
    const sent = await listSentOps();
    expect(sent.some((r) => r.url === URL_ && r.method === 'POST' && r.fileCount === 2)).toBe(true);
  });

  it('a failing «sent» log never blocks the send or keeps the row', async () => {
    const entry = await enqueueSample();
    mockFetchStatus(201);
    // the shared Dexie Table prototype that owns add() (the queue itself does not add() on the success path)
    let proto: any = Object.getPrototypeOf(db.syncQueue);
    while (proto && !Object.prototype.hasOwnProperty.call(proto, 'add')) proto = Object.getPrototypeOf(proto);
    const addSpy = vi.spyOn(proto, 'add').mockRejectedValue(new Error('log down'));
    expect(await sendEntry(entry, db, false, network)).toBe('sent');
    addSpy.mockRestore();
    expect(await db.syncQueue.count()).toBe(0);
  });

  it('5xx keeps the row and every file', async () => {
    const entry = await enqueueSample();
    mockFetchStatus(503);
    expect(await sendEntry(entry, db, false, network)).toBe('server-error');
    expect(await db.syncQueue.count()).toBe(1);
    expect(await db.queueFiles.count()).toBe(2);
  });

  it('transport failure keeps the row and every file', async () => {
    const entry = await enqueueSample();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await sendEntry(entry, db, false, network)).toBe('transport-failed');
    expect(await db.syncQueue.count()).toBe(1);
    expect(await db.queueFiles.count()).toBe(2);
  });

  it('4xx moves the row to syncErrors and keeps the files as rejected; retry brings them back', async () => {
    const entry = await enqueueSample();
    mockFetchStatus(400);
    expect(await sendEntry(entry, db, false, network)).toBe('rejected');
    expect(await db.syncQueue.count()).toBe(0);
    const [err] = await db.syncErrors.toArray();
    expect(err.filesKey).toBe(entry.filesKey);
    expect(err.bodyKind).toBe('formdata');
    const files = await db.queueFiles.toArray();
    expect(files.length).toBe(2);
    expect(files.every((f) => f.status === 'rejected')).toBe(true);

    const svc = OfflineSyncService.getInstance();
    await retryError(err.id!, svc.enqueue.bind(svc), 'finance');
    const [again] = await db.syncQueue.toArray();
    expect(again.filesKey).toBe(entry.filesKey);
    expect(again.bodyKind).toBe('formdata');
    expect(again.fileCount).toBe(2);
    expect((await db.queueFiles.toArray()).every((f) => f.status === 'pending')).toBe(true);
  });

  it('edit and resend (step 7): keeps company and label of the rejected op, merges only edited fields, files come back', async () => {
    const { fields, files } = unpackFormData(sampleForm());
    const svc = OfflineSyncService.getInstance();
    const entry = await svc.enqueue('POST', URL_, fields, { appScope: 'finance', companyId: '9', labelFa: 'L7' }, files);
    mockFetchStatus(400);
    expect(await sendEntry(entry, db, false, network)).toBe('rejected');
    const [err] = await db.syncErrors.toArray();
    expect(err.companyId).toBe('9');
    await retryError(err.id!, svc.enqueue.bind(svc), 'finance', { amount: '1500' });
    const [again] = await db.syncQueue.toArray();
    expect(again.companyId).toBe('9');
    expect(again.labelFa).toBe('L7');
    expect(again.body.amount).toBe('1500');
    expect(again.body.tags).toEqual(['a', 'b']);
    expect(again.opId).not.toBe(entry.opId);
    expect(again.filesKey).toBe(entry.filesKey);
    expect(await db.syncErrors.count()).toBe(0);
    expect((await db.queueFiles.toArray()).every((f) => f.status === 'pending')).toBe(true);
  });

  it('a retried op keeps its old op id as an alias so a dependent waiting on it is not orphaned (step 13)', async () => {
    const entry = await enqueueSample();
    mockFetchStatus(400);
    expect(await sendEntry(entry, db, false, network)).toBe('rejected');
    const [err] = await db.syncErrors.toArray();
    expect(err.opId).toBe(entry.opId);
    const svc = OfflineSyncService.getInstance();
    await retryError(err.id!, svc.enqueue.bind(svc), 'finance', { amount: '1500' });
    const [again] = await db.syncQueue.toArray();
    expect(again.opId).not.toBe(entry.opId);
    expect(again.aliasOpIds).toContain(entry.opId);
  });

  it('explicit discard of a rejected file job removes its files too; files of a re-queued job stay (step 13)', async () => {
    const entry = await enqueueSample();
    mockFetchStatus(400);
    expect(await sendEntry(entry, db, false, network)).toBe('rejected');
    const [err] = await db.syncErrors.toArray();
    expect(await db.queueFiles.count()).toBe(2);
    await deleteError(err.id!, 'finance');
    expect(await db.syncErrors.count()).toBe(0);
    expect(await db.queueFiles.count()).toBe(0);

    // a job that is in the queue again keeps its files even if a stale error row with the same key is discarded
    const second = await enqueueSample();
    await db.syncErrors.add({ ...err, id: undefined, filesKey: second.filesKey } as any);
    const [stale] = await db.syncErrors.toArray();
    await deleteError(stale.id!, 'finance');
    expect(await db.queueFiles.count()).toBe(2);
    expect(await db.syncQueue.count()).toBe(1);
  });

  it('a row whose files are missing is never sent without them', async () => {
    const entry = await enqueueSample();
    await db.queueFiles.clear();
    const fetchSpy = mockFetchStatus(201);
    expect(await sendEntry(entry, db, false, network)).toBe('server-error');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await db.syncQueue.count()).toBe(1);
  });

  it('a FormData without files is still replayed as multipart', async () => {
    const entry = await OfflineSyncService.getInstance().enqueue('POST', URL_, { note: 'n' }, { appScope: 'finance' }, []);
    expect(entry.bodyKind).toBe('formdata');
    const fetchSpy = mockFetchStatus(200);
    expect(await sendEntry(entry, db, false, network)).toBe('sent');
    const init = fetchSpy.mock.calls[0][1] as RequestInit;
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get('note')).toBe('n');
  });

  it('explicit cancel removes the row and its files', async () => {
    const entry = await enqueueSample();
    expect(await cancelQueueEntry(entry.id!, 'finance')).toBe(true);
    expect(await db.syncQueue.count()).toBe(0);
    expect(await db.queueFiles.count()).toBe(0);
  });

  it('compression keeps the original when it fails or does not shrink', async () => {
    const big = new File([new Uint8Array(600 * 1024)], 'p.png', { type: 'image/png' });
    const input = [{ field: 'photo', order: 0, name: 'p.png', type: 'image/png', blob: big }];
    const failing = { compressImage: async () => { throw new Error('decode'); } } as any;
    expect((await compressQueueFiles(input, failing))[0].blob).toBe(big);
    const smaller = new File([new Uint8Array(10)], 'p.jpg', { type: 'image/jpeg' });
    const ok = { compressImage: async () => ({ file: smaller, previewUrl: '' }) } as any;
    const out = await compressQueueFiles(input, ok);
    expect(out[0].blob).toBe(smaller);
    expect(out[0].type).toBe('image/jpeg');
  });
});
