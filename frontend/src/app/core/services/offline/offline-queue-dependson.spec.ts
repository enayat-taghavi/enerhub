// @vitest-environment jsdom
import { indexedDB as fakeIndexedDB, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import Dexie from 'dexie';
import { runQueueSequential } from './offline-queue-runner';
import {
  collectPlaceholderOpIds,
  fillPlaceholders,
  linkTempIdsForEnqueue,
  opPlaceholder,
  replaceTempIds,
  PREREQ_FAILED_STATUS,
  PREREQ_MISSING_MESSAGE_FA,
  PREREQ_REJECTED_MESSAGE_FA,
} from './offline-op-refs';
import { MAX_SYNC_RETRIES } from './offline-sync.models';
import { OfflineDatabase, SyncQueueEntry, financeOfflineDb, warehouseOfflineDb } from '../offline-db';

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

const network: any = {
  isBrowserOnline: true,
  reportServerReachable: () => {},
  reportServerUnreachable: () => {},
};
const ITEMS = '/api/v1/warehouse/items/';
const db = warehouseOfflineDb;

function row(over: Partial<SyncQueueEntry>): SyncQueueEntry {
  return { method: 'PATCH', url: ITEMS, body: {}, createdAt: 1, retryCount: 0, status: 'pending', appScope: 'warehouse', ...over };
}

type Sent = { url: string; method: string; body: any };
function mockFetch(answer: (s: Sent) => { status: number; json?: any }): Sent[] {
  const sent: Sent[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: RequestInit) => {
    const s = { url: String(url), method: String(init?.method), body: init?.body ? JSON.parse(String(init.body)) : null };
    sent.push(s);
    const a = answer(s);
    return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.json ?? {} };
  }) as any);
  return sent;
}

/** create row + a dependent row linked the way enqueue links it */
async function seedCreateAndDependent(createOver: Partial<SyncQueueEntry> = {}) {
  const createId = await db.syncQueue.add(
    row({ method: 'POST', url: ITEMS, body: { name: 'x' }, opId: 'op-create', createdAt: 1, ...createOver })
  );
  const linked = await linkTempIdsForEnqueue(db, `${ITEMS}${-createId}/`, { item_id: -createId, quantity: -createId, name: 'y' });
  const depId = await db.syncQueue.add(
    row({ url: linked.url, body: linked.body, dependsOn: linked.dependsOn, opId: 'op-dep', createdAt: 2 })
  );
  return { createId, depId, linked };
}

