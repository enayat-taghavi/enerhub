// @vitest-environment jsdom
import { indexedDB as fakeIndexedDB, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { describe, it, expect, beforeAll } from 'vitest';
import Dexie from 'dexie';
import { OfflineDatabase } from './offline-db';

// Full previous-version schema of each scope (finance v4, warehouse v9).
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
  opResults: 'opId, tempId',
};

const OLD_ROWS = [
  { method: 'POST', url: '/api/personnel/expense-invoices/', body: { amount: 10 }, createdAt: 1, retryCount: 0,
    status: 'pending', userId: 5, appScope: 'finance', opId: 'op-a', companyId: '3', labelFa: 'x',
    dependsOn: ['op-0'] },
  { method: 'PATCH', url: '/api/personnel/expense-invoices/-1/', body: { amount: 11 }, createdAt: 2, retryCount: 2,
    status: 'failed', lastError: 'x', userId: 5, appScope: 'finance', opId: 'op-b' },
];

async function seedOldVersion(name: string, version: number): Promise<void> {
  const old = new Dexie(name);
  old.version(version).stores(STORES);
  await old.open();
  await old.table('syncQueue').bulkAdd(OLD_ROWS.map((r) => ({ ...r })));
  await old.table('syncErrors').add({ method: 'POST', url: '/x/', body: {}, statusCode: 400, failedAt: 1, dismissed: 0, opId: 'op-z' });
  await old.table('opResults').put({ opId: 'op-0', tempId: -1, serverId: 9, doneAt: 1 });
  await old.table('photoQueue').add({ status: 'pending', createdAt: 1, userId: 5, itemId: 1, syncId: 's', blob: new Blob(['p']) });
  old.close();
}

async function expectUpgradeAddsQueueFiles(name: string, scope: string, oldVersion: number) {
  await seedOldVersion(name, oldVersion);

  const db = new OfflineDatabase(name, scope);
  await db.open();
  const rows = await db.syncQueue.orderBy('createdAt').toArray();
  // No queued row lost and no field changed.
  expect(rows.map(({ id, ...rest }) => rest)).toEqual(OLD_ROWS);
  expect(await db.syncErrors.count()).toBe(1);
  expect((await db.opResults.get('op-0'))?.serverId).toBe(9);
  expect(await db.photoQueue.count()).toBe(1);
  // New empty table, usable by filesKey.
  expect(await db.queueFiles.count()).toBe(0);
  await db.queueFiles.add({
    filesKey: 'fk', field: 'receipt', order: 0, name: 'r.pdf', type: 'application/pdf', size: 3,
    blob: new Blob(['abc']), status: 'pending', createdAt: 1,
  });
  db.close();

  const again = new OfflineDatabase(name, scope);
  expect(await again.queueFiles.where('filesKey').equals('fk').count()).toBe(1);
  expect(await again.syncQueue.count()).toBe(OLD_ROWS.length);
  again.close();
}

describe('offline-db queueFiles upgrade (non-destructive)', () => {
  beforeAll(() => {
    (Dexie as any).dependencies.indexedDB = fakeIndexedDB;
    (Dexie as any).dependencies.IDBKeyRange = FakeIDBKeyRange;
  });

  it('finance v4 → v5 keeps every queued row and adds an empty queueFiles table', async () => {
    await expectUpgradeAddsQueueFiles('of4_upgrade_finance', 'finance', 4);
  });

  it('warehouse v9 → v10 keeps every queued row and adds an empty queueFiles table', async () => {
    await expectUpgradeAddsQueueFiles('of4_upgrade_warehouse', 'warehouse', 9);
  });
});
