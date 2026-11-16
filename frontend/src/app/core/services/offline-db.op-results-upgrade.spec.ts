// @vitest-environment jsdom
import { indexedDB as fakeIndexedDB, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { describe, it, expect, beforeAll } from 'vitest';
import Dexie from 'dexie';
import { OfflineDatabase } from './offline-db';

// Full previous-version schema of each scope (finance v3, warehouse v8: same table set as the class declares).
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
    status: 'pending', userId: 5, appScope: 'finance', opId: 'op-a', companyId: '3', labelFa: 'x' },
  { method: 'PATCH', url: '/api/personnel/expense-invoices/-1/', body: { amount: 11 }, createdAt: 2, retryCount: 2,
    status: 'failed', lastError: 'x', userId: 5, appScope: 'finance', opId: 'op-b' },
];

async function seedOldVersion(name: string, version: number): Promise<void> {
  const old = new Dexie(name);
  old.version(version).stores(STORES);
  await old.open();
  await old.table('syncQueue').bulkAdd(OLD_ROWS.map((r) => ({ ...r })));
  await old.table('syncErrors').add({ method: 'POST', url: '/x/', body: {}, statusCode: 400, failedAt: 1, dismissed: 0, opId: 'op-z' });
  await old.table('apiCache').put({ url: '/api/a/', data: { v: 1 }, expiresAt: 1 });
  old.close();
}

async function expectUpgradeAddsOpResults(name: string, scope: string, oldVersion: number) {
  await seedOldVersion(name, oldVersion);

  const db = new OfflineDatabase(name, scope);
  await db.open();
  const rows = await db.syncQueue.orderBy('createdAt').toArray();
  // No queued row lost and no field changed (opIds kept as they were).
  expect(rows.map(({ id, ...rest }) => rest)).toEqual(OLD_ROWS);
  expect(await db.syncErrors.count()).toBe(1);
  expect(await db.apiCache.count()).toBe(1);
  // New empty table, usable by opId and by tempId.
  expect(await db.opResults.count()).toBe(0);
  await db.opResults.put({ opId: 'op-a', tempId: -1, serverId: 77, doneAt: 1 });
  expect((await db.opResults.get('op-a'))?.serverId).toBe(77);
  expect((await db.opResults.where('tempId').equals(-1).first())?.opId).toBe('op-a');
  db.close();

  // The stored result survives a reopen (page reload).
  const again = new OfflineDatabase(name, scope);
  expect((await again.opResults.get('op-a'))?.serverId).toBe(77);
  expect(await again.syncQueue.count()).toBe(OLD_ROWS.length);
  again.close();
}

describe('offline-db opResults upgrade (non-destructive)', () => {
  beforeAll(() => {
    // jsdom has no IndexedDB; Dexie reads its dependencies at open time.
    (Dexie as any).dependencies.indexedDB = fakeIndexedDB;
    (Dexie as any).dependencies.IDBKeyRange = FakeIDBKeyRange;
  });

  it('finance v3 → v4 keeps every queued row and adds an empty opResults table', async () => {
    await expectUpgradeAddsOpResults('of3_upgrade_finance', 'finance', 3);
  });

  it('warehouse v8 → v9 keeps every queued row and adds an empty opResults table', async () => {
    await expectUpgradeAddsOpResults('of3_upgrade_warehouse', 'warehouse', 8);
  });
});
