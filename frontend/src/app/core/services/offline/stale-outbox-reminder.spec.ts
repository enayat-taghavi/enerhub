// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { STALE_OUTBOX_MS, findStaleOutboxIds, remindStaleOutbox } from './stale-outbox-reminder';
import type { OfflineDatabase } from '../offline-db';

function fakeDb(name: string, rows: { id?: number; userId?: number; createdAt: number }[]): OfflineDatabase {
  return {
    name,
    syncQueue: {
      where: (field: string) => ({
        below: (limit: number) => ({
          toArray: async () => rows.filter((r) => field === 'createdAt' && r.createdAt < limit),
        }),
      }),
    },
  } as unknown as OfflineDatabase;
}

const NOW = Date.parse('2026-11-10T12:00:00Z');
const OLD = NOW - STALE_OUTBOX_MS - 1;

describe('stale-outbox-reminder', () => {
  beforeEach(() => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
      setItem: (k: string, v: string) => { mem.set(k, String(v)); },
      removeItem: (k: string) => { mem.delete(k); },
      clear: () => mem.clear(),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('finds only jobs older than 6 hours of the same user', async () => {
    const db = fakeDb('finance', [
      { id: 1, userId: 5, createdAt: OLD },
      { id: 2, userId: 5, createdAt: NOW - 1000 },
      { id: 3, userId: 9, createdAt: OLD },
    ]);
    expect(await findStaleOutboxIds(5, NOW, [db])).toEqual(['finance:1']);
  });

  it('reminds once per job and again only for a new stale job, never touching the queue', async () => {
    const rows = [{ id: 1, userId: 5, createdAt: OLD }];
    const db = fakeDb('finance', rows);
    const notify = vi.fn();
    expect(await remindStaleOutbox(notify, { userId: 5, now: NOW, dbs: [db] })).toBe(1);
    expect(notify).toHaveBeenCalledWith(1);
    expect(await remindStaleOutbox(notify, { userId: 5, now: NOW, dbs: [db] })).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
    rows.push({ id: 2, userId: 5, createdAt: OLD });
    expect(await remindStaleOutbox(notify, { userId: 5, now: NOW, dbs: [db] })).toBe(1);
    expect(notify).toHaveBeenLastCalledWith(2);
    expect(rows).toHaveLength(2);
  });

  it('a broken database does not stop the others', async () => {
    const broken = { name: 'x', syncQueue: { where: () => { throw new Error('closed'); } } } as unknown as OfflineDatabase;
    const db = fakeDb('finance', [{ id: 4, createdAt: OLD }]);
    expect(await findStaleOutboxIds(5, NOW, [broken, db])).toEqual(['finance:4']);
  });
});
