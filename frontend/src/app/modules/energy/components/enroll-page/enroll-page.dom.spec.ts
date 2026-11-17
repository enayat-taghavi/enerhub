// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { EnergyEnrollPage } from './enroll-page';
import { EnergyApiService, EnrollmentRequest } from '../../api/energy-api.service';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';

const pending = (o: Partial<EnrollmentRequest> = {}): EnrollmentRequest => ({
  id: 7, keyno: '7123456789', province: 'فارس', name: 'مشترک آزمایشی', city_name: 'شیراز', address: 'خیابان یک',
  usage_type: 'خانگی', mobile: '0917***4567', status: 'pending', status_display: 'در انتظار تأیید', channel: 'staff',
  requested_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3 * 86400_000).toISOString(),
  verified_at: null, remaining_attempts: 5, resend_count: 0, last_sent_at: new Date().toISOString(),
  next_resend_at: new Date(Date.now() + 120_000).toISOString(), last_error_code: '', created_by_name: 'کارمند',
  ...o,
});

describe('EnergyEnrollPage (staff enrolment)', () => {
  let fixture: ComponentFixture<EnergyEnrollPage>;
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let confirm: { open: ReturnType<typeof vi.fn> };
  let toast: Record<string, ReturnType<typeof vi.fn>>;
  let query: Record<string, string>;

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const type = (id: string, value: string) => {
    const input = q(id) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const render = async () => {
    fixture = TestBed.createComponent(EnergyEnrollPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const submitForm = async (id: string) => {
    (q(id) as HTMLFormElement).dispatchEvent(new Event('submit'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    query = {};
    api = {
      submit: vi.fn().mockReturnValue(of(pending())),
      verify: vi.fn().mockReturnValue(of(pending({ status: 'verified', status_display: 'تأییدشده', verified_at: new Date().toISOString(), next_resend_at: null }))),
      resend: vi.fn(),
      getEnrollment: vi.fn().mockReturnValue(of(pending())),
    };
    confirm = { open: vi.fn().mockResolvedValue(true) };
    toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    TestBed.configureTestingModule({
      imports: [EnergyEnrollPage],
      providers: [
        provideRouter([]),
        { provide: EnergyApiService, useValue: api },
        { provide: ConfirmDialogService, useValue: confirm },
        { provide: ToastService, useValue: toast },
        { provide: ActivatedRoute, useValue: { snapshot: { get queryParamMap() { return convertToParamMap(query); } } } },
      ],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('1. an empty subscription number shows the field error and calls nothing', async () => {
    await render();
    await submitForm('enroll-form');
    expect(q('enroll-keyno-error')?.textContent).toContain('شماره‌ی اشتراک');
    expect(api['submit']).not.toHaveBeenCalled();
  });

  it('2. Persian digits are converted and the subscriber details, attempts and countdown appear', async () => {
    await render();
    type('enroll-keyno', '۷۱۲۳ ۴۵۶۷۸۹');
    await submitForm('enroll-form');
    expect(api['submit']).toHaveBeenCalledWith('7123456789', undefined);
    expect(q('enroll-subscriber')?.textContent).toContain('مشترک آزمایشی');
    expect(q('enroll-subscriber')?.textContent).toContain('فارس');
    expect(q('enroll-attempts')?.textContent).toContain('۵');
    expect(q('enroll-countdown')?.textContent?.trim()).toMatch(/[۰-۹]:[۰-۹]{2}$/);
    expect((q('enroll-resend') as HTMLButtonElement).disabled).toBe(true);
  });

  it('3. an invalid mobile is caught next to the field', async () => {
    await render();
    type('enroll-keyno', '7123456789');
    type('enroll-mobile', '12345');
    await submitForm('enroll-form');
    expect(fixture.nativeElement.textContent).toContain('شماره‌ی موبایل درست نیست');
    expect(api['submit']).not.toHaveBeenCalled();
  });

  it('4. a wrong code shows the server message and the remaining attempts from the returned request', async () => {
    api['verify'].mockReturnValue(throwError(() => new HttpErrorResponse({
      status: 400,
      error: { error: 'WRONG_OTP', message: 'کد تأیید نادرست است.', remaining_attempts: 3, request: pending({ remaining_attempts: 3 }) },
    })));
    await render();
    type('enroll-keyno', '7123456789');
    await submitForm('enroll-form');
    type('enroll-otp', '۱۲۳۴۵');
    await submitForm('enroll-otp-form');
    expect(api['verify']).toHaveBeenCalledWith(7, '12345');
    expect(q('enroll-error')?.textContent).toContain('کد تأیید نادرست است.');
    expect(q('enroll-error-attempts')?.textContent).toContain('۳');
    expect(q('enroll-attempts')?.textContent).toContain('۳');
  });

  it('5. a correct code ends in the success state with a new-enrolment action', async () => {
    await render();
    type('enroll-keyno', '7123456789');
    await submitForm('enroll-form');
    type('enroll-otp', '12345');
    await submitForm('enroll-otp-form');
    expect(q('enroll-result')?.textContent).toContain('اشتراک ثبت شد');
    expect(q('enroll-otp-form')).toBeNull();
    expect(toast['success']).toHaveBeenCalled();
  });

  it('6. a pending request opened from the list is loaded by id', async () => {
    query = { request: '7' };
    await render();
    expect(api['getEnrollment']).toHaveBeenCalledWith(7);
    expect(q('enroll-otp-form')).not.toBeNull();
  });

  it('7. leaving a typed but unsent number asks through the shared dialog; an empty form does not ask', async () => {
    await render();
    expect(await fixture.componentInstance.confirmLeave()).toBe(true);
    expect(confirm.open).not.toHaveBeenCalled();
    type('enroll-keyno', '71');
    confirm.open.mockResolvedValueOnce(false);
    expect(await fixture.componentInstance.confirmLeave()).toBe(false);
  });

  it('8. offline shows the connection message instead of a server error', async () => {
    api['submit'].mockReturnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    await render();
    type('enroll-keyno', '7123456789');
    await submitForm('enroll-form');
    expect(q('enroll-error')?.textContent).toContain('سرور در دسترس نیست');
    expect(TestBed.inject(Router)).toBeTruthy();
  });

  it('9. a request that fails to load from the list can be retried', async () => {
    query = { request: '7' };
    api['getEnrollment'].mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 500, error: { detail: 'خطای سرور' } })));
    await render();
    expect(q('enroll-error')).not.toBeNull();
    (q('enroll-retry-load') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(api['getEnrollment']).toHaveBeenCalledTimes(2);
    expect(q('enroll-otp-form')).not.toBeNull();
  });
});
