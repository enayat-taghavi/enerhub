// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { financeOfflineDb, warehouseOfflineDb, isSensitiveConflictScope } from './offline-db';
import { fakeModule, useFakeModules } from '../modules/testing/fake-modules';

describe('OfflineDatabase schema and indexing specifications', () => {
  it('should include project_id as an indexed key in financeOfflineDb attendanceRecords table', () => {
    expect(financeOfflineDb.attendanceRecords).toBeDefined();
    const indexes = financeOfflineDb.attendanceRecords.schema.indexes;
    const indexNames = indexes.map(idx => idx.name);
    
    expect(indexNames).toContain('project_id');
    expect(indexNames).toContain('date');
    expect(indexNames).toContain('status');
  });

  it('should include project_id as an indexed key in warehouseOfflineDb attendanceRecords table', () => {
    expect(warehouseOfflineDb.attendanceRecords).toBeDefined();
    const indexes = warehouseOfflineDb.attendanceRecords.schema.indexes;
    const indexNames = indexes.map(idx => idx.name);
    
    expect(indexNames).toContain('project_id');
  });

  it('should find project_id index in table schema indexes', () => {
    const hasIndexInFinance = financeOfflineDb.attendanceRecords.schema.indexes.some(idx => idx.name === 'project_id');
    const hasIndexInWarehouse = warehouseOfflineDb.attendanceRecords.schema.indexes.some(idx => idx.name === 'project_id');

    expect(hasIndexInFinance).toBe(true);
    expect(hasIndexInWarehouse).toBe(true);
  });
});

// with two fake modules; the same check for the real modules: cross-module-specs/offline-scope.characterization.spec.ts
describe('isSensitiveConflictScope (offlineSync.sensitiveConflicts of the owning module)', () => {
  const offlineSync = (scopeKind: string, extra: Record<string, unknown> = {}) => ({
    scopeKind,
    dbName: `WarehouseOfflineDB_${scopeKind}`,
    scopeAliases: [`${scopeKind}_alias`],
    queueUrlPatterns: [`/${scopeKind}/`],
    activePathPatterns: [`/app/${scopeKind}`],
    appRoutePrefixes: [`/app/${scopeKind}`],
    ...extra,
  });
  let restore: () => void;

  beforeEach(() => {
    restore = useFakeModules(
      fakeModule('sens_mod', { extensions: { offlineSync: offlineSync('sens_mod', { sensitiveConflicts: true }) } }),
      fakeModule('plain_mod', { extensions: { offlineSync: offlineSync('plain_mod') } }),
    );
  });

  afterEach(() => restore());

  it('is true for the scope that declares it and its aliases, false for other, unknown and empty scopes', () => {
    expect(isSensitiveConflictScope('sens_mod')).toBe(true);
    expect(isSensitiveConflictScope('sens_mod_alias')).toBe(true);
    expect(isSensitiveConflictScope('SENS_MOD')).toBe(true);
    expect(isSensitiveConflictScope('plain_mod')).toBe(false);
    expect(isSensitiveConflictScope('plain_mod_alias')).toBe(false);
    expect(isSensitiveConflictScope('no_such_scope')).toBe(false);
    expect(isSensitiveConflictScope(null)).toBe(false);
  });
});
