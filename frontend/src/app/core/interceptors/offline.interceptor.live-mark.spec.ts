// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { firstValueFrom, of, throwError } from 'rxjs';
import { HttpErrorResponse, HttpRequest, HttpResponse } from '@angular/common/http';
import { offlineInterceptor, FORCE_NETWORK_REFRESH } from './offline.interceptor';
import { NetworkStatusService } from '../services/network-status.service';
import { OfflineSyncService } from '../services/offline-sync.service';
import { markServerDataChanged, resetServerChangeMark, cachedBeforeServerChange } from '../http/server-change-mark';

/**
 * Live updates plan (23 Nov 2026): after a live event the page's silent reload must not paint the older cached
 * copy (stale-while-revalidate); a cache entry written before the event is fetched from the network first.
 */
const URL_ = '/api/personnel/expense-invoices/?page=1';
const CACHED = { results: [{ id: 1 }], count: 1 };
const FRESH = { results: [{ id: 2 }, { id: 1 }], count: 2 };

function setup(cachedAt: number) {
  const network = {
    isBrowserOnline: true,
    reportServerReachable: vi.fn(),
    reportServerUnreachable: vi.fn(),
  };
  vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue(network as any);
  const sync = {
    getCachedEntry: vi.fn(async () => ({ response: CACHED, cachedAt, isStale: false })),
    getQueueEntries: vi.fn(async () => []),
    cacheResponse: vi.fn(async () => {}),
    notifyDataUpdated: vi.fn(),
  };
  vi.spyOn(OfflineSyncService, 'getInstance').mockReturnValue(sync as any);
  return { network, sync };
}

describe('offline interceptor after a live event (server change mark)', () => {
  afterEach(() => {
    resetServerChangeMark();
    vi.restoreAllMocks();
  });

  it('a cache entry older than the last live event comes from the network, and is cached again', async () => {
    const { sync } = setup(1_000);
    markServerDataChanged(2_000);
    const next = vi.fn(() => of(new HttpResponse({ status: 200, body: FRESH })));
    const res = await firstValueFrom(offlineInterceptor(new HttpRequest('GET', URL_), next));
    expect(next).toHaveBeenCalledTimes(1);
    expect((res as HttpResponse<any>).body).toEqual(FRESH);
    expect(sync.cacheResponse).toHaveBeenCalledWith(expect.any(String), FRESH);
  });

  it('a cache entry written after the last live event is still served first (stale-while-revalidate)', async () => {
    setup(3_000);
    markServerDataChanged(2_000);
    const next = vi.fn(() => of(new HttpResponse({ status: 200, body: FRESH })));
    const res = await firstValueFrom(offlineInterceptor(new HttpRequest('GET', URL_), next));
    expect((res as HttpResponse<any>).body).toEqual(CACHED);
  });

  it('server unreachable: the older cached copy is shown and nothing is removed', async () => {
    const { sync } = setup(1_000);
    markServerDataChanged(2_000);
    const next = vi.fn(() => throwError(() => new HttpErrorResponse({ status: 0 })));
    const res = await firstValueFrom(offlineInterceptor(new HttpRequest('GET', URL_), next));
    expect((res as HttpResponse<any>).body).toEqual(CACHED);
    expect(sync.cacheResponse).not.toHaveBeenCalled();
  });

  it('a server error (not unreachable) is passed to the page as before FORCE_NETWORK_REFRESH did', async () => {
    setup(1_000);
    markServerDataChanged(2_000);
    const next = vi.fn(() => throwError(() => new HttpErrorResponse({ status: 403 })));
    await expect(firstValueFrom(offlineInterceptor(new HttpRequest('GET', URL_), next))).rejects.toMatchObject({ status: 403 });
    expect(FORCE_NETWORK_REFRESH).toBeTruthy();
  });

  it('no live event yet: nothing counts as older', () => {
    expect(cachedBeforeServerChange(1)).toBe(false);
    markServerDataChanged(5);
    expect(cachedBeforeServerChange(1)).toBe(true);
    expect(cachedBeforeServerChange(9)).toBe(false);
  });
});
