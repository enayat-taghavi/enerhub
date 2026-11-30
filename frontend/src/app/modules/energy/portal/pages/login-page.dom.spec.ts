// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { PortalLoginPage } from './login-page';
import { PortalApiService } from '../../api/portal-api.service';
import { PortalSession } from '../portal-session';

describe('PortalLoginPage (mobile, then SMS code)', () => {
  let fixture: ComponentFixture<PortalLoginPage>;
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let session: { start: ReturnType<typeof vi.fn>; signedIn: () => boolean; mobile: () => string };
  let navigate: ReturnType<typeof vi.spyOn>;

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const type = async (id: string, value: string) => {
    const input = q(id) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const submit = async (id: string) => {
    q(id)!.dispatchEvent(new Event('submit'));
    await settle();
  };
  const render = async (returnUrl?: string) => {
    fixture = TestBed.createComponent(PortalLoginPage);
    if (returnUrl !== undefined) fixture.componentRef.setInput('returnUrl', returnUrl);
    navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    await settle();
  };
  const err = (status: number, body: unknown) => throwError(() => new HttpErrorResponse({ status, error: body }));

  beforeEach(() => {
    api = {
      config: vi.fn().mockReturnValue(of({ android_download_url: '' })),
      requestCode: vi.fn().mockReturnValue(of({ expires_in: 120, resend_in: 120 })),
      verifyCode: vi.fn().mockReturnValue(of({ token: 'tok', expires_at: '', account: { mobile: '09171234567' } })),
    };
    session = { start: vi.fn(), signedIn: () => false, mobile: () => '' };
    TestBed.configureTestingModule({
      imports: [PortalLoginPage],
      providers: [
        provideRouter([]),
        { provide: PortalApiService, useValue: api },
        { provide: PortalSession, useValue: session },
      ],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('1. a wrong mobile stays on the form with a field message and no SMS', async () => {
    await render();
    await type('mobile-input', '0917123');
    await submit('mobile-form');
    expect(api['requestCode']).not.toHaveBeenCalled();
    expect(q('field-error')?.textContent).toContain('موبایل');
    expect(q('mobile-input')?.getAttribute('aria-invalid')).toBe('true');
  });

  it('2. Persian digits are accepted; the code step shows the mobile and a resend countdown', async () => {
    await render();
    await type('mobile-input', '۰۹۱۷ ۱۲۳ ۴۵۶۷');
    await submit('mobile-form');
    expect(api['requestCode']).toHaveBeenCalledWith('09171234567');
    expect(q('code-form')).not.toBeNull();
    expect(q('login-notice')?.textContent).toContain('۰۹۱۷۱۲۳۴۵۶۷');
    expect(q('resend-wait')?.textContent).toContain('۲:۰۰');
    expect((q('code-input') as HTMLInputElement).getAttribute('autocomplete')).toBe('one-time-code');
  });

  it('3. six digits sign in automatically and go to a safe return address', async () => {
    await render('/requests/5');
    await type('mobile-input', '09171234567');
    await submit('mobile-form');
    await type('code-input', '۱۲۳۴۵۶');
    expect(api['verifyCode']).toHaveBeenCalledWith('09171234567', '123456');
    expect(session.start).toHaveBeenCalledWith('tok', '09171234567');
    expect(navigate).toHaveBeenCalledWith('/requests/5', { replaceUrl: true });
  });

  it('4. an outside return address is ignored', async () => {
    await render('https://evil.example/');
    await type('mobile-input', '09171234567');
    await submit('mobile-form');
    await type('code-input', '123456');
    expect(navigate).toHaveBeenCalledWith('/', { replaceUrl: true });
  });

  it('5. a wrong code shows the attempts left and clears the field', async () => {
    api['verifyCode'].mockReturnValue(err(400, { code: 'WRONG_CODE', detail: 'کد نادرست است.', attempts_left: 3 }));
    await render();
    await type('mobile-input', '09171234567');
    await submit('mobile-form');
    await type('code-input', '111111');
    expect(q('field-error')?.textContent).toContain('۳');
    expect((q('code-input') as HTMLInputElement).value).toBe('');
    expect(session.start).not.toHaveBeenCalled();
  });

  it('6. WAIT (code sent a moment ago) still opens the code step with its countdown', async () => {
    api['requestCode'].mockReturnValue(err(429, { code: 'WAIT', detail: 'کد تازه کمی بعد قابل درخواست است.', retry_after: 65 }));
    await render();
    await type('mobile-input', '09171234567');
    await submit('mobile-form');
    expect(q('code-form')).not.toBeNull();
    expect(q('resend-wait')?.textContent).toContain('۱:۰۵');
  });

  it('7. a daily limit message is shown on the mobile step', async () => {
    api['requestCode'].mockReturnValue(err(429, { code: 'MOBILE_DAILY_LIMIT', detail: 'سقف درخواست کد برای این موبایل امروز پر شده است.' }));
    await render();
    await type('mobile-input', '09171234567');
    await submit('mobile-form');
    expect(q('mobile-form')).not.toBeNull();
    expect(q('login-error')?.textContent).toContain('سقف درخواست کد');
  });

  it('8. shows Android download link only on Android browser when configured, never inside native app', async () => {
    const uaSpy = vi.spyOn(navigator, 'userAgent', 'get');
    api['config'].mockReturnValue(of({ android_download_url: '/api/portal/app/android/' }));

    // Desktop browser: hidden
    uaSpy.mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    await render();
    expect(q('android-app-download')).toBeNull();

    // Android browser: shown with configured href
    uaSpy.mockReturnValue('Mozilla/5.0 (Linux; Android 14; Pixel 7)');
    await render();
    const link = q('android-app-download') as HTMLAnchorElement | null;
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe('/api/portal/app/android/');
    expect(link?.textContent).toContain('دریافت اپ اندروید');

    // Inside native Capacitor Android app: hidden
    (globalThis as any).Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
    try {
      await render();
      expect(q('android-app-download')).toBeNull();
    } finally {
      delete (globalThis as any).Capacitor;
    }
  });

  it('9. never shows an external download link, even on Android', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; Pixel 7)');
    api['config'].mockReturnValue(of({ android_download_url: 'https://evil.example/app.apk' }));
    await render();
    expect(q('android-app-download')).toBeNull();
  });
});
