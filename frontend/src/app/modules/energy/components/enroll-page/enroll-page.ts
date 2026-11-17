import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { CommandCenterComponent } from '../../../../shared/components/command-center';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { LoadingSkeletonComponent } from '../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { STATUS_ICONS } from '../../../../shared/icons/semantic-icons';
import { PersianDatePipe } from '../../../../shared/pipes/persian-date.pipe';
import { normalizeDigits } from '../../../../core/utils/date-utils';
import { EnergyApiService, EnergyError, EnrollmentRequest, readEnergyError } from '../../api/energy-api.service';
import { ENERGY_ICONS } from '../../energy-icons';
import { EnergyLeaveAware } from '../../energy-leave.guard';
import { digitsOnly, faCountdown, faNumber, isIranMobile } from '../../energy-format';

/** بیشترین فاصله‌ی ارسال دوباره (راهنمای کاروران ۱.۰.۷)؛ فقط برای مهار ساعت نادرست دستگاه */
const MAX_RESEND_GAP_MS = 120_000;

type Busy = 'load' | 'submit' | 'verify' | 'resend' | null;

/** «ثبت اشتراک»: شماره‌ی اشتراک، مشخصات مشترک از کاروران، کد تأیید پیامکی و ارسال دوباره */
@Component({
  selector: 'app-energy-enroll-page',
  standalone: true,
  imports: [CommonModule, FormsModule, CommandCenterComponent, ActionButtonComponent, LoadingSkeletonComponent, SvgIconDirective, PersianDatePipe],
  templateUrl: './enroll-page.html',
})
export class EnergyEnrollPage implements OnInit, EnergyLeaveAware {
  private api = inject(EnergyApiService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private toast = inject(ToastService);
  private confirmDialog = inject(ConfirmDialogService);

  readonly icons = ENERGY_ICONS;
  readonly statusIcons = STATUS_ICONS;
  readonly faNumber = faNumber;

  keyno = '';
  mobile = '';
  otp = '';

  readonly request = signal<EnrollmentRequest | null>(null);
  readonly busy = signal<Busy>(null);
  readonly error = signal<EnergyError | null>(null);
  readonly fieldErrors = signal<Record<string, string>>({});
  /** از پاسخ آخرین ارسال دوباره؛ پیش از آن نامعلوم */
  readonly remainingResends = signal<number | null>(null);
  /** شناسه‌ی درخواستی که بارگذاری‌اش از فهرست ناموفق بود (برای «تلاش دوباره») */
  readonly loadFailedId = signal<number | null>(null);

  private readonly now = signal(Date.now());
  /** زمان مجاز ارسال دوباره روی ساعت همین دستگاه */
  private readonly resendAt = signal(0);

  readonly step = computed<'form' | 'otp' | 'done'>(() => {
    const r = this.request();
    if (!r) return 'form';
    return r.status === 'pending' ? 'otp' : 'done';
  });
  readonly resendSeconds = computed(() => Math.max(0, Math.ceil((this.resendAt() - this.now()) / 1000)));
  readonly resendCountdown = computed(() => faCountdown(this.resendSeconds()));
  readonly resendBlocked = computed(() => this.resendSeconds() > 0 || this.remainingResends() === 0);

  constructor() {
    const timer = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  ngOnInit(): void {
    const id = Number(this.route.snapshot.queryParamMap.get('request'));
    if (Number.isInteger(id) && id > 0) this.load(id);
  }

  /** ادامه‌ی درخواستی که از فهرست درخواست‌ها باز شده است */
  private load(id: number): void {
    this.busy.set('load');
    this.error.set(null);
    this.loadFailedId.set(null);
    this.api.getEnrollment(id).subscribe({
      next: req => { this.setRequest(req); this.busy.set(null); },
      error: err => {
        this.error.set(readEnergyError(err, 'دریافت درخواست انجام نشد.'));
        this.loadFailedId.set(id);
        this.busy.set(null);
      },
    });
  }

  retryLoad(): void {
    const id = this.loadFailedId();
    if (id) this.load(id);
  }

  private setRequest(req: EnrollmentRequest): void {
    this.request.set(req);
    if (req.next_resend_at) {
      const wait = Math.min(Math.max(Date.parse(req.next_resend_at) - Date.now(), 0), MAX_RESEND_GAP_MS);
      this.resendAt.set(Date.now() + (Number.isFinite(wait) ? wait : 0));
    } else {
      this.resendAt.set(0);
    }
  }

  submit(): void {
    if (this.busy()) return;
    const keyno = digitsOnly(this.keyno);
    const mobile = normalizeDigits(this.mobile).replace(/[\s-]/g, '');
    const fields: Record<string, string> = {};
    this.loadFailedId.set(null);
    if (!keyno) fields['keyno'] = 'شماره‌ی اشتراک را وارد کنید.';
    else if (keyno.length > 30) fields['keyno'] = 'شماره‌ی اشتراک بیش از اندازه بلند است.';
    if (mobile && !isIranMobile(mobile)) fields['mobile'] = 'شماره‌ی موبایل درست نیست (مانند ۰۹۱۲۳۴۵۶۷۸۹).';
    this.fieldErrors.set(fields);
    this.error.set(null);
    if (Object.keys(fields).length) return;

    this.busy.set('submit');
    this.api.submit(keyno, mobile || undefined).subscribe({
      next: req => {
        this.setRequest(req);
        this.remainingResends.set(null);
        this.otp = '';
        this.busy.set(null);
        this.toast.success('کد تأیید برای مشترک پیامک شد.');
      },
      error: err => {
        const e = readEnergyError(err, 'ثبت اولیه انجام نشد.');
        this.fieldErrors.set(e.fields);
        this.error.set(e);
        this.busy.set(null);
      },
    });
  }

  verify(): void {
    const req = this.request();
    if (!req || this.busy()) return;
    const otp = digitsOnly(this.otp);
    if (!otp) {
      this.fieldErrors.set({ otp: 'کد پیامک‌شده به مشترک را وارد کنید.' });
      return;
    }
    this.fieldErrors.set({});
    this.error.set(null);
    this.busy.set('verify');
    this.api.verify(req.id, otp).subscribe({
      next: done => {
        this.otp = '';
        this.setRequest(done);
        this.busy.set(null);
        this.toast.success('اشتراک با موفقیت ثبت شد.');
      },
      error: err => {
        const e = readEnergyError(err, 'تأیید کد انجام نشد.');
        if (e.request) this.setRequest(e.request);
        this.otp = '';
        this.error.set(e);
        this.busy.set(null);
      },
    });
  }

  resend(): void {
    const req = this.request();
    if (!req || this.busy() || this.resendBlocked()) return;
    this.error.set(null);
    this.busy.set('resend');
    this.api.resend(req.id).subscribe({
      next: res => {
        this.setRequest(res.request);
        this.remainingResends.set(res.remaining_resends);
        if (res.next_resend_after > 0) this.resendAt.set(Date.now() + Math.min(res.next_resend_after * 1000, MAX_RESEND_GAP_MS));
        this.busy.set(null);
        this.toast.success('کد تأیید دوباره پیامک شد.');
      },
      error: err => {
        const e = readEnergyError(err, 'ارسال دوباره انجام نشد.');
        if (e.request) this.setRequest(e.request);
        if (e.retryAfter) this.resendAt.set(Date.now() + Math.min(e.retryAfter * 1000, MAX_RESEND_GAP_MS));
        if (e.code === 'RESEND_LIMIT_EXCEEDED') this.remainingResends.set(0);
        this.error.set(e);
        this.busy.set(null);
      },
    });
  }

  /** شروع ثبت تازه؛ درخواست قبلی در فهرست درخواست‌ها می‌ماند */
  startOver(): void {
    this.request.set(null);
    this.keyno = '';
    this.mobile = '';
    this.otp = '';
    this.error.set(null);
    this.fieldErrors.set({});
    this.remainingResends.set(null);
    this.resendAt.set(0);
    if (this.route.snapshot.queryParamMap.has('request')) {
      void this.router.navigate([], { relativeTo: this.route, queryParams: {} });
    }
  }

  goToRequests(): void {
    void this.router.navigate(['/app/energy/requests']);
  }

  /** فقط فرم پرشده‌ای که هنوز فرستاده نشده پرسیده می‌شود؛ درخواست در انتظار در فهرست می‌ماند */
  async confirmLeave(): Promise<boolean> {
    if (this.step() !== 'form' || (!this.keyno.trim() && !this.mobile.trim())) return true;
    const result = await this.confirmDialog.open({
      title: 'ثبت ناتمام',
      message: 'شماره‌ی واردشده هنوز فرستاده نشده است. صفحه را ترک می‌کنید؟',
      type: 'warning',
      confirmText: 'ترک صفحه',
      cancelText: 'ماندن',
    });
    return result === true;
  }
}
