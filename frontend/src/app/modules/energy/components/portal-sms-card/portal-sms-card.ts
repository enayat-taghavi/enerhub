import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { LoadingSkeletonComponent } from '../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { StatusBadgeComponent } from '../../../../shared/components/status-badge/status-badge.component';
import { ToggleSwitchComponent } from '../../../../shared/components/toggle-switch/toggle-switch.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { STATUS_ICONS } from '../../../../shared/icons/semantic-icons';
import { PersianDatePipe } from '../../../../shared/pipes/persian-date.pipe';
import { EnergyApiService, PortalSmsState, readEnergyError } from '../../api/energy-api.service';
import { faNumber } from '../../energy-format';
import { ENERGY_ICONS } from '../../energy-icons';

/** زیر این مانده (ریال) هشدار اعتبار کم نشان داده می‌شود؛ حدود هزار پیامک کد ورود */
export const LOW_CREDIT_RIAL = 2_000_000;

/** معنای کدهای خطای کاوه‌نگار (https://kavenegar.com/rest.html) و خطاهای اتصال ما */
const ERROR_TEXT: Record<string, string> = {
  KAVENEGAR_401: 'حساب کاوه‌نگار غیرفعال است.',
  KAVENEGAR_403: 'کلید API نادرست است.',
  KAVENEGAR_416: 'IP این سرور در تنظیمات امنیتی کاوه‌نگار مجاز نیست.',
  KAVENEGAR_418: 'اعتبار حساب کاوه‌نگار کافی نیست.',
  KAVENEGAR_424: 'الگو پیدا نشد یا هنوز تأیید نشده است؛ نام الگو را بررسی کنید.',
  KAVENEGAR_426: 'سرویس کد تأیید طرح «پیشرفته» کاوه‌نگار را می‌خواهد.',
  KAVENEGAR_429: 'IP این سرور در کاوه‌نگار محدود شده است.',
  KAVENEGAR_451: 'IP این سرور به‌خاطر تماس زیاد در کاوه‌نگار محدود شده است.',
  KAVENEGAR_501: 'حساب هنوز تأیید نشده و فقط به موبایل صاحب حساب پیامک می‌رود.',
  NETWORK_ERROR: 'سرور به کاوه‌نگار نرسید.',
  BAD_RESPONSE: 'پاسخ کاوه‌نگار خوانا نبود.',
};

/**
 * «پیامک پرتال مشترکین» در صفحه‌ی اتصال کاروران: کلید API (فقط‌نوشتنی، رمزدار روی سرور) و نام الگوی کاوه‌نگار،
 * و بررسی اتصال که فقط مانده‌ی اعتبار را می‌خواند. فقط در شرکت پرتال نشان داده می‌شود.
 */
@Component({
  selector: 'app-energy-portal-sms-card',
  standalone: true,
  imports: [FormsModule, ActionButtonComponent, LoadingSkeletonComponent, StatusBadgeComponent, ToggleSwitchComponent,
    SvgIconDirective, PersianDatePipe],
  templateUrl: './portal-sms-card.html',
})
export class EnergyPortalSmsCard implements OnInit {
  private api = inject(EnergyApiService);
  private toast = inject(ToastService);

  readonly icons = ENERGY_ICONS;
  readonly statusIcons = STATUS_ICONS;
  readonly state = signal<PortalSmsState | null>(null);
  readonly loading = signal(false);
  readonly loadOffline = signal(false);
  readonly busy = signal<'save' | 'test' | null>(null);
  readonly loadError = signal('');
  readonly saveError = signal('');
  readonly fieldErrors = signal<Record<string, string>>({});

  template = '';
  apiKey = '';
  isActive = true;

  /** مانده فقط از بررسی موفق؛ پس از بررسی ناموفق عدد کهنه نشان داده نمی‌شود */
  readonly creditToman = computed(() => {
    if (this.state()?.last_check_ok !== true) return '';
    const rial = this.state()?.remain_credit;
    return rial === null || rial === undefined ? '' : faNumber(Math.floor(rial / 10));
  });
  readonly lowCredit = computed(() => {
    if (this.state()?.last_check_ok !== true) return false;
    const rial = this.state()?.remain_credit;
    return rial !== null && rial !== undefined && rial < LOW_CREDIT_RIAL;
  });
  readonly errorText = computed(() => {
    const code = this.state()?.last_error_code;
    return code ? (ERROR_TEXT[code] ?? 'خطای کاوه‌نگار') : '';
  });

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loadError.set('');
    this.loading.set(true);
    this.api.getPortalSms().subscribe({
      next: s => { this.apply(s); this.loading.set(false); },
      error: err => {
        this.loading.set(false);
        // مجوز ندارد: بخش نشان داده نمی‌شود
        if ((err as { status?: number })?.status === 403) { this.state.set({ available: false }); return; }
        const e = readEnergyError(err, 'دریافت تنظیم پیامک پرتال انجام نشد.');
        this.loadOffline.set(e.code === 'OFFLINE');
        this.loadError.set(e.message);
      },
    });
  }

  private apply(s: PortalSmsState): void {
    this.state.set(s);
    this.template = s.template || '';
    this.isActive = s.is_active ?? true;
    this.apiKey = '';
  }

  hasChanges(): boolean {
    const s = this.state();
    if (!s?.available) return false;
    return this.apiKey !== '' || this.template.trim() !== (s.template || '') || this.isActive !== (s.is_active ?? true);
  }

  save(): void {
    if (this.busy()) return;
    const s = this.state();
    const template = this.template.trim();
    const fields: Record<string, string> = {};
    if (!template) fields['template'] = 'نام الگوی کاوه‌نگار را وارد کنید.';
    if (!this.apiKey.trim() && !s?.has_key) fields['api_key'] = 'کلید API کاوه‌نگار را وارد کنید.';
    this.fieldErrors.set(fields);
    this.saveError.set('');
    if (Object.keys(fields).length) return;

    this.busy.set('save');
    const body: { template: string; api_key?: string; is_active: boolean } = { template, is_active: this.isActive };
    if (this.apiKey.trim()) body.api_key = this.apiKey.trim();
    this.api.savePortalSms(body).subscribe({
      next: saved => {
        this.apply(saved);
        this.busy.set(null);
        this.toast.success('تنظیم پیامک پرتال ذخیره شد.');
      },
      error: err => {
        const e = readEnergyError(err, 'ذخیره‌ی تنظیم پیامک انجام نشد.');
        this.fieldErrors.set(e.fields);
        this.saveError.set(e.message);
        this.busy.set(null);
      },
    });
  }

  test(): void {
    if (this.busy() || !this.state()?.has_key) return;
    this.busy.set('test');
    this.saveError.set('');
    this.api.testPortalSms().subscribe({
      next: s => {
        this.state.set(s);
        this.busy.set(null);
        if (s.last_check_ok) this.toast.success('اتصال به کاوه‌نگار برقرار است.');
        else this.toast.error('اتصال به کاوه‌نگار برقرار نشد.');
      },
      error: err => {
        this.saveError.set(readEnergyError(err, 'بررسی اتصال انجام نشد.').message);
        this.busy.set(null);
      },
    });
  }
}
