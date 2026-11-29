// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { HttpContext, HttpRequest, HttpResponse } from '@angular/common/http';
import { firstValueFrom, of } from 'rxjs';

import { KEEP_ORIGINAL_PHOTO, uploadPhotoInterceptor } from './upload-photo.interceptor';
import { compressQueueFiles } from '../services/offline/offline-queue-files';

function run(req: HttpRequest<unknown>): Promise<HttpRequest<unknown>> {
  let seen!: HttpRequest<unknown>;
  const next = (r: HttpRequest<unknown>) => {
    seen = r;
    return of(new HttpResponse({ status: 200 }));
  };
  return firstValueFrom(uploadPhotoInterceptor(req, next as any)).then(() => seen);
}

const bigJpeg = () => new File([new Uint8Array(600 * 1024)], 'receipt.jpg', { type: 'image/jpeg' });

describe('uploadPhotoInterceptor', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('passes requests without a JPEG photo through unchanged', async () => {
    const form = new FormData();
    form.append('title', 'x');
    form.append('doc', new File([new Uint8Array(700 * 1024)], 'a.pdf', { type: 'application/pdf' }));
    form.append('logo', new File([new Uint8Array(700 * 1024)], 'logo.png', { type: 'image/png' }));
    const req = new HttpRequest('POST', '/api/uploads/', form);
    expect(await run(req)).toBe(req);
  });

  it('ignores GET and non-API requests', async () => {
    const form = new FormData();
    form.append('f', bigJpeg());
    const external = new HttpRequest('POST', 'https://example.org/upload', form);
    expect(await run(external)).toBe(external);
    const get = new HttpRequest('GET', '/api/x');
    expect(await run(get)).toBe(get);
  });

  it('leaves the photo alone when the sender asks for the original', async () => {
    const form = new FormData();
    form.append('file', bigJpeg());
    const req = new HttpRequest('POST', '/api/uploads/', form, {
      context: new HttpContext().set(KEEP_ORIGINAL_PHOTO, true),
    });
    expect(await run(req)).toBe(req);
  });

  it('keeps the original photo when it cannot be compressed', async () => {
    // jsdom never fires image load/error; a real browser fires error for undecodable bytes
    class FailingImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) {
        setTimeout(() => this.onerror?.(), 0);
      }
    }
    vi.stubGlobal('Image', FailingImage);
    const photo = bigJpeg();
    const form = new FormData();
    form.append('amount', '1000');
    form.append('attachment', photo);
    const req = new HttpRequest('POST', '/api/uploads/', form);
    const sent = await run(req);
    expect(sent).toBe(req);
    expect((sent.body as FormData).get('attachment')).toBe(photo);
  });

  it('compresses only the listed types', async () => {
    const png = new File([new Uint8Array(700 * 1024)], 'sig.png', { type: 'image/png' });
    const jpg = bigJpeg();
    const smaller = new File([new Uint8Array(10)], 'receipt.jpg', { type: 'image/jpeg' });
    const ok = { compressImage: async () => ({ file: smaller, previewUrl: '' }) } as any;
    const input = [
      { field: 'a', order: 0, name: 'sig.png', type: 'image/png', blob: png },
      { field: 'b', order: 1, name: 'receipt.jpg', type: 'image/jpeg', blob: jpg },
    ];
    const out = await compressQueueFiles(input, ok, ['image/jpeg']);
    expect(out[0].blob).toBe(png);
    expect(out[1].blob).toBe(smaller);
  });
});
