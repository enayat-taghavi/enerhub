/**
 * "The server changed after this moment" (live updates plan, 23 Nov 2026).
 *
 * API GETs answer from the offline cache first (stale-while-revalidate). After a live event, or a reconnect or
 * return to the app, that cached copy is known to be older than the server, so a page's silent reload would paint
 * the old list again. The socket marks the moment here; the offline interceptor then fetches any cache entry
 * written before it from the network first and falls back to the cache only when the server is unreachable.
 * Nothing is ever deleted from the cache.
 */
let changedAt = 0;

export function markServerDataChanged(at: number = Date.now()): void {
  if (at > changedAt) changedAt = at;
}

/** Was this cache entry written before the last known server change */
export function cachedBeforeServerChange(cachedAt: number | null | undefined): boolean {
  return changedAt > 0 && (typeof cachedAt !== 'number' || cachedAt < changedAt);
}

/** For tests only */
export function resetServerChangeMark(): void {
  changedAt = 0;
}
