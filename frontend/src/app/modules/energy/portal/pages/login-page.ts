import { Component, ElementRef, Injector, OnInit, afterNextRender, computed, inject, input, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { BRANDING } from '../../../../core/branding';
import { isNativePlatform } from '../../../../core/platform/platform';
import { faDigits } from '../../../../core/utils/date-utils';
import { PortalApiService, PortalError, readPortalError } from '../../api/portal-api.service';
import { digitsOnly, faNumber, toIranMobile } from '../../energy-format';
import { PORTAL_ICONS } from '../../energy-icons';
import { createCountdown } from '../countdown';
import { PortalSession } from '../portal-session';
import { portalReturnUrl } from '../portal-auth';

/** طول کد ورود (CODE_LENGTH در energy_portal/login.py) */
export const LOGIN_CODE_LENGTH = 6;
/** نشانی دانلود APK پرتال روی سرور خودمان (api/portal/app/android/) */
const PORTAL_APK_PATH = '/api/portal/app/android/';

/** ورود مشترک: موبایل، سپس کد ۶ رقمی پیامک */
@Component({
  selector: 'portal-login-page',
  imports: [ActionButtonComponent, SvgIconDirective],
  templateUrl: './login-page.html',
})
export class PortalLoginPage implements OnInit {
  private api = inject(PortalApiService);
  private session = inject(PortalSession);
  private router = inject(Router);
  private injector = inject(Injector);

  /** پارامتر returnUrl نشانی (withComponentInputBinding) */
  readonly returnUrl = input<string>();

  readonly icons = PORTAL_ICONS;
  readonly brand = BRANDING.shortName;
  readonly faCodeLength = faNumber(LOGIN_CODE_LENGTH);

  readonly step = signal<'mobile' | 'code'>('mobile');
  readonly mobile = signal('');
  readonly code = signal('');
  readonly busy = signal<'send' | 'verify' | null>(null);
  readonly error = signal<PortalError | null>(null);
  readonly fieldError = signal('');
  readonly notice = signal('');
  readonly androidDownloadUrl = signal('');
  /** موبایل یکسان‌شده‌ای که کد برایش فرستاده شد */
  readonly sentTo = signal('');
  readonly sentToText = computed(() => faDigits(this.sentTo()));
  readonly resend = createCountdown();

  private readonly mobileInput = viewChild<ElementRef<HTMLInputElement>>('mobileInput');
  private readonly codeInput = viewChild<ElementRef<HTMLInputElement>>('codeInput');

  ngOnInit(): void {
    if (this.isAndroidBrowser()) {
      this.api.config().subscribe({
        next: (cfg) => {
          const url = typeof cfg?.android_download_url === 'string' ? cfg.android_download_url.trim() : '';
          // فقط نشانی دانلود خود پرتال (هم‌مبدأ)؛ هیچ پیوند بیرونی پذیرفته نمی‌شود
          if (url === PORTAL_APK_PATH) {
            this.androidDownloadUrl.set(url);
          }
        },
        error: () => {
          // خطای پیکربندی دانلود اپ نباید مانع ورود مشترک شود
        },
      });
    }
  }

  isAndroidBrowser(): boolean {
    if (isNativePlatform() || typeof navigator === 'undefined') {
      return false;
    }
    return /Android/i.test(navigator.userAgent || '');
  }

  showAndroidDownload(): boolean {
    return this.isAndroidBrowser() && this.androidDownloadUrl().length > 0;
  }

  onMobileInput(value: string): void {
    this.mobile.set(value);
    this.fieldError.set('');
  }

  /** فقط رقم (فارسی و عربی هم پذیرفته)؛ با رسیدن به طول کد، خودکار تأیید می‌شود (پر شدن خودکار از پیامک) */
  onCodeInput(el: HTMLInputElement): void {
    const digits = digitsOnly(el.value).slice(0, LOGIN_CODE_LENGTH);
    if (el.value !== digits) el.value = digits;
    this.code.set(digits);
    this.fieldError.set('');
    if (digits.length === LOGIN_CODE_LENGTH) this.verify();
  }

  sendCode(): void {
    if (this.busy()) return;
    const mobile = toIranMobile(this.step() === 'code' ? this.sentTo() : this.mobile());
    if (!mobile) {
      this.fieldError.set('شماره‌ی موبایل درست نیست؛ مثل ۰۹۱۲۳۴۵۶۷۸۹.');
      this.focus('mobile');
      return;
    }
    this.error.set(null);
    this.notice.set('');
    this.fieldError.set('');
    this.busy.set('send');
    this.api.requestCode(mobile).subscribe({
      next: sent => {
        this.busy.set(null);
        this.toCodeStep(mobile, sent.resend_in, `کد ${this.faCodeLength} رقمی به موبایل شما پیامک شد.`);
      },
      error: err => {
        this.busy.set(null);
        const e = readPortalError(err, 'ارسال کد انجام نشد؛ دوباره تلاش کنید.');
        if (e.code === 'WAIT') {
          // کد چند لحظه پیش فرستاده شده و هنوز معتبر است
          this.toCodeStep(mobile, e.retryAfter ?? 120, 'کدی که چند لحظه پیش پیامک شد هنوز معتبر است؛ همان را وارد کنید.');
          return;
        }
        if (e.code === 'INVALID_MOBILE' && this.step() === 'mobile') {
          this.fieldError.set(e.message);
          this.focus('mobile');
          return;
        }
        this.error.set(e);
      },
    });
  }

  verify(): void {
    if (this.busy()) return;
    const code = this.code();
    if (code.length !== LOGIN_CODE_LENGTH) {
      this.fieldError.set(`کد ${this.faCodeLength} رقمی پیامک را وارد کنید.`);
      this.focus('code');
      return;
    }
    this.error.set(null);
    this.fieldError.set('');
    this.busy.set('verify');
    this.api.verifyCode(this.sentTo(), code).subscribe({
      next: res => {
        this.session.start(res.token, res.account.mobile);
        void this.router.navigateByUrl(portalReturnUrl(this.returnUrl()) ?? '/', { replaceUrl: true });
      },
      error: err => {
        this.busy.set(null);
        const e = readPortalError(err, 'ورود انجام نشد؛ دوباره تلاش کنید.');
        this.clearCode();
        if (e.code === 'WRONG_CODE' || e.code === 'INVALID_CODE') {
          this.fieldError.set(e.remainingAttempts !== undefined
            ? `کد نادرست است؛ ${faNumber(e.remainingAttempts)} بار دیگر می‌توانید امتحان کنید.`
            : e.message);
          this.focus('code');
          return;
        }
        this.error.set(e);
      },
    });
  }

  /** بازگشت به گام موبایل برای اصلاح شماره */
  editMobile(): void {
    if (this.busy()) return;
    this.step.set('mobile');
    this.clearCode();
    this.error.set(null);
    this.fieldError.set('');
    this.notice.set('');
    this.focus('mobile');
  }

  private toCodeStep(mobile: string, resendIn: number, notice: string): void {
    this.sentTo.set(mobile);
    this.step.set('code');
    this.clearCode();
    this.notice.set(notice);
    this.resend.start(resendIn);
    this.focus('code');
  }

  private clearCode(): void {
    this.code.set('');
    const el = this.codeInput()?.nativeElement;
    if (el) el.value = '';
  }

  /** فوکوس روی فیلد؛ اگر گام تازه هنوز رسم نشده، پس از رسم */
  private focus(field: 'mobile' | 'code'): void {
    const el = () => (field === 'code' ? this.codeInput() : this.mobileInput())?.nativeElement;
    el()?.focus();
    afterNextRender(() => el()?.focus(), { injector: this.injector });
  }
}
