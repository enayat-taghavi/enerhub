// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

vi.hoisted(() => {
  const g: any = globalThis;
  g.window ??= g;
  g.addEventListener ??= () => {};
  g.removeEventListener ??= () => {};
});

import { RESUMABLE_CHUNK_BYTES, ResumableFileRow, uploadResumableFile } from './resumable-upload';

const reply = (status: number, body: any) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as any;

/** انبار موقت ساختگی: POST می‌سازد (با received از پیش)، PATCH تکه را می‌پذیرد؛ cutAt = قطع پس از n تکه */
function server(opts: { received?: number; cutAt?: number } = {}) {
  let received = opts.received ?? 0;
  let size = 0;
  let patches = 0;
  const fetchFn = vi.fn(async (_url: string, init: any) => {
    if (init.method === 'POST') {
      size = JSON.parse(init.body).size;
      return reply(201, { received_bytes: received, status: received >= size ? 'complete' : 'receiving' });
    }
    patches++;
    if (opts.cutAt !== undefined && patches > opts.cutAt) throw new TypeError('Failed to fetch');
    received += (init.body as Blob).size;
    return reply(200, { received_bytes: received, status: received >= size ? 'complete' : 'receiving' });
  });
  return { fetchFn };
}

const file = (n: number): ResumableFileRow & { tempId: string } =>
  ({ tempId: 't1', name: 'big.pdf', blob: new Blob([new Uint8Array(n)]) });

describe('uploadResumableFile — engine outside the queue table (step 11-c)', () => {
  it('persists id and checksum before the first request, then every offset, and reports progress', async () => {
    const { fetchFn } = server();
    const persist = vi.fn(async (_c: any) => undefined);
    const progress: number[] = [];
    const row = file(RESUMABLE_CHUNK_BYTES * 2 + 10);
    const out = await uploadResumableFile(row, persist, { Authorization: 'Bearer x' }, {
      fetchFn: fetchFn as any, sha256Fn: async () => 'a'.repeat(64), onProgress: (_r, b) => progress.push(b),
    });
    expect(out).toEqual({ kind: 'done', uploadId: row.uploadId });
    expect(persist.mock.calls[0][0]).toEqual({ sha256: 'a'.repeat(64), uploadId: row.uploadId, uploadedBytes: 0 });
    expect(progress[progress.length - 1]).toBe(RESUMABLE_CHUNK_BYTES * 2 + 10);
    expect(row.uploadedBytes).toBe(RESUMABLE_CHUNK_BYTES * 2 + 10);
  });

  it('a cut connection keeps the offset and the next run continues from it with the same upload id', async () => {
    const row = file(RESUMABLE_CHUNK_BYTES * 3);
    const persist = vi.fn(async (_c: any) => undefined);
    const first = server({ cutAt: 1 });
    await expect(uploadResumableFile(row, persist, {}, { fetchFn: first.fetchFn as any, sha256Fn: async () => 'b'.repeat(64) }))
      .rejects.toThrow();
    expect(row.uploadedBytes).toBe(RESUMABLE_CHUNK_BYTES);
    const id = row.uploadId;
    const second = server({ received: RESUMABLE_CHUNK_BYTES });
    const out = await uploadResumableFile(row, persist, {}, { fetchFn: second.fetchFn as any });
    expect(out).toEqual({ kind: 'done', uploadId: id });
    // only the two missing chunks were sent again
    expect(second.fetchFn.mock.calls.filter((c: any[]) => c[1].method === 'PATCH').length).toBe(2);
  });
});
