// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getAllOfflineDbs, SyncQueueEntry } from '../offline-db';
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

const network: any = {
  isBrowserOnline: true,
  reportServerReachable: () => {},
  reportServerUnreachable: () => {},
};

/** Exclusive-by-name Web Locks fake (supports ifAvailable). */
function installFakeLocks() {
  const held = new Set<string>();
  const waiters = new Map<string, Array<() => void>>();
  const request = async (name: string, a: any, b?: any) => {
    const opts = typeof a === 'function' ? {} : a;
    const cb = typeof a === 'function' ? a : b;
    if (held.has(name)) {
      if (opts.ifAvailable) return cb(null);
      await new Promise<void>((res) => {
        const q = waiters.get(name) ?? [];
        q.push(res);
        waiters.set(name, q);
      });
    }
    held.add(name);
    try {
      return await cb({ name });
    } finally {
      held.delete(name);
      waiters.get(name)?.shift()?.();
    }
  };
  Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
}

describe('offline queue proof: two tabs share one queue', () => {
  let rows: SyncQueueEntry[];

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    installFakeLocks();
    const now = Date.now();
    rows = [1, 2, 3].map((i) => ({
      id: i, method: 'POST', url: `/api/v1/warehouse/items/?n=${i}`, body: { n: i },
      createdAt: now + i, retryCount: 0, status: 'pending' as const, appScope: 'warehouse' as const,
    }));
    for (const db of getAllOfflineDbs()) {
      const isWh = db.dbScope === 'warehouse';
      const mine = () => (isWh ? rows : []);
      vi.spyOn(db.syncQueue, 'where').mockImplementation((() => ({
        anyOf: (st: string[]) => ({
          sortBy: async () => mine().filter((r) => st.includes(r.status)).map((r) => ({ ...r })),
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
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (navigator as any).locks;
  });

  // Defect K13 settled in step 0: NOT a defect. runQueueSequential has one production caller,
  // OfflineSyncService.processQueue, which takes the Web Lock with ifAvailable. Kept as a regression test.
  it('processQueue (Web Locks guarded) fetches each row exactly once when two tabs flush together', async () => {
    const svc = OfflineSyncService.getInstance();
    vi.spyOn(svc, 'refreshCounts').mockResolvedValue(undefined);
    vi.spyOn((svc as any).photoQueue, 'flush').mockResolvedValue({ status: 'nothing-to-send' });
    vi.spyOn((svc as any).network, 'isBrowserOnline', 'get').mockReturnValue(true);
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((async (url: string) => {
      calls.push(String(url));
      await new Promise((r) => setTimeout(r, 5));
      return { ok: true, status: 200, json: async () => ({ id: 1 }) };
    }) as any);

    await Promise.all([svc.processQueue({ bypassGate: true }), svc.processQueue({ bypassGate: true })]);

    expect(calls.length).toBe(3);
    expect(new Set(calls).size).toBe(3);
  });
});
