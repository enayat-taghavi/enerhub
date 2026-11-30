// @vitest-environment node
// node, not jsdom: fake-indexeddb clones Blobs with structuredClone, which keeps Node Blobs but empties jsdom ones.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  const g: any = globalThis;
  g.window ??= g;
  g.addEventListener ??= () => {};
  g.removeEventListener ??= () => {};
  g.dispatchEvent ??= () => true;
});

import { indexedDB as fakeIndexedDB, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import Dexie from 'dexie';
import { sendEntry } from './offline-queue-runner';
import { RESUMABLE_CHUNK_BYTES, stagedUploadFieldsFor } from './resumable-upload';
import { financeOfflineDb, warehouseOfflineDb, SyncQueueEntry } from '../offline-db';
import { OfflineSyncService } from '../offline-sync.service';
import { getModuleRegistry } from '../../modules/module-registry.service';

function createStorageMock() {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, val: string) => { store[key] = String(val); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
    get length() { return Object.keys(store).length; },
    key: (i: number) => Object.keys(store)[i] || null,
  };
}
if (!(globalThis as any).localStorage) (globalThis as any).localStorage = createStorageMock();
if (!(globalThis as any).sessionStorage) (globalThis as any).sessionStorage = createStorageMock();

const db = financeOfflineDb;
const ATTACH_URL = '/api/attachments/';
const network: any = { isBrowserOnline: true, reportServerReachable: () => {}, reportServerUnreachable: () => {} };
const BIG = 1024 * 1024 + 300 * 1024; // سه تکه
const bytes = new Uint8Array(BIG).map((_, i) => (i * 7) % 251);
let SHA = '';

interface ServerUpload { size: number; sha: string; received: number; status: string }

/** سرور ساختگی انبار موقت + نشانی کار اصلی */
function fakeServer(opts: {
  cutPatchNo?: number;
  patch5xxNo?: number;
  shaMismatchOnce?: boolean;
  createStatus?: number;
  business?: { status: number; body: any }[];
  startReceived?: number;
  staleCreate?: boolean;
} = {}) {
  const uploads = new Map<string, ServerUpload>();
  const calls: { url: string; method: string; headers: Record<string, string>; body: any }[] = [];
  let patchNo = 0;
  let mismatchSent = false;
  const business = [...(opts.business || [])];
  const reply = (status: number, body: any) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as any;
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init: any = {}) => {
    const url = String(input);
    const method = init.method || 'GET';
    calls.push({ url, method, headers: { ...(init.headers || {}) }, body: init.body });
    const m = url.match(/\/uploads\/([^/]*)\/?$/);
    if (url.includes('/uploads/') && method === 'POST') {
      if (opts.createStatus) return reply(opts.createStatus, { code: 'upload_file_rejected', detail: 'نوع فایل' });
      const b = JSON.parse(init.body);
      let u = uploads.get(b.upload_id);
      if (!u) {
        u = { size: b.size, sha: b.sha256, received: opts.startReceived || 0, status: 'receiving' };
        uploads.set(b.upload_id, u);
        return reply(201, { upload_id: b.upload_id, received_bytes: u.received, status: u.status });
      }
      return reply(200, { upload_id: b.upload_id, received_bytes: opts.staleCreate ? 0 : u.received, status: u.status });
    }
    if (m && method === 'PATCH') {
      patchNo += 1;
      if (opts.cutPatchNo === patchNo) throw new TypeError('Failed to fetch');
      if (opts.patch5xxNo === patchNo) return reply(502, null);
      const u = uploads.get(m[1]);
      if (!u) return reply(404, { code: 'upload_not_found' });
      const [, s, e] = (init.headers['Content-Range'] as string).match(/bytes (\d+)-(\d+)\//)!.map(Number);
      if (e < u.received) return reply(200, { received_bytes: u.received, status: u.status });
      if (s !== u.received) return reply(416, { code: 'range_mismatch', received_bytes: u.received });
      expect((init.body as Blob).size).toBe(e - s + 1);
      u.received = e + 1;
      if (u.received === u.size) {
        if (opts.shaMismatchOnce && !mismatchSent) {
          mismatchSent = true;
          u.received = 0;
          return reply(409, { code: 'sha256_mismatch', received_bytes: 0 });
        }
        u.status = 'complete';
      }
      return reply(200, { received_bytes: u.received, status: u.status });
    }
    const next = business.shift() || { status: 201, body: { id: 9 } };
    return reply(next.status, next.body);
  });
  return { spy, calls, uploads };
}

