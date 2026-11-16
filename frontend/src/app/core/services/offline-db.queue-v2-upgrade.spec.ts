// @vitest-environment jsdom
import { indexedDB as fakeIndexedDB, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { describe, it, expect, beforeAll } from 'vitest';
import Dexie from 'dexie';
import { OfflineDatabase } from './offline-db';

// Full previous-version schema of each scope (finance v2, warehouse v7: same table set as the class declares).
const STORES = {
  syncQueue: '++id, status, createdAt, userId, entitySyncId, appScope',
  apiCache: 'url, expiresAt, appScope',
  syncErrors: '++id, failedAt, dismissed, userId, appScope',
  countTasks: 'sync_id, id, warehouse_id, status, updated_at',
  items: 'sync_id, id, warehouse_id, fa_unic_code, updated_at',
  dynamicFields: 'sync_id, id, warehouse_id, updated_at',
  syncCursors: 'key, userId, warehouseId',
  docTasks: 'sync_id, id, warehouse_id, status, updated_at',
  photoQueue: '++id, status, createdAt, userId, itemId, syncId',
  attendanceRecords: 'id, project_id, sync_id, personnel_id, date, status, updated_at',
};

const OLD_ROWS = [
  { method: 'POST', url: '/api/personnel/expense-invoices/', body: { amount: 10 }, createdAt: 1, retryCount: 0,
    status: 'pending', userId: 5, appScope: 'finance', entitySyncId: 's-1' },
  { method: 'PATCH', url: '/api/personnel/expense-invoices/9/', body: { amount: 11 }, createdAt: 2, retryCount: 3,
    status: 'failed', lastError: 'x', userId: 5, appScope: 'finance' },
  { method: 'DELETE', url: '/api/personnel/expense-invoices/8/', body: null, createdAt: 3, retryCount: 0,
    status: 'sending', userId: 6, appScope: 'finance' },
];

async function seedOldVersion(name: string, version: number): Promise<void> {
  const old = new Dexie(name);
  old.version(version).stores(STORES);
  await old.open();
  await old.table('syncQueue').bulkAdd(OLD_ROWS.map((r) => ({ ...r })));
  await old.table('syncErrors').add({ method: 'POST', url: '/x/', body: {}, statusCode: 400, failedAt: 1, dismissed: 0 });
  await old.table('apiCache').put({ url: '/api/a/', data: { v: 1 }, expiresAt: 1 });
  old.close();
}

async function expectUpgradeKeepsEverything(name: string, scope: string, oldVersion: number) {
  await seedOldVersion(name, oldVersion);

  const db = new OfflineDatabase(name, scope);
  await db.open();
  const rows = await db.syncQueue.orderBy('createdAt').toArray();

  // No row lost and no field changed.
  expect(rows.length).toBe(OLD_ROWS.length);
  rows.forEach((row, i) => {
    const { id, opId, ...rest } = row as any;
    expect(rest).toEqual(OLD_ROWS[i]);
    expect(typeof opId).toBe('string');
    expect(opId.length).toBeGreaterThan(8);
    expect((row as any).companyId).toBeUndefined();
  });
  expect(new Set(rows.map((r) => r.opId)).size).toBe(rows.length);
  // Other tables untouched.
  expect(await db.syncErrors.count()).toBe(1);
  expect(await db.apiCache.count()).toBe(1);
  db.close();
}

describe('offline-db queue v2 upgrade (non-destructive)', () => {
  beforeAll(() => {
    // jsdom has no IndexedDB; Dexie reads its dependencies at open time.
    (Dexie as any).dependencies.indexedDB = fakeIndexedDB;
    (Dexie as any).dependencies.IDBKeyRange = FakeIDBKeyRange;
  });

  it('finance v2 → v3 keeps every queued row and gives each a stable opId', async () => {
    await expectUpgradeKeepsEverything('of1_upgrade_finance', 'finance', 2);
  });

  it('warehouse v7 → v8 keeps every queued row and gives each a stable opId', async () => {
    await expectUpgradeKeepsEverything('of1_upgrade_warehouse', 'warehouse', 7);
  });

  it('a reopened upgraded db keeps the same opIds', async () => {
    const name = 'of1_upgrade_reopen';
    await seedOldVersion(name, 2);
    const a = new OfflineDatabase(name, 'finance');
    const first = (await a.syncQueue.toArray()).map((r) => r.opId);
    a.close();
    const b = new OfflineDatabase(name, 'finance');
    const second = (await b.syncQueue.toArray()).map((r) => r.opId);
    b.close();
    expect(second).toEqual(first);
  });
});