describe('offline queue dependsOn and {{op:…}} placeholders (step 3)', () => {
  beforeAll(async () => {
    // jsdom has no IndexedDB. Dexie reads it at construction, and the runner uses the module-level singletons,
    // so point them (and later instances) at fake-indexeddb before their first open.
    const deps = { indexedDB: fakeIndexedDB, IDBKeyRange: FakeIDBKeyRange };
    Object.assign((Dexie as any).dependencies, deps);
    for (const d of [warehouseOfflineDb, financeOfflineDb] as any[]) {
      d.close();
      d._deps = { ...d._deps, ...deps };
      await d.open();
    }
  });

  beforeEach(async () => {
    sessionStorage.clear();
    localStorage.clear();
    for (const d of [warehouseOfflineDb, financeOfflineDb]) {
      await Promise.all([d.syncQueue.clear(), d.syncErrors.clear(), d.opResults.clear(), d.apiCache.clear()]);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('helpers: temp ids only in path segments and id fields; placeholders filled with the server id', () => {
    const r = replaceTempIds(`${ITEMS}-4/?x=-4`, { id: -4, item_ids: [-4, 9], nested: { line_id: '-4' }, quantity: -4 },
      new Map([[-4, opPlaceholder('A')]]));
    expect(r.url).toBe(`${ITEMS}{{op:A.id}}/?x=-4`);
    expect(r.body).toEqual({ id: '{{op:A.id}}', item_ids: ['{{op:A.id}}', 9], nested: { line_id: '{{op:A.id}}' }, quantity: -4 });
    expect(collectPlaceholderOpIds(r.url, r.body)).toEqual(['A']);
    const f = fillPlaceholders(r.url, r.body, new Map([['A', 55]]));
    expect(f.url).toBe(`${ITEMS}55/?x=-4`);
    expect(f.body).toEqual({ id: 55, item_ids: [55, 9], nested: { line_id: 55 }, quantity: -4 });
  });

  it('enqueue links a still-queued create (placeholder + dependsOn) and a quantity is never touched', async () => {
    const { createId, linked } = await seedCreateAndDependent();
    expect(linked.url).toBe(`${ITEMS}{{op:op-create.id}}/`);
    expect(linked.body).toEqual({ item_id: '{{op:op-create.id}}', quantity: -createId, name: 'y' });
    expect(linked.dependsOn).toEqual(['op-create']);
  });

  it('placeholder fill: the dependent goes to the real server id; the opId → id result is persisted', async () => {
    const { createId } = await seedCreateAndDependent();
    const sent = mockFetch((s) => (s.method === 'POST' ? { status: 201, json: { id: 55 } } : { status: 200 }));

    await runQueueSequential(network, undefined, undefined, undefined, { bypassGate: true });

    expect(sent.map((s) => s.method)).toEqual(['POST', 'PATCH']);
    expect(sent[1].url).toContain(`${ITEMS}55/`);
    expect(sent[1].body).toEqual({ item_id: 55, quantity: -createId, name: 'y' });
    expect(await db.syncQueue.count()).toBe(0);
    expect(await db.syncErrors.count()).toBe(0);

    // Persisted: a fresh connection (page reload) still knows the result, by opId and by temp id.
    const reopened = new OfflineDatabase(db.name, 'warehouse');
    expect(await reopened.opResults.get('op-create')).toMatchObject({ opId: 'op-create', tempId: -createId, serverId: 55 });
    reopened.close();

    // A later edit of the same temp id is enqueued with the server id directly (no dependency left).
    const later = await linkTempIdsForEnqueue(db, `${ITEMS}${-createId}/`, { name: 'z' });
    expect(later).toEqual({ url: `${ITEMS}55/`, body: { name: 'z' } });
  });

  it('prerequisite still queued ⇒ the dependent is skipped, kept pending and unchanged', async () => {
    const { depId, linked } = await seedCreateAndDependent({ retryCount: MAX_SYNC_RETRIES, status: 'failed' });
    const sent = mockFetch((s) => (s.method === 'POST' ? { status: 500 } : { status: 200 }));

    await runQueueSequential(network, undefined, undefined, undefined, { bypassGate: true });

    expect(sent.every((s) => s.method === 'POST')).toBe(true);
    const dep = await db.syncQueue.get(depId);
    expect(dep).toMatchObject({ status: 'pending', url: linked.url, body: linked.body, opId: 'op-dep', retryCount: 0 });
    expect(await db.syncQueue.count()).toBe(2);
    expect(await db.syncErrors.count()).toBe(0);
  });

  it('prerequisite rejected ⇒ the dependent moves to syncErrors with a clear message (never dropped)', async () => {
    const { linked } = await seedCreateAndDependent();
    const sent = mockFetch(() => ({ status: 400, json: { detail: 'bad' } }));

    await runQueueSequential(network, undefined, undefined, undefined, { bypassGate: true });

    expect(sent.length).toBe(1);
    expect(await db.syncQueue.count()).toBe(0);
    const errors = await db.syncErrors.toArray();
    expect(errors.length).toBe(2);
    const dep = errors.find((e) => e.opId === 'op-dep')!;
    expect(dep).toMatchObject({
      statusCode: PREREQ_FAILED_STATUS,
      serverMessage: PREREQ_REJECTED_MESSAGE_FA,
      url: linked.url,
      body: linked.body,
      method: 'PATCH',
    });
  });

  it('prerequisite rejected in an earlier run (only in syncErrors) ⇒ dependent to syncErrors; unknown prerequisite ⇒ stays queued with the missing message', async () => {
    await db.syncErrors.add({ method: 'POST', url: ITEMS, body: {}, statusCode: 400, serverMessage: 'x', failedAt: 1, dismissed: 1, opId: 'op-old' });
    await db.syncQueue.add(row({ url: `${ITEMS}${opPlaceholder('op-old')}/`, dependsOn: ['op-old'], opId: 'd1', createdAt: 1 }));
    await db.syncQueue.add(row({ url: `${ITEMS}${opPlaceholder('op-none')}/`, dependsOn: ['op-none'], opId: 'd2', createdAt: 2 }));
    const sent = mockFetch(() => ({ status: 200 }));

    await runQueueSequential(network, undefined, undefined, undefined, { bypassGate: true });

    expect(sent.length).toBe(0);
    const errors = await db.syncErrors.toArray();
    expect(errors.find((e) => e.opId === 'd1')?.serverMessage).toBe(PREREQ_REJECTED_MESSAGE_FA);
    // No server answer for d2 ⇒ it never leaves the queue; the reason is visible on the row.
    expect(errors.find((e) => e.opId === 'd2')).toBeUndefined();
    const left = await db.syncQueue.toArray();
    expect(left.map((r) => r.opId)).toEqual(['d2']);
    expect(left[0].lastError).toBe(PREREQ_MISSING_MESSAGE_FA);
    expect(left[0].url).toContain(opPlaceholder('op-none'));
  });

  it('a prerequisite accepted by another tab between the checks is used, not reported missing', async () => {
    await db.opResults.put({ opId: 'op-elsewhere', tempId: -999, serverId: 77, doneAt: 1 });
    await db.syncQueue.add(row({ method: 'PATCH', url: `${ITEMS}${opPlaceholder('op-elsewhere')}/`, dependsOn: ['op-elsewhere'], opId: 'd3', createdAt: 1 }));
    const sent = mockFetch(() => ({ status: 200 }));

    await runQueueSequential(network, undefined, undefined, undefined, { bypassGate: true });

    expect(sent.length).toBe(1);
    expect(sent[0].url).toContain('/77/');
    expect(await db.syncQueue.count()).toBe(0);
  });

  it('a creator that got a new opId still fills dependents that point at its old opId (alias)', async () => {
    const createId = await db.syncQueue.add(row({ method: 'POST', url: ITEMS, body: { name: 'x' }, opId: 'op-new', aliasOpIds: ['op-old-key'], createdAt: 1 }));
    await db.syncQueue.add(row({ method: 'PATCH', url: `${ITEMS}${opPlaceholder('op-old-key')}/`, dependsOn: ['op-old-key'], opId: 'd4', createdAt: 2 }));
    const sent = mockFetch((s) => (s.url.endsWith(ITEMS) ? { status: 201, json: { id: 88 } } : { status: 200 }));

    await runQueueSequential(network, undefined, undefined, undefined, { bypassGate: true });

    expect(createId).toBeGreaterThan(0);
    expect(sent.length).toBe(2);
    expect(sent[1].url).toContain('/88/');
    expect(await db.opResults.get('op-old-key')).toMatchObject({ serverId: 88 });
    expect(await db.syncQueue.count()).toBe(0);
  });
});