async function enqueueWith(size: number, url = ATTACH_URL, field = 'file'): Promise<SyncQueueEntry> {
  const blob = new Blob([size === BIG ? bytes : new Uint8Array(size)], { type: 'application/pdf' });
  return OfflineSyncService.getInstance().enqueue(
    'POST', url, { kind: 'zz_doc', id: '7' }, { appScope: 'finance', companyId: '42' },
    [{ field, order: 0, name: 'big.pdf', type: 'application/pdf', blob }]
  );
}

const fresh = async (id: number) => (await db.syncQueue.get(id))!;
const businessCalls = (calls: any[]) => calls.filter((c) => !c.url.includes('/uploads/'));
const uploadCalls = (calls: any[]) => calls.filter((c) => c.url.includes('/uploads/'));

describe('resumable upload of queued files (step 5b)', () => {
  beforeAll(async () => {
    SHA = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
      .map((b) => b.toString(16).padStart(2, '0')).join('');
    const deps = { indexedDB: fakeIndexedDB, IDBKeyRange: FakeIDBKeyRange };
    Object.assign((Dexie as any).dependencies, deps);
    for (const d of [warehouseOfflineDb, financeOfflineDb] as any[]) {
      d.close();
      d._deps = { ...d._deps, ...deps };
      await d.open();
    }
  });

  beforeEach(async () => {
    sessionStorage.clear();
    localStorage.clear();
    await Promise.all([db.syncQueue.clear(), db.syncErrors.clear(), db.queueFiles.clear(), db.opResults.clear()]);
    vi.spyOn(OfflineSyncService.getInstance(), 'refreshCounts').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a big file goes in 512 KB chunks, then the op carries file_upload_id; 2xx deletes row and file', async () => {
    const entry = await enqueueWith(BIG);
    const { calls } = fakeServer();
    expect(await sendEntry(entry, db, false, network)).toBe('sent');
    const ups = uploadCalls(calls);
    expect(ups.map((c) => c.method)).toEqual(['POST', 'PATCH', 'PATCH', 'PATCH']);
    const created = JSON.parse(ups[0].body);
    expect(created).toMatchObject({ name: 'big.pdf', size: BIG, sha256: SHA });
    expect(ups[1].headers['Content-Range']).toBe(`bytes 0-${RESUMABLE_CHUNK_BYTES - 1}/${BIG}`);
    for (const c of ups) {
      // تکه‌ها بی کلید یکتایی و با شرکت همان کار
      expect(c.headers['Idempotency-Key']).toBeUndefined();
      expect(c.headers['X-Company-ID']).toBe('42');
    }
    const [biz] = businessCalls(calls);
    const form = biz.body as FormData;
    expect(form.get('file_upload_id')).toBe(created.upload_id);
    expect(form.get('file')).toBeNull();
    expect(biz.headers['Idempotency-Key']).toBe(entry.opId);
    expect(await db.syncQueue.count()).toBe(0);
    expect(await db.queueFiles.count()).toBe(0);
  });

  it('a cut mid-upload keeps everything and the next run resumes from the server offset, not from zero', async () => {
    const entry = await enqueueWith(BIG);
    let server = fakeServer({ cutPatchNo: 2 });
    expect(await sendEntry(entry, db, false, network)).toBe('transport-failed');
    const [row] = await db.queueFiles.toArray();
    expect(row.uploadedBytes).toBe(RESUMABLE_CHUNK_BYTES);
    expect(row.uploadId).toBeTruthy();
    expect(row.blob.size).toBe(BIG);
    expect(await db.syncQueue.count()).toBe(1);
    const uploads = server.uploads;
    vi.restoreAllMocks();
    vi.spyOn(OfflineSyncService.getInstance(), 'refreshCounts').mockResolvedValue(undefined);
    server = fakeServer();
    for (const [k, v] of uploads) server.uploads.set(k, v);
    expect(await sendEntry(await fresh(entry.id!), db, false, network)).toBe('sent');
    const patches = uploadCalls(server.calls).filter((c) => c.method === 'PATCH');
    expect(patches[0].headers['Content-Range']).toBe(`bytes ${RESUMABLE_CHUNK_BYTES}-${2 * RESUMABLE_CHUNK_BYTES - 1}/${BIG}`);
    expect(patches).toHaveLength(2);
    expect(JSON.parse(uploadCalls(server.calls)[0].body).upload_id).toBe(row.uploadId);
  });

  it('416 jumps to the offset the server already has (stale offset on the device)', async () => {
    const entry = await enqueueWith(BIG);
    const { calls, uploads } = fakeServer({ staleCreate: true });
    // سرور بیش از آنچه دستگاه می‌داند گرفته است (پاسخ تکه گم شده بود)
    await db.queueFiles.toCollection().modify({ uploadId: 'u-1', sha256: SHA, uploadedBytes: 0 });
    uploads.set('u-1', { size: BIG, sha: SHA, received: RESUMABLE_CHUNK_BYTES, status: 'receiving' });
    expect(await sendEntry(entry, db, false, network)).toBe('sent');
    const patches = uploadCalls(calls).filter((c) => c.method === 'PATCH');
    expect(patches[0].headers['Content-Range']).toMatch(/^bytes 0-/);
    expect(patches[1].headers['Content-Range']).toMatch(new RegExp(`^bytes ${RESUMABLE_CHUNK_BYTES}-`));
    expect(patches).toHaveLength(3);
  });

  it('sha256 mismatch restarts from zero once, then succeeds', async () => {
    const entry = await enqueueWith(BIG);
    const { calls } = fakeServer({ shaMismatchOnce: true });
    expect(await sendEntry(entry, db, false, network)).toBe('sent');
    const ranges = uploadCalls(calls).filter((c) => c.method === 'PATCH').map((c) => c.headers['Content-Range']);
    expect(ranges.filter((r: string) => r.startsWith('bytes 0-'))).toHaveLength(2);
  });

  it('5xx on a chunk keeps the row and the file for a later retry', async () => {
    const entry = await enqueueWith(BIG);
    fakeServer({ patch5xxNo: 1 });
    expect(['server-error', 'transport-failed']).toContain(await sendEntry(entry, db, false, network));
    expect(await db.syncQueue.count()).toBe(1);
    expect(await db.queueFiles.count()).toBe(1);
  });

  it('explicit upload rejection (4xx) moves the op to syncErrors and keeps the file as rejected', async () => {
    const entry = await enqueueWith(BIG);
    const { calls } = fakeServer({ createStatus: 400 });
    expect(await sendEntry(entry, db, false, network)).toBe('rejected');
    expect(businessCalls(calls)).toHaveLength(0);
    expect(await db.syncQueue.count()).toBe(0);
    expect(await db.syncErrors.count()).toBe(1);
    const [row] = await db.queueFiles.toArray();
    expect(row.status).toBe('rejected');
    expect(row.blob.size).toBe(BIG);
  });

  it('business 400 upload_not_found (server purged) keeps the op queued and re-uploads next time', async () => {
    const entry = await enqueueWith(BIG);
    const firstOpId = entry.opId;
    fakeServer({ business: [{ status: 400, body: { file: ['x'], code: 'upload_not_found' } }] });
    expect(await sendEntry(entry, db, false, network)).toBe('server-error');
    expect(await db.syncErrors.count()).toBe(0);
    expect((await fresh(entry.id!)).status).toBe('failed');
    const [row] = await db.queueFiles.toArray();
    expect(row.uploadId).toBeUndefined();
    expect(row.blob.size).toBe(BIG);
    // سرور آن ۴۰۰ را زیر کلید قبلی نگه داشته؛ کلید تازه می‌گیرد و قبلی نام مستعار می‌شود
    const after = await fresh(entry.id!);
    expect(after.opId).not.toBe(firstOpId);
    expect(after.aliasOpIds).toContain(firstOpId);
    expect(after.filesKey).toBe(entry.filesKey);
    vi.restoreAllMocks();
    vi.spyOn(OfflineSyncService.getInstance(), 'refreshCounts').mockResolvedValue(undefined);
    const server = fakeServer();
    expect(await sendEntry(after, db, false, network)).toBe('sent');
    expect(businessCalls(server.calls)[0].headers['Idempotency-Key']).toBe(after.opId);
    expect(await db.queueFiles.count()).toBe(0);
  });

  it('small files and URLs without staged support stay on the simple multipart path', async () => {
    const small = await enqueueWith(2000);
    let server = fakeServer();
    expect(await sendEntry(small, db, false, network)).toBe('sent');
    expect(uploadCalls(server.calls)).toHaveLength(0);
    expect(((businessCalls(server.calls)[0].body as FormData).get('file') as File).size).toBe(2000);
    vi.restoreAllMocks();
    vi.spyOn(OfflineSyncService.getInstance(), 'refreshCounts').mockResolvedValue(undefined);
    const other = await enqueueWith(BIG, '/api/personnel/company-documents/', 'file');
    server = fakeServer();
    expect(await sendEntry(other, db, false, network)).toBe('sent');
    expect(uploadCalls(server.calls)).toHaveLength(0);
  });

  it('module patterns: create/update of the collection only, never custom actions', () => {
    const registry = getModuleRegistry();
    const real = registry.getAllModules();
    vi.spyOn(registry, 'getAllModules').mockReturnValue([
      ...real,
      { extensions: { offlineSync: { stagedUploadUrlPatterns: [{ urlRegex: '/petty-cash-transactions/(\\d+/)?$', fields: ['attachment'] }] } } } as any,
    ]);
    expect(stagedUploadFieldsFor('POST', '/api/personnel/petty-cash-transactions/')).toEqual(['attachment']);
    expect(stagedUploadFieldsFor('PATCH', '/api/personnel/petty-cash-transactions/12/?x=1')).toEqual(['attachment']);
    expect(stagedUploadFieldsFor('POST', '/api/personnel/petty-cash-transactions/12/request-charge/')).toEqual([]);
    expect(stagedUploadFieldsFor('DELETE', '/api/personnel/petty-cash-transactions/12/')).toEqual([]);
    expect(stagedUploadFieldsFor('POST', '/api/attachments/')).toEqual(['file']);
  });

  it('core task staged patterns match create and assignment action URLs and never workflow tasks', () => {
    const expected = ['voice', 'file_0', 'file_1', 'file_2', 'file_3', 'file_4', 'file_5', 'file_6', 'file_7', 'file_8', 'file_9'];
    expect(stagedUploadFieldsFor('POST', '/api/tasks/')).toEqual(expected);
    expect(stagedUploadFieldsFor('POST', '/api/tasks/12/assignments/34/action/')).toEqual(expected);
    expect(stagedUploadFieldsFor('POST', '/api/tasks/12/assignments/34/action/?foo=1')).toEqual(expected);
    expect(stagedUploadFieldsFor('POST', '/api/workflow/tasks/')).toEqual([]);
    expect(stagedUploadFieldsFor('POST', '/api/workflow/tasks/12/action/')).toEqual([]);
    expect(stagedUploadFieldsFor('POST', '/api/tasks/12/action/')).toEqual([]);
    expect(stagedUploadFieldsFor('GET', '/api/tasks/')).toEqual([]);
  });

  it('core archive staged patterns match /api/archive/documents/ create and update URLs only', () => {
    expect(stagedUploadFieldsFor('POST', '/api/archive/documents/')).toEqual(['file']);
    expect(stagedUploadFieldsFor('PATCH', '/api/archive/documents/42/')).toEqual(['file']);
    expect(stagedUploadFieldsFor('PUT', '/api/archive/documents/42/?x=1')).toEqual(['file']);
    expect(stagedUploadFieldsFor('POST', '/api/archive/documents/42/restore/')).toEqual([]);
    expect(stagedUploadFieldsFor('POST', '/api/archive/documents/42/new-version/')).toEqual([]);
    expect(stagedUploadFieldsFor('GET', '/api/archive/documents/')).toEqual([]);
  });
});
