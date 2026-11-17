// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { PortalRequestPage } from './request-page';
import { PortalApiService, PortalRequest } from '../../api/portal-api.service';

const req = (o: Partial<PortalRequest> = {}): PortalRequest => ({
  id: 9, mine: true, keyno: '7123456789', name: '', city_name: '', status: 'pending', status_display: 'در انتظار تأیید',
  requested_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3 * 86400_000).toISOString(),
  verified_at: null, remaining_attempts: 5, resends_left: 4, resend_in: 0, ...o,
});

describe('PortalRequestPage (gas company code and status)', () => {
  let fixture: ComponentFixture<PortalRequestPage>;
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let navigate: ReturnType<typeof vi.spyOn>;

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const render = async (id = '9') => {
    fixture = TestBed.createComponent(PortalRequestPage);
    fixture.componentRef.setInput('id', id);
    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await settle();
  };
  const typeOtp = async (value: string) => {
    const input = q('otp-input') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const submit = async () => {
    q('otp-form')!.dispatchEvent(new Event('submit'));
    await settle();
  };
  const err = (status: number, body: unknown) => throwError(() => new HttpErrorResponse({ status, error: body }));

  beforeEach(() => {
    api = {
      getRequest: vi.fn().mockReturnValue(of(req())),
      verify: vi.fn().mockReturnValue(of(req({
        status: 'verified', status_display: 'تأییدشده', name: 'مشترک آزمایشی', city_name: 'شیراز',
        verified_at: new Date().toISOString(), remaining_attempts: null, resends_left: 0,
      }))),
      resend: vi.fn().mockReturnValue(of(req({ resend_in: 120, resends_left: 3 }))),
    };
    TestBed.configureTestingModule({
      imports: [PortalRequestPage],
      providers: [provideRouter([]), { provide: PortalApiService, useValue: api }],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('1. a pending request asks for the code; the right code shows name and city', async () => {
    await render();
    expect(api['getRequest']).toHaveBeenCalledWith(9);
    expect(q('otp-form')).not.toBeNull();
    await typeOtp('۱۲۳۴۵');
    await submit();
    expect(api['verify']).toHaveBeenCalledWith(9, '12345');
    expect(q('req-verified')?.textContent).toContain('مشترک آزمایشی');
    expect(q('req-verified')?.textContent).toContain('شیراز');
  });

  it('2. a wrong code shows the attempts left next to the field', async () => {
    api['verify'].mockReturnValue(err(400, { error: 'INVALID_OTP', message: 'کد تأیید اشتباه است.', remaining_attempts: 2, request: req({ remaining_attempts: 2 }) }));
    await render();
    await typeOtp('11111');
    await submit();
    expect(q('field-error')?.textContent).toContain('۲');
    expect(q('otp-form')).not.toBeNull();
    expect((q('otp-input') as HTMLInputElement).value).toBe('');
  });

  it('3. the fifth wrong code closes the request; «register again» keeps the number', async () => {
    api['verify'].mockReturnValue(err(400, {
      error: 'MAX_ATTEMPTS_EXCEEDED', message: 'سقف پنج بار کد اشتباه پر شد.',
      request: req({ status: 'voided', status_display: 'باطل‌شده', remaining_attempts: null, resends_left: 0 }),
    }));
    await render();
    await typeOtp('11111');
    await submit();
    expect(q('otp-form')).toBeNull();
    expect(q('req-closed')).not.toBeNull();
    expect(q('req-error')?.textContent).toContain('سقف پنج بار');
    q('req-again')!.click();
    expect(navigate).toHaveBeenCalledWith(['/add'], { queryParams: { keyno: '7123456789' } });
  });

  it('4. resend is blocked by the countdown and then allowed', async () => {
    api['getRequest'].mockReturnValue(of(req({ resend_in: 90 })));
    await render();
    expect(q('resend-wait')?.textContent).toContain('۱:۳۰');
    expect(q('resend')).toBeNull();
    fixture.componentInstance.resend.stop();
    await settle();
    q('resend')!.click();
    await settle();
    expect(api['resend']).toHaveBeenCalledWith(9);
    expect(q('req-notice')?.textContent).toContain('دوباره پیامک شد');
    expect(q('resend-wait')).not.toBeNull();
  });

  it('5. an unknown request has no retry; a network error has one', async () => {
    api['getRequest'].mockReturnValue(err(404, { error: 'REQUEST_NOT_FOUND', message: 'این درخواست پیدا نشد.' }));
    await render();
    expect(q('req-load-error')?.textContent).toContain('پیدا نشد');
    expect(q('req-retry')).toBeNull();

    TestBed.resetTestingModule();
    api['getRequest'] = vi.fn().mockReturnValue(err(0, null));
    TestBed.configureTestingModule({
      imports: [PortalRequestPage],
      providers: [provideRouter([]), { provide: PortalApiService, useValue: api }],
    });
    await render();
    expect(q('req-load-error')?.textContent).toContain('سرور در دسترس نیست');
    expect(q('req-retry')).not.toBeNull();
  });

  it('6. a bad address id is not sent to the server', async () => {
    await render('abc');
    expect(api['getRequest']).not.toHaveBeenCalled();
    expect(q('req-load-error')).not.toBeNull();
  });
});
