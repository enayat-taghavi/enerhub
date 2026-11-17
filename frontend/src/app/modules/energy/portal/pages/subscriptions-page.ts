import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { LoadingSkeletonComponent } from '../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { PersianDatePipe } from '../../../../shared/pipes/persian-date.pipe';
import { faDigits } from '../../../../core/utils/date-utils';
import { PortalApiService, PortalError, PortalRequest, readPortalError } from '../../api/portal-api.service';
import { PORTAL_ICONS } from '../../energy-icons';
import { PortalStatusChip } from '../status-chip';

/** راهنمای کوتاه هر وضعیت در فهرست */
const HINTS: Record<PortalRequest['status'], string> = {
  pending: 'کد تأیید شرکت گاز را وارد کنید تا ثبت کامل شود.',
  verified: 'در طرح بهینه‌سازی مصرف گاز ثبت شده است.',
  expired: 'مهلت وارد کردن کد تمام شد؛ می‌توانید دوباره ثبت کنید.',
  voided: 'این درخواست باطل شد؛ می‌توانید دوباره ثبت کنید.',
};

/** «اشتراک‌های من»: ثبت‌های خود مشترک از پرتال و ثبت‌های تأییدشده‌ی کارشناس با همین موبایل */
@Component({
  selector: 'portal-subscriptions-page',
  imports: [RouterLink, ActionButtonComponent, LoadingSkeletonComponent, SvgIconDirective, PersianDatePipe, PortalStatusChip],
  templateUrl: './subscriptions-page.html',
})
export class PortalSubscriptionsPage {
  private api = inject(PortalApiService);
  private router = inject(Router);

  readonly icons = PORTAL_ICONS;
  readonly hints = HINTS;
  readonly fa = faDigits;

  readonly items = signal<PortalRequest[]>([]);
  readonly loading = signal(true);
  readonly error = signal<PortalError | null>(null);

  constructor() {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.api.subscriptions().subscribe({
      next: res => {
        this.items.set(Array.isArray(res?.results) ? res.results : []);
        this.loading.set(false);
      },
      error: err => {
        this.error.set(readPortalError(err, 'دریافت اشتراک‌ها انجام نشد.'));
        this.loading.set(false);
      },
    });
  }

  add(): void {
    void this.router.navigate(['/add']);
  }
}
