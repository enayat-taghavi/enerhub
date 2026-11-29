// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { EnergyKarvarAccountPage } from './karvar-account-page';
import { EnergyApiService, KarvarAccountState } from '../../api/energy-api.service';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { AuthService } from '../../../../core/auth/auth.service';

const saved: KarvarAccountState = {
  configured: true, backend: 'simulator', username: 'karvar-user', is_active: true, has_password: true,
  last_check_at: new Date().toISOString(), last_check_ok: true, last_error_code: '', last_synced_at: null,
};

describe('EnergyKarvarAccountPage (Karvar connection)', () => {
  let fixture: ComponentFixture<EnergyKarvarAccountPage>;
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let confirm: { open: ReturnType<typeof vi.fn> };
  let toast: Record<string, ReturnType<typeof vi.fn>>;
  let auth: { user: ReturnType<typeof vi.fn>; userPermissions: ReturnType<typeof vi.fn> };

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const type = (id: string, value: string) => {
    const input = q(id) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const render = async () => {
    fixture = TestBed.createComponent(EnergyKarvarAccountPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const save = async () => {
    (q('karvar-form') as HTMLFormElement).dispatchEvent(new Event('submit'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    api = {
      getAccount: vi.fn().mockReturnValue(of(saved)),
      saveAccount: vi.fn().mockImplementation((b: any) => of({ ...saved, username: b.username, is_active: b.is_active })),
      testAccount: vi.fn().mockReturnValue(of({ ...saved, last_check_ok: false, last_error_code: 'UNAUTHORIZED' })),
    };
    confirm = { open: vi.fn().mockResolvedValue(true) };
    toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    auth = { user: vi.fn().mockReturnValue({ is_superuser: false }), userPermissions: vi.fn().mockReturnValue([]) };
    TestBed.configureTestingModule({
      imports: [EnergyKarvarAccountPage],
      providers: [
        provideRouter([]),
        { provide: EnergyApiService, useValue: api },
        { provide: ConfirmDialogService, useValue: confirm },
        { provide: ToastService, useValue: toast },
        { provide: AuthService, useValue: auth },
      ],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('1. the password field is never filled from the server and the simulator is announced', async () => {
    await render();
    await fixture.whenStable();
    fixture.detectChanges();
    expect((q('karvar-password') as HTMLInputElement).value).toBe('');
    expect((q('karvar-password') as HTMLInputElement).type).toBe('password');
    expect(q('karvar-backend')?.textContent).toContain('شبیه‌ساز');
    expect(q('karvar-simulator-note')).not.toBeNull();
    expect(q('karvar-password-hint')?.textContent).toContain('ذخیره شده است');
  });

  it('2. saving with an empty password keeps the stored one (no password field is sent)', async () => {
    await render();
    await fixture.whenStable();
    type('karvar-username', ' new-user ');
    await save();
    expect(api['saveAccount']).toHaveBeenCalledWith({ username: 'new-user', is_active: true });
    expect(toast['success']).toHaveBeenCalled();
  });

  it('3. the first save without a stored password asks for it next to the field', async () => {
    api['getAccount'].mockReturnValue(of({ configured: false, backend: 'simulator' }));
    await render();
    await fixture.whenStable();
    type('karvar-username', 'u1');
    await save();
    expect(api['saveAccount']).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('رمز حساب کاروران را وارد کنید.');
  });

  it('4. the connection test shows the failed result and its error code', async () => {
    await render();
    await fixture.whenStable();
    fixture.detectChanges();
    (q('karvar-test') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(api['testAccount']).toHaveBeenCalled();
    expect(toast['error']).toHaveBeenCalled();
    expect(q('karvar-status')?.textContent).toContain('UNAUTHORIZED');
  });

  it('5. a server validation error appears next to its field', async () => {
    api['saveAccount'].mockReturnValue(throwError(() => new HttpErrorResponse({ status: 400, error: { username: ['نام کاربری بیش از اندازه بلند است.'] } })));
    await render();
    await fixture.whenStable();
    type('karvar-username', 'x');
    await save();
    expect(fixture.nativeElement.textContent).toContain('نام کاربری بیش از اندازه بلند است.');
  });

  it('6. leaving with an unsaved change asks through the shared dialog', async () => {
    await render();
    await fixture.whenStable();
    expect(await fixture.componentInstance.confirmLeave()).toBe(true);
    type('karvar-password', 'secret');
    confirm.open.mockResolvedValueOnce(false);
    expect(await fixture.componentInstance.confirmLeave()).toBe(false);
  });

  it('7. an unknown backend is shown neither as simulator nor as the real service', async () => {
    api['getAccount'].mockReturnValue(of({ ...saved, backend: '' }));
    await render();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(q('karvar-backend')).toBeNull();
    expect(q('karvar-simulator-note')).toBeNull();
  });

  it('8. a failed refresh keeps the form and shows an inline error', async () => {
    await render();
    await fixture.whenStable();
    api['getAccount'].mockReturnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    await fixture.componentInstance.refresh();
    fixture.detectChanges();
    expect(q('karvar-form')).not.toBeNull();
    expect(q('karvar-refresh-error')?.textContent).toContain('سرور در دسترس نیست');
  });

  it('9. only the platform admin sees the link to the Kavenegar settings', async () => {
    await render();
    expect(q('karvar-sms-link')).toBeNull();
    auth.userPermissions.mockReturnValue(['admin_all']);
    await render();
    const link = q('karvar-sms-link')?.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/app/operations/integrations/kavenegar');
  });
});
