// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createViewedFileCache } from './viewed-file-cache';

/** in-memory Cache Storage (jsdom has no `caches`) */
function installFakeCaches() {
  const store = new Map<string, Blob>();
  const cache = {
    put: vi.fn(async (key: string, res: Response) => { store.set(key, await res.blob()); }),
    match: vi.fn(async (key: string) => (store.has(key) ? new Response(store.get(key)!) : undefined)),
    delete: vi.fn(async (key: string) => store.delete(key)),
  };
  vi.stubGlobal('caches', { open: vi.fn(async () => cache) });
  return { store, cache };
}

const cfg = {
  cacheName: 'test-files',
  keyPrefix: '/__test__',
  indexKey: 'test_index',
  maxEntries: 5,
  maxBytes: 10,
  maxAgeMs: 1000,
  defaultType: 'application/octet-stream',
};

describe('viewed-file-cache', () => {
  beforeEach(() => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
      setItem: (k: string, v: string) => { mem.set(k, String(v)); },
      removeItem: (k: string) => { mem.delete(k); },
      clear: () => mem.clear(),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is a no-op without Cache Storage or without a user', async () => {
    vi.stubGlobal('caches', undefined);
    const c = createViewedFileCache(cfg);
    await expect(c.put(1, 'a', new Blob(['x']))).resolves.toBeUndefined();
    expect(await c.get(1, 'a')).toBeNull();
    installFakeCaches();
    await c.put(null, 'a', new Blob(['x']));
    expect(await c.has(null, 'a')).toBe(false);
  });

  it('keeps copies per user and keeps the old key format', async () => {
    const { store } = installFakeCaches();
    const c = createViewedFileCache(cfg);
    await c.put(7, 'f1', new Blob(['abc']));
    expect([...store.keys()]).toEqual(['/__test__/7/f1']);
    expect(await c.has(7, 'f1')).toBe(true);
    expect(await c.get(8, 'f1')).toBeNull();
  });

  it('evicts entries older than the max age only when a new file is stored', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-10T00:00:00Z'));
    const { store } = installFakeCaches();
    const c = createViewedFileCache(cfg);
    await c.put(1, 'old', new Blob(['a']));
    vi.setSystemTime(new Date('2026-11-10T00:00:05Z'));
    // reading never deletes, even when old
    expect(await c.get(1, 'old')).not.toBeNull();
    await c.put(1, 'new', new Blob(['b']));
    expect(store.has('/__test__/1/old')).toBe(false);
    expect(store.has('/__test__/1/new')).toBe(true);
  });

  it('evicts the oldest entries over the byte cap and skips a single file bigger than the cap', async () => {
    const { store } = installFakeCaches();
    const c = createViewedFileCache(cfg);
    await c.put(1, 'a', new Blob(['12345']));
    await c.put(1, 'b', new Blob(['12345']));
    await c.put(1, 'c', new Blob(['123']));
    expect(store.has('/__test__/1/a')).toBe(false);
    expect(store.has('/__test__/1/b')).toBe(true);
    expect(store.has('/__test__/1/c')).toBe(true);
    await c.put(1, 'huge', new Blob(['12345678901']));
    expect(store.has('/__test__/1/huge')).toBe(false);
    expect(store.size).toBe(2);
  });

  it('evicts the oldest entry over the count cap', async () => {
    const { store } = installFakeCaches();
    const c = createViewedFileCache({ ...cfg, maxBytes: undefined });
    for (let i = 0; i < 6; i++) await c.put(1, `f${i}`, new Blob(['x']));
    expect(store.size).toBe(5);
    expect(store.has('/__test__/1/f0')).toBe(false);
  });
});
