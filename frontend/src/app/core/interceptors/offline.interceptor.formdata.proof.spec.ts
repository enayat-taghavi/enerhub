// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { HttpRequest, HttpResponse } from '@angular/common/http';
import { firstValueFrom, of } from 'rxjs';
import { offlineInterceptor } from './offline.interceptor';
import { NetworkStatusService } from '../services/network-status.service';
import { OfflineSyncService } from '../services/offline-sync.service';

describe('offlineInterceptor proof: FormData upload while offline', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // OFFLINE-FIRST step 4: green since step 4
  it('queues an offline FormData POST with the File kept instead of refusing it', async () => {
    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue({
      isBrowserOnline: false,
      reportServerReachable: () => {},
      reportServerUnreachable: () => {},
    } as any);
    const enqueue = vi.fn(async (method: string, url: string, body: any, _meta?: any, _files?: any[]) => ({ id: 9, method, url, body }));
    vi.spyOn(OfflineSyncService, 'getInstance').mockReturnValue({ enqueue } as any);

    const file = new File(['hello'], 'invoice.pdf', { type: 'application/pdf' });
    const form = new FormData();
    form.append('file', file);
    const req = new HttpRequest('POST', '/api/accounting/invoices/attachments/', form);
    const next = vi.fn(() => of(new HttpResponse({ status: 200 })));

    const res = await firstValueFrom(offlineInterceptor(req, next as any));

    expect(enqueue).toHaveBeenCalledTimes(1);
    const stored = enqueue.mock.calls[0][2] as any;
    // step 4 design: text fields stay in the row body, each File goes to queueFiles (5th enqueue argument)
    const files = (enqueue.mock.calls[0][4] ?? []) as any[];
    const kept =
      stored instanceof FormData
        ? stored.get('file')
        : Object.values(stored ?? {}).find((v) => v instanceof File || v instanceof Blob) ??
          files.find((f) => f.field === 'file' && f.blob instanceof Blob)?.blob;
    expect(kept).toBeTruthy();
    expect((kept as File).name).toBe('invoice.pdf');
    expect((res as HttpResponse<any>).status).toBeLessThan(400);
  });
});
