// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { sendEntry } from './offline-queue-runner';
import { warehouseOfflineDb, SyncQueueEntry } from '../offline-db';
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

const okResponse = () => ({ ok: true, status: 200, json: async () => ({ id: 1 }) }) as any;

describe('offline queue proof: company and idempotency', () => {
  let rows: SyncQueueEntry[];

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    rows = [];
    vi.spyOn(warehouseOfflineDb.syncQueue, 'add').mockImplementation((async (e: SyncQueueEntry) => {
      rows.push(e);
      return rows.length;
    }) as any);
    vi.spyOn(warehouseOfflineDb.syncQueue, 'update').mockResolvedValue(1);
    vi.spyOn(warehouseOfflineDb.syncQueue, 'delete').mockResolvedValue(undefined as any);
    vi.spyOn(OfflineSyncService.getInstance(), 'refreshCounts').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    localStorage.clear();
  });

  // OFFLINE-FIRST step 1: green since step 1
  it('replays a row with the company that was active when it was queued', async () => {
    sessionStorage.setItem('active_company_id', 'A');
    const queued = await OfflineSyncService.getInstance().enqueue(
      'POST', '/api/v1/warehouse/items/', { name: 'x' }, { appScope: 'warehouse' }
    );
    sessionStorage.setItem('active_company_id', 'B');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResponse());
    await sendEntry(queued, warehouseOfflineDb);

    const headers = (fetchSpy.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers['X-Company-ID']).toBe('A');
  });

  // OFFLINE-FIRST step 1: green since step 1
  it('sends a stable non-empty Idempotency-Key on every replay of the same row', async () => {
    const entry: SyncQueueEntry = {
      id: 7, method: 'POST', url: '/api/v1/warehouse/items/', body: { name: 'x' },
      createdAt: Date.now(), retryCount: 0, status: 'pending', appScope: 'warehouse', userId: 42,
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResponse());
    await sendEntry(entry, warehouseOfflineDb);
    await sendEntry(entry, warehouseOfflineDb);

    const key = (i: number) =>
      ((fetchSpy.mock.calls[i][1] as RequestInit).headers as Record<string, string>)['Idempotency-Key'];
    expect(key(0)).toBeTruthy();
    expect(key(1)).toBe(key(0));
  });
});
