// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import { EnergyPortalSmsCard } from './portal-sms-card';
import { EnergyApiService, PortalSmsState } from '../../api/energy-api.service';
import { ToastService } from '../../../../shared/components/toast/toast.component';

const saved: PortalSmsState = {
  available: true, configured: true, provider: 'kavenegar', template: 'enerhub-login', is_active: true, has_key: true,
  last_check_at: new Date().toISOString(), last_check_ok: true, remain_credit: 15_000_000, last_error_code: '',
  last_error_at: null,
};

describe('EnergyPortalSmsCard (portal login SMS)', () => {
  let fixture: ComponentFixture<EnergyPortalSmsCard>;
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let toast: Record<string, ReturnType<typeof vi.fn>>;

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const type = (id: string, value: string) => {
    const input = q(id) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const render = async () => {
    fixture = TestBed.createComponent(EnergyPortalSmsCard);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const submit = async () => {
    (q('sms-card') as HTMLFormElement).dispatchEvent(new Event('submit'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    api = {
      getPortalSms: vi.fn().mockReturnValue(of(saved)),
      savePortalSms: vi.fn().mockImplementation((b: any) => of({ ...saved, template: b.template, is_active: b.is_active })),
      testPortalSms: vi.fn().mockReturnValue(of(saved)),
    };
    toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    TestBed.configureTestingModule({
      imports: [EnergyPortalSmsCard],
      providers: [{ provide: EnergyApiService, useValue: api }, { provide: ToastService, useValue: toast }],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('1. hidden outside the portal company or without permission', async () => {
    api['getPortalSms'].mockReturnValue(of({ available: false }));
    await render();
    expect(q('sms-card')).toBeNull();
    api['getPortalSms'].mockReturnValue(throwError(() => new HttpErrorResponse({ status: 403 })));
    await render();
    expect(q('sms-card')).toBeNull();
    expect(q('sms-load-error')).toBeNull();
  });

  it('2. the key is never filled from the server; credit is shown in toman', async () => {
    await render();
    expect((q('sms-key') as HTMLInputElement).value).toBe('');
    expect((q('sms-key') as HTMLInputElement).type).toBe('password');
    expect(q('sms-key-hint')?.textContent).toContain('ذخیره شده است');
    expect(q('sms-credit')?.textContent).toContain('۱٬۵۰۰٬۰۰۰');
    expect(q('sms-low-credit')).toBeNull();
  });

  it('3. the first save asks for the key and template next to the fields', async () => {
    api['getPortalSms'].mockReturnValue(of({ available: true, configured: false }));
    await render();
    await submit();
    expect(api['savePortalSms']).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('کلید API کاوه‌نگار را وارد کنید.');
    expect(fixture.nativeElement.textContent).toContain('نام الگوی کاوه‌نگار را وارد کنید.');
    expect(q('sms-test')).toBeNull();
  });

  it('4. an empty key keeps the stored one; a new key is sent trimmed', async () => {
    await render();
    type('sms-template', ' other_tpl ');
    await submit();
    expect(api['savePortalSms']).toHaveBeenCalledWith({ template: 'other_tpl', is_active: true });
    type('sms-key', '  NEWKEY1234567890ABCD  ');
    await submit();
    expect(api['savePortalSms']).toHaveBeenLastCalledWith({ template: 'other_tpl', api_key: 'NEWKEY1234567890ABCD', is_active: true });
    expect(fixture.componentInstance.apiKey).toBe('');      // کلید پس از ذخیره در صفحه نمی‌ماند
  });

  it('5. a failed check shows the Kavenegar reason in Persian; low credit warns', async () => {
    api['testPortalSms'].mockReturnValue(of({ ...saved, last_check_ok: false, last_error_code: 'KAVENEGAR_426', remain_credit: 500_000 }));
    await render();
    (q('sms-test') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(toast['error']).toHaveBeenCalled();
    expect(q('sms-last-error')?.textContent).toContain('طرح «پیشرفته»');
    // پس از بررسی ناموفق، مانده‌ی کهنه نشان داده نمی‌شود
    expect(q('sms-credit')?.textContent?.trim()).toBe('—');
    expect(q('sms-low-credit')).toBeNull();
  });

  it('5b. a successful check with little credit warns', async () => {
    api['getPortalSms'].mockReturnValue(of({ ...saved, remain_credit: 500_000 }));
    await render();
    expect(q('sms-low-credit')).not.toBeNull();
  });

  it('6. unsaved changes are reported to the page leave guard', async () => {
    await render();
    expect(fixture.componentInstance.hasChanges()).toBe(false);
    type('sms-key', 'X');
    expect(fixture.componentInstance.hasChanges()).toBe(true);
  });
});
