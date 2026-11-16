// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { runQueueSequential } from './offline-queue-runner';
import { getAllOfflineDbs, SyncQueueEntry } from '../offline-db';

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

const TEMP_ID = -1700000000000;
const network: any = {
  isBrowserOnline: true,
  reportServerReachable: () => {},
  reportServerUnreachable: () => {},
};

describe('offline queue proof: temp id remap', () => {
  let rows: SyncQueueEntry[];

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    const now = Date.now();
    rows = [
      // tempId: the temp id the page was given for this create (step 3 field; default is -id)
      { id: 1, method: 'POST', url: '/api/v1/warehouse/items/', body: { name: 'x', sync_id: 's1' },
        createdAt: now, retryCount: 0, status: 'pending', appScope: 'warehouse', tempId: TEMP_ID },
      { id: 2, method: 'PATCH', url: `/api/v1/warehouse/items/${TEMP_ID}/`, body: { name: 'y' },
        createdAt: now + 1, retryCount: 0, status: 'pending', appScope: 'warehouse' },
    ];
    const dbs = getAllOfflineDbs();
    for (const db of dbs) {
      const isWh = db.dbScope === 'warehouse';
      const mine = () => (isWh ? rows : []);
      vi.spyOn(db.syncQueue, 'where').mockImplementation((() => ({
        anyOf: (st: string[]) => ({
          sortBy: async () => mine().filter((r) => st.includes(r.status)).sort((a, b) => a.createdAt - b.createdAt),
          count: async () => mine().filter((r) => st.includes(r.status)).length,
        }),
      })) as any);
      vi.spyOn(db.syncQueue, 'update').mockImplementation((async (id: number, ch: any) => {
        const r = rows.find((x) => x.id === id);
        if (r && isWh) Object.assign(r, ch);
        return 1;
      }) as any);
      vi.spyOn(db.syncQueue, 'delete').mockImplementation((async (id: number) => {
        if (isWh) rows = rows.filter((x) => x.id !== id);
      }) as any);
      // no IndexedDB in this spec: the persisted opId → server id result is stubbed
      vi.spyOn(db.opResults, 'bulkPut').mockImplementation((async (rs: any[]) => rs[rs.length - 1]?.opId) as any);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // OFFLINE-FIRST step 3: green since step 3
  it('after the create row is accepted, a later PATCH on the temp id is sent to the real server id', async () => {
    const urls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((async (url: string) => {
      urls.push(String(url));
      return { ok: true, status: 201, json: async () => ({ id: 55 }) };
    }) as any);

    await runQueueSequential(network, undefined, undefined, undefined, { bypassGate: true });

    expect(urls.length).toBe(2);
    expect(urls[1]).toContain('/55/');
    expect(urls[1]).not.toContain(String(TEMP_ID));
  });
});
