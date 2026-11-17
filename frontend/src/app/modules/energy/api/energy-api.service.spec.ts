import { describe, it, expect, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { EnergyApiService, readEnergyError } from './energy-api.service';
import { SKIP_OFFLINE } from '../../../core/interceptors/offline.interceptor';

describe('EnergyApiService and readEnergyError', () => {
  let service: EnergyApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(EnergyApiService);
    http = TestBed.inject(HttpTestingController);
  });

  it('1. SMS-sending and subscriber-data calls never go to the offline queue or cache', () => {
    service.submit('7123456789').subscribe();
    service.verify(3, '12345').subscribe();
    service.resend(3).subscribe();
    service.listEnrollments({ page: 1, page_size: 20, status: 'pending', search: '71' }).subscribe();
    service.saveAccount({ username: 'u', is_active: true }).subscribe();
    const reqs = http.match(() => true);
    expect(reqs.length).toBe(5);
    for (const r of reqs) expect(r.request.context.get(SKIP_OFFLINE)).toBe(true);
    const list = reqs.find(r => r.request.method === 'GET')!;
    expect(list.request.params.get('status')).toBe('pending');
    expect(list.request.params.get('search')).toBe('71');
    expect(reqs.find(r => r.request.url.includes('/verify'))!.request.body).toEqual({ otp: '12345' });
  });

  it('2. reads the Karvar error body with attempts, retry time and the request', () => {
    const e = readEnergyError(new HttpErrorResponse({
      status: 429, error: { error: 'RESEND_TOO_SOON', message: 'زود است.', retry_after: 40, request: { id: 3 } },
    }));
    expect(e.code).toBe('RESEND_TOO_SOON');
    expect(e.message).toBe('زود است.');
    expect(e.retryAfter).toBe(40);
    expect(e.request?.id).toBe(3);
  });

  it('3. reads DRF field errors and permission detail; unreachable server is OFFLINE', () => {
    const v = readEnergyError(new HttpErrorResponse({ status: 400, error: { password: ['رمز را وارد کنید.'] } }));
    expect(v.fields['password']).toBe('رمز را وارد کنید.');
    expect(v.message).toBe('رمز را وارد کنید.');
    const p = readEnergyError(new HttpErrorResponse({ status: 403, error: { detail: 'مجوز ندارید.' } }));
    expect(p.message).toBe('مجوز ندارید.');
    expect(readEnergyError(new HttpErrorResponse({ status: 0 })).code).toBe('OFFLINE');
    expect(readEnergyError(new Error('x')).code).toBe('UNKNOWN');
  });
});
