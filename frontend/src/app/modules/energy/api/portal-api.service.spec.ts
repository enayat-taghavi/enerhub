import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse, HttpHeaders, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { PortalApiService, readPortalError } from './portal-api.service';
import { readEnergyError } from './energy-api.service';
import { solvePow } from './pow';

describe('PortalApiService and the shared error reader', () => {
  let service: PortalApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(PortalApiService);
    http = TestBed.inject(HttpTestingController);
  });

  it('1. calls api/portal/ with trailing slash and never sends a mobile on enrolment', () => {
    service.verifyCode('09171234567', '123456').subscribe();
    service.subscriptions().subscribe();
    service.submit('7123456789').subscribe();
    service.getRequest(5).subscribe();
    service.verify(5, '12345').subscribe();
    service.resend(5).subscribe();
    service.logout().subscribe();
    const reqs = http.match(() => true);
    expect(reqs.map(r => `${r.request.method} ${r.request.url}`)).toEqual([
      'POST /api/portal/auth/verify-code/',
      'GET /api/portal/subscriptions/',
      'POST /api/portal/subscriptions/',
      'GET /api/portal/requests/5/',
      'POST /api/portal/requests/5/verify/',
      'POST /api/portal/requests/5/resend/',
      'POST /api/portal/auth/logout/',
    ]);
    expect(reqs[0].request.body).toEqual({ mobile: '09171234567', code: '123456' });
    expect(reqs[2].request.body).toEqual({ keyno: '7123456789' });
    expect(reqs[4].request.body).toEqual({ otp: '12345' });
  });

  it('1b. requestCode first gets and solves a puzzle, then sends the answer with the mobile', async () => {
    const challenge = { algorithm: 'SHA-256', challenge: 'c'.repeat(64), salt: 's.1', signature: 'f'.repeat(64), max: 10 };
    const answer = { challenge: challenge.challenge, salt: 's.1', signature: challenge.signature, number: 7 };
    const solve = vi.spyOn(service, 'solve').mockResolvedValue(answer);
    let sent: unknown;
    service.requestCode('09171234567').subscribe(res => (sent = res));
    const ask = http.expectOne('/api/portal/auth/challenge/');
    expect(ask.request.method).toBe('POST');
    ask.flush(challenge);
    expect(solve).toHaveBeenCalledWith(challenge);
    await Promise.resolve();
    await Promise.resolve();
    const req = http.expectOne('/api/portal/auth/request-code/');
    expect(req.request.body).toEqual({ mobile: '09171234567', pow: answer });
    req.flush({ expires_in: 120, resend_in: 120 });
    expect(sent).toEqual({ expires_in: 120, resend_in: 120 });
  });

  it('1c. solvePow finds the number the server hashed and refuses an unknown algorithm', async () => {
    const salt = 'abc.1';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}777`));
    const hex = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
    const ch = { algorithm: 'SHA-256', challenge: hex, salt, signature: '0'.repeat(64), max: 1000 };
    expect((await solvePow(ch)).number).toBe(777);
    await expect(solvePow({ ...ch, algorithm: 'MD5' })).rejects.toThrow('POW_UNSUPPORTED');
    await expect(solvePow({ ...ch, max: 100 })).rejects.toThrow('POW_UNSOLVED');
  });

  it('2. reads the login error format {code, detail, attempts_left}', () => {
    const e = readPortalError(new HttpErrorResponse({
      status: 400, error: { code: 'WRONG_CODE', detail: 'کد نادرست است.', attempts_left: 3 },
    }));
    expect(e.code).toBe('WRONG_CODE');
    expect(e.message).toBe('کد نادرست است.');
    expect(e.remainingAttempts).toBe(3);
    expect(e.fields).toEqual({});
  });

  it('3. our own 503 with a code is shown as is; a bare 502/530 is OFFLINE', () => {
    const closed = readPortalError(new HttpErrorResponse({
      status: 503, error: { error: 'PORTAL_CLOSED', message: 'ثبت اشتراک از پرتال فعلاً ممکن نیست.' },
    }));
    expect(closed.code).toBe('PORTAL_CLOSED');
    expect(closed.message).toBe('ثبت اشتراک از پرتال فعلاً ممکن نیست.');
    const sms = readPortalError(new HttpErrorResponse({ status: 503, error: { code: 'SMS_UNAVAILABLE', detail: 'پیامک فعلاً ممکن نیست.' } }));
    expect(sms.code).toBe('SMS_UNAVAILABLE');
    expect(readPortalError(new HttpErrorResponse({ status: 530, error: '<html>tunnel</html>' })).code).toBe('OFFLINE');
    expect(readPortalError(new HttpErrorResponse({ status: 502, error: null })).code).toBe('OFFLINE');
  });

  it('4. a DRF throttle (English, no code) becomes a Persian THROTTLED with Retry-After', () => {
    const e = readEnergyError(new HttpErrorResponse({
      status: 429, error: { detail: 'Request was throttled. Expected available in 37 seconds.' },
      headers: new HttpHeaders({ 'Retry-After': '37' }),
    }));
    expect(e.code).toBe('THROTTLED');
    expect(e.message).not.toMatch(/[A-Za-z]/);
    expect(e.retryAfter).toBe(37);
  });

  it('5. the login WAIT answer carries retry_after in the body', () => {
    const e = readPortalError(new HttpErrorResponse({
      status: 429, error: { code: 'WAIT', detail: 'کد تازه کمی بعد قابل درخواست است.', retry_after: 80 },
    }));
    expect(e.code).toBe('WAIT');
    expect(e.retryAfter).toBe(80);
  });
});
