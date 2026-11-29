import { DEVICE_ID_KEY, getDeviceId, randomUuid, resetDeviceIdCacheForTest } from './device-id';

describe('device-id', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
    });
    resetDeviceIdCacheForTest();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('randomUuid returns a v4 UUID', () => {
    expect(randomUuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('creates one id, stores it and keeps it after the cache resets (survives logout and reload)', () => {
    const first = getDeviceId();
    expect(localStorage.getItem(DEVICE_ID_KEY)).toBe(first);
    resetDeviceIdCacheForTest();
    expect(getDeviceId()).toBe(first);
  });

  it('replaces a malformed stored value', () => {
    localStorage.setItem(DEVICE_ID_KEY, 'bad id!');
    const id = getDeviceId();
    expect(id).not.toBe('bad id!');
    expect(id).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  });
});
