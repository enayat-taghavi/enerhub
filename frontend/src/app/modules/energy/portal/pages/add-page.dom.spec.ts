// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { PortalAddPage } from './add-page';
import { PortalApiService, PortalRequest } from '../../api/portal-api.service';
import { PortalSession } from '../portal-session';

const created: PortalRequest = {
  id: 9, mine: true, keyno: '7123456789', name: '', city_name: '', status: 'pending', status_display: 'در انتظار تأیید',
  requested_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3 * 86400_000).toISOString(),
  verified_at: null, remaining_attempts: 5, resends_left: 4, resend_in: 120,
};

describe('PortalAddPage (subscription number)', () => {
  let fixture: ComponentFixture<PortalAddPage>;
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let navigate: ReturnType<typeof vi.spyOn>;

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const render = async (keyno?: string) => {
    fixture = TestBed.createComponent(PortalAddPage);
    if (keyno !== undefined) fixture.componentRef.setInput('keyno', keyno);
    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await settle();
  };
  const type = async (value: string) => {
    const input = q('keyno-input') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const submit = async () => {
    q('add-form')!.dispatchEvent(new Event('submit'));
    await settle();
  };

  beforeEach(() => {
    api = { submit: vi.fn().mockReturnValue(of(created)) };
    TestBed.configureTestingModule({
      imports: [PortalAddPage],
      providers: [
        provideRouter([]),
        { provide: PortalApiService, useValue: api },
        { provide: PortalSession, useValue: { mobile: () => '09171234567', signedIn: () => true } },
      ],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('1. an empty number is a field error and nothing is sent', async () => {
    await render();
    await submit();
    expect(api['submit']).not.toHaveBeenCalled();
    expect(q('field-error')?.textContent).toContain('شماره‌ی اشتراک');
  });

  it('2. only the subscription number is sent (no mobile) and the status page opens', async () => {
    await render();
    await type('۷۱۲۳-۴۵۶۷۸۹');
    await submit();
    expect(api['submit']).toHaveBeenCalledWith('7123456789');
    expect(navigate).toHaveBeenCalledWith(['/requests', 9], { replaceUrl: true });
  });

  it('3. the same answer for any subscription that cannot be registered', async () => {
    api['submit'].mockReturnValue(throwError(() => new HttpErrorResponse({
      status: 400, error: { error: 'CANNOT_REGISTER', message: 'ثبت این اشتراک از پرتال ممکن نشد.' },
    })));
    await render();
    await type('7123456789');
    await submit();
    expect(q('add-error')?.textContent).toContain('ثبت این اشتراک از پرتال ممکن نشد.');
    expect(q('add-error')?.className).toContain('amber');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('4. «register again» prefills the number from the address, digits only', async () => {
    await render('71234<b>56789');
    expect((q('keyno-input') as HTMLInputElement).value).toBe('7123456789');
  });
});
