import { Component, ElementRef, OnInit, computed, inject, input, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { faDigits } from '../../../../core/utils/date-utils';
import { PortalApiService, PortalError, readPortalError } from '../../api/portal-api.service';
import { digitsOnly } from '../../energy-format';
import { PORTAL_ICONS } from '../../energy-icons';
import { PortalSession } from '../portal-session';

const KEYNO_MAX = 30;
const KEYNO_FIELD_ERRORS = ['KEYNO_REQUIRED', 'INVALID_KEYNO', 'INVALID_PROVINCE_CODE'];

/** «افزودن اشتراک»: شماره‌ی اشتراک؛ پس از ثبت، صفحه‌ی وضعیت برای کد شرکت گاز باز می‌شود */
@Component({
  selector: 'portal-add-page',
  imports: [ActionButtonComponent, SvgIconDirective],
  templateUrl: './add-page.html',
})
export class PortalAddPage implements OnInit {
  private api = inject(PortalApiService);
  private router = inject(Router);
  private session = inject(PortalSession);

  /** پارامتر keyno نشانی برای «ثبت دوباره» (withComponentInputBinding) */
  readonly keyno = input<string>();

  readonly icons = PORTAL_ICONS;
  readonly mobile = computed(() => faDigits(this.session.mobile()));
  readonly value = signal('');
  readonly busy = signal(false);
  readonly error = signal<PortalError | null>(null);
  readonly fieldError = signal('');

  private readonly keynoInput = viewChild<ElementRef<HTMLInputElement>>('keynoInput');

  ngOnInit(): void {
    const prefill = digitsOnly(this.keyno()).slice(0, KEYNO_MAX);
    if (prefill) this.value.set(prefill);
  }

  onInput(value: string): void {
    this.value.set(value);
    this.fieldError.set('');
  }

  back(): void {
    void this.router.navigate(['/']);
  }

  submit(): void {
    if (this.busy()) return;
    const keyno = digitsOnly(this.value());
    this.error.set(null);
    if (!keyno) return this.invalid('شماره‌ی اشتراک گاز را وارد کنید.');
    if (keyno.length > KEYNO_MAX) return this.invalid('شماره‌ی اشتراک بیش از اندازه بلند است.');
    this.fieldError.set('');
    this.busy.set(true);
    this.api.submit(keyno).subscribe({
      next: req => {
        this.busy.set(false);
        void this.router.navigate(req.id ? ['/requests', req.id] : ['/'], { replaceUrl: true });
      },
      error: err => {
        this.busy.set(false);
        const e = readPortalError(err, 'ثبت اشتراک انجام نشد؛ دوباره تلاش کنید.');
        if (KEYNO_FIELD_ERRORS.includes(e.code)) return this.invalid(e.message);
        this.error.set(e);
      },
    });
  }

  private invalid(message: string): void {
    this.fieldError.set(message);
    this.keynoInput()?.nativeElement.focus();
  }
}
