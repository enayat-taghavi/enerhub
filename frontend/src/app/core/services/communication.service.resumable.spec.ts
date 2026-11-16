// @vitest-environment jsdom
import { indexedDB as fakeIndexedDB, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import Dexie from 'dexie';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController, TestRequest } from '@angular/common/http/testing';
import { of } from 'rxjs';

import { CommunicationService, isResumableChatFile } from './communication.service';
import { ImageCompressorService } from './image-compressor.service';
import { ConfigApiService } from '../api/config-api.service';
import { getChatOutbox } from './chat-outbox';
import { RESUMABLE_CHUNK_BYTES } from './offline/resumable-upload';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const MSG_URL = '/api/communications/messages/';
const ATT_URL = '/api/communications/messages/upload/';
const isUploads = (url: string) => /\/api\/uploads\//.test(url);
const SIZE = RESUMABLE_CHUNK_BYTES * 3;

const pdf = (size = SIZE, name = 'big.pdf') => new File([new Uint8Array(size)], name, { type: 'application/pdf' });

let uid = 500;

describe('CommunicationService chat files via the resumable engine (11-c)', () => {
  let service: CommunicationService;
  let httpMock: HttpTestingController;
  let me: number;

  beforeAll(() => {
    (Dexie as any).dependencies.indexedDB = fakeIndexedDB;
    (Dexie as any).dependencies.IDBKeyRange = FakeIDBKeyRange;
    (globalThis as any).indexedDB = fakeIndexedDB;
  });

  function boot() {
    TestBed.configureTestingModule({
      providers: [
        CommunicationService,
        ImageCompressorService,
        { provide: ConfigApiService, useValue: { getPublicConfig: () => of({ chat_enabled: true }) } },
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    service = TestBed.inject(CommunicationService);
    httpMock = TestBed.inject(HttpTestingController);
  }

  function reboot() {
    httpMock.match(() => true);
    service.disconnect();
    TestBed.resetTestingModule();
    boot();
  }

  beforeEach(() => {
    me = ++uid;
    sessionStorage.setItem('wh_access_token', 'tok');
    sessionStorage.setItem('wh_user_profile', JSON.stringify({ id: me }));
    boot();
  });

  afterEach(() => {
    httpMock.match(() => true);
    service.disconnect();
    TestBed.resetTestingModule();
    sessionStorage.clear();
  });

  async function next(match: (r: any) => boolean): Promise<TestRequest> {
    let req: TestRequest | undefined;
    await vi.waitFor(() => {
      const found = httpMock.match(match);
      expect(found.length).toBe(1);
      req = found[0];
    });
    return req!;
  }

  const okJson = (req: TestRequest, body: unknown, status = 200) => req.flush(JSON.stringify(body), { status, statusText: 'OK' });

  /** انبار موقت ساختگی: POST ساخت و PATCH تکه‌ها؛ تا `stopAfter` تکه جواب می‌دهد */
  async function serveUploads(opts: { start?: number; stopAfter?: number } = {}) {
    const create = await next(r => isUploads(r.url) && r.method === 'POST');
    const body = JSON.parse(create.request.body);
    let received = opts.start ?? 0;
    okJson(create, { received_bytes: received, status: received >= body.size ? 'complete' : 'receiving' }, 201);
    let patches = 0;
    const ranges: string[] = [];
    while (received < body.size) {
      const patch = await next(r => isUploads(r.url) && r.method === 'PATCH');
      ranges.push(patch.request.headers.get('Content-Range') || '');
      if (opts.stopAfter !== undefined && patches >= opts.stopAfter) {
        patch.error(new ProgressEvent('error'), { status: 0, statusText: 'Unknown Error' });
        return { body, ranges, cut: true };
      }
      patches++;
      received += (patch.request.body as Blob).size;
      okJson(patch, { received_bytes: received, status: received >= body.size ? 'complete' : 'receiving' });
    }
    return { body, ranges, cut: false };
  }

  async function postMessage(id = 'm1') {
    const req = await next(r => r.url === MSG_URL && r.method === 'POST');
    req.flush({ id, conversation: 'c1', text: '', attachments: [] });
    return req.request.body.client_temp_id as string;
  }

  it('picks the resumable path only for big non-image documents within the staging limit', () => {
    expect(isResumableChatFile(pdf())).toBe(true);
    expect(isResumableChatFile(pdf(SIZE, 'sheet.XLSX'))).toBe(true);
    expect(isResumableChatFile(new File([new Uint8Array(SIZE)], 'p.png', { type: 'image/png' }))).toBe(false);
    expect(isResumableChatFile(pdf(1000))).toBe(false);
    expect(isResumableChatFile(pdf(26 * 1024 * 1024))).toBe(false);
    expect(isResumableChatFile(new File([new Uint8Array(SIZE)], 'a.exe'))).toBe(false);
  });

  it('a small file keeps the direct multipart path', async () => {
    const p = service.sendMessage('c1', '', undefined, pdf(1000, 'small.pdf'));
    await postMessage();
    const up = await next(r => r.url === ATT_URL);
    expect(up.request.body instanceof FormData).toBe(true);
    up.flush({ id: 'a1', file_name: 'small.pdf' });
    await p;
  });

  it('uploads a big document in chunks, attaches it with file_upload_id and an idempotency key, then clears the outbox', async () => {
    const p = service.sendMessage('c1', '', undefined, pdf());
    const tempId = await postMessage();
    const { body, ranges } = await serveUploads();
    expect(ranges[0]).toBe(`bytes 0-${RESUMABLE_CHUNK_BYTES - 1}/${SIZE}`);
    const att = await next(r => r.url === ATT_URL);
    expect(att.request.body).toEqual({ file_upload_id: body.upload_id, message_id: 'm1' });
    expect(att.request.headers.get('Idempotency-Key')).toBe(`chat-att-${tempId}-0-${body.upload_id}`);
    att.flush({ id: 'a1', file_name: 'big.pdf' });
    await p;
    const sent = service.activeMessages$.value.find(m => m.client_temp_id === tempId);
    expect(sent?.delivery_status).toBe('sent');
    await vi.waitFor(async () => expect(await getChatOutbox(tempId)).toBeUndefined());
  });

  it('a cut keeps the file and its progress; after a reload the same upload id continues from the received byte', async () => {
    const p = service.sendMessage('c1', '', undefined, pdf());
    const tempId = await postMessage();
    const first = await serveUploads({ stopAfter: 1 });
    expect(first.cut).toBe(true);
    await p;
    const waiting = service.activeMessages$.value.find(m => m.client_temp_id === tempId);
    expect(waiting?.delivery_status).toBe('pending');
    expect(waiting?.waiting_network).toBe(true);
    let row: any;
    await vi.waitFor(async () => {
      row = await getChatOutbox(tempId);
      expect(row?.fileUploads?.[0]?.uploadedBytes).toBe(RESUMABLE_CHUNK_BYTES);
    });
    expect(row.fileUploads[0].uploadId).toBe(first.body.upload_id);
    // jsdom File is not structured-cloned by fake-indexeddb; the row still holds the file entry
    expect(row.files.map((x: any) => x.name)).toEqual(['big.pdf']);

    reboot();
    await (service as any).restoreOutbox();
    // fake-indexeddb under jsdom cannot clone the File's bytes; a real browser restores the same blob
    expect((service as any).pendingFiles.get(tempId)?.length).toBe(1);
    (service as any).pendingFiles.set(tempId, [pdf()]);
    const retry = service.retryMessage(tempId);
    await postMessage();
    const second = await serveUploads({ start: RESUMABLE_CHUNK_BYTES });
    expect(second.body.upload_id).toBe(first.body.upload_id);
    expect(second.ranges[0]).toBe(`bytes ${RESUMABLE_CHUNK_BYTES}-${RESUMABLE_CHUNK_BYTES * 2 - 1}/${SIZE}`);
    const att = await next(r => r.url === ATT_URL);
    expect(att.request.headers.get('Idempotency-Key')).toBe(`chat-att-${tempId}-0-${first.body.upload_id}`);
    att.flush({ id: 'a1', file_name: 'big.pdf' });
    await retry;
    await vi.waitFor(async () => expect(await getChatOutbox(tempId)).toBeUndefined());
  });

  it('a firm rejection of the attach keeps the message failed with its reason and the file in the outbox', async () => {
    const p = service.sendMessage('c1', '', undefined, pdf());
    const tempId = await postMessage();
    await serveUploads();
    const att = await next(r => r.url === ATT_URL);
    att.flush({ error: 'نوع فایل مجاز نیست' }, { status: 400, statusText: 'Bad Request' });
    await p;
    const failed = service.activeMessages$.value.find(m => m.client_temp_id === tempId);
    expect(failed?.delivery_status).toBe('failed');
    expect(failed?.failure_reason).toBe('نوع فایل مجاز نیست');
    await vi.waitFor(async () => {
      const row = await getChatOutbox(tempId);
      expect(row?.files.map((x: any) => x.name)).toEqual(['big.pdf']);
      expect(row?.autoRetry).toBe(false);
    });
  });

  it('a staged upload the server no longer has is uploaded again once with a new id', async () => {
    const p = service.sendMessage('c1', '', undefined, pdf());
    await postMessage();
    const first = await serveUploads();
    const att = await next(r => r.url === ATT_URL);
    att.flush({ file: ['x'], code: ['upload_not_found'] }, { status: 400, statusText: 'Bad Request' });
    const second = await serveUploads();
    expect(second.body.upload_id).not.toBe(first.body.upload_id);
    const att2 = await next(r => r.url === ATT_URL);
    expect(att2.request.body.file_upload_id).toBe(second.body.upload_id);
    // a fresh key: the stored 400 of the first key must not answer the new body with 409
    expect(att2.request.headers.get('Idempotency-Key')).not.toBe(att.request.headers.get('Idempotency-Key'));
    att2.flush({ id: 'a1', file_name: 'big.pdf' });
    await p;
  });
});
