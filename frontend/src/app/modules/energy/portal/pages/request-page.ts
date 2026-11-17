import { Component, ElementRef, OnInit, inject, input, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { LoadingSkeletonComponent } from '../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { PersianDatePipe } from '../../../../shared/pipes/persian-date.pipe';
import { faDigits } from '../../../../core/utils/date-utils';
import { PortalApiService, PortalError, PortalRequest, readPortalError } from '../../api/portal-api.service';
import { digitsOnly, faNumber } from '../../energy-format';
import { PORTAL_ICONS } from '../../energy-icons';
import { createCountdown } from '../countdown';
import { PortalStatusChip } from '../status-chip';

const OTP_MAX = 10;
const OTP_FIELD_ERRORS = ['INVALID_OTP', 'INVALID_OTP_FORMAT', 'OTP_REQUIRED', 'MISSING_PARAMETERS'];

/** «وضعیت درخواست»: کد تأیید شرکت گاز، ارسال دوباره، و نتیجه‌ی ثبت */
@Component({
  selector: 'portal-request-page',
  imports: [ActionButtonComponent, LoadingSkeletonComponent, SvgIconDirective, PersianDatePipe, PortalStatusChip],
  templateUrl: './request-page.html',
})
export class PortalRequestPage implements OnInit {
  private api = inject(PortalApiService);
  private router = inject(Router);

  /** پارامتر مسیر requests/:id (withComponentInputBinding) */
  readonly id = input<string>();

  readonly icons = PORTAL_ICONS;
  readonly fa = faDigits;
  readonly faNumber = faNumber;

  readonly request = signal<PortalRequest | null>(null);
  readonly loading = signal(true);
  readonly loadError = signal<PortalError | null>(null);
  readonly otp = signal('');
  readonly busy = signal<'verify' | 'resend' | null>(null);
  readonly error = signal<PortalError | null>(null);
  readonly fieldError = signal('');
  readonly notice = signal('');
  readonly resend = createCountdown();

  private readonly otpInput = viewChild<ElementRef<HTMLInputElement>>('otpInput');

  ngOnInit(): void {
    this.load();
  }

  private requestId(): number | null {
    const id = Number(this.id());
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  load(): void {
    const id = this.requestId();
    this.loadError.set(null);
    if (id === null) {
      this.loading.set(false);
      this.loadError.set({ code: 'REQUEST_NOT_FOUND', message: 'این درخواست پیدا نشد.', fields: {} });
      return;
    }
    this.loading.set(true);
    this.api.getRequest(id).subscribe({
      next: req => {
        this.setRequest(req);
        this.loading.set(false);
      },
      error: err => {
        this.loadError.set(readPortalError(err, 'دریافت درخواست انجام نشد.'));
        this.loading.set(false);
      },
    });
  }

  onOtpInput(el: HTMLInputElement): void {
    const digits = digitsOnly(el.value).slice(0, OTP_MAX);
    if (el.value !== digits) el.value = digits;
    this.otp.set(digits);
    this.fieldError.set('');
  }

  verify(): void {
    const req = this.request();
    if (!req?.id || this.busy()) return;
    const otp = this.otp();
    if (!otp) {
      this.fieldError.set('کدی را که شرکت گاز پیامک کرد وارد کنید.');
      this.otpInput()?.nativeElement.focus();
      return;
    }
    this.error.set(null);
    this.notice.set('');
    this.busy.set('verify');
    this.api.verify(req.id, otp).subscribe({
      next: done => {
        this.busy.set(null);
        this.clearOtp();
        this.setRequest(done);
      },
      error: err => {
        this.busy.set(null);
        const e = readPortalError(err, 'تأیید کد انجام نشد؛ دوباره تلاش کنید.');
        if (e.request) this.setRequest(e.request);
        this.clearOtp();
        if (OTP_FIELD_ERRORS.includes(e.code) && this.request()?.status === 'pending') {
          const left = e.remainingAttempts ?? this.request()?.remaining_attempts;
          this.fieldError.set(e.code === 'INVALID_OTP' && left !== undefined && left !== null
            ? `کد اشتباه است؛ ${faNumber(left)} بار دیگر می‌توانید امتحان کنید.`
            : e.message);
          this.otpInput()?.nativeElement.focus();
          return;
        }
        this.error.set(e);
      },
    });
  }

  resendCode(): void {
    const req = this.request();
    if (!req?.id || this.busy() || this.resend.seconds() > 0 || req.resends_left <= 0) return;
    this.error.set(null);
    this.notice.set('');
    this.busy.set('resend');
    this.api.resend(req.id).subscribe({
      next: updated => {
        this.busy.set(null);
        this.setRequest(updated);
        this.notice.set('کد تأیید دوباره پیامک شد.');
      },
      error: err => {
        this.busy.set(null);
        const e = readPortalError(err, 'ارسال دوباره انجام نشد؛ کمی بعد تلاش کنید.');
        if (e.request) this.setRequest(e.request);
        if (e.retryAfter) this.resend.start(e.retryAfter);
        this.error.set(e);
      },
    });
  }

  backToList(): void {
    void this.router.navigate(['/']);
  }

  registerAgain(): void {
    const keyno = this.request()?.keyno;
    void this.router.navigate(['/add'], keyno ? { queryParams: { keyno } } : {});
  }

  private setRequest(req: PortalRequest): void {
    this.request.set(req);
    if (req.status === 'pending') this.resend.start(req.resend_in);
    else this.resend.stop();
  }

  private clearOtp(): void {
    this.otp.set('');
    const el = this.otpInput()?.nativeElement;
    if (el) el.value = '';
  }
}
