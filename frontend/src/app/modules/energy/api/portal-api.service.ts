import { Injectable, inject } from '@angular/core';
import { Observable, from, switchMap } from 'rxjs';
import { ApiService } from '../../../core/api/api.service';
import type { EnrollmentStatus } from './enrollment-status';
import { EnergyError, readEnergyError } from './energy-error';
import { PowChallenge, PowSolution, solvePow } from './pow';

/** پیکربندی عمومی پرتال */
export interface PortalConfig {
  android_download_url?: string;
}

/** پاسخ درخواست کد ورود (ثانیه) */
export interface PortalCodeSent {
  expires_in: number;
  resend_in: number;
}

export interface PortalLogin {
  token: string;
  expires_at: string;
  account: { mobile: string };
}

export interface PortalMe {
  mobile: string;
  created_at: string;
}

/**
 * درخواست ثبت از نگاه مشترک (api/portal/). نام و شهر فقط پس از تأیید کد پر است.
 * `mine` نادرست یعنی کارمند ثبت کرده است: شناسه ندارد و صفحه‌ی وضعیت ندارد.
 */
export interface PortalRequest {
  id: number | null;
  mine: boolean;
  keyno: string;
  name: string;
  city_name: string;
  status: EnrollmentStatus;
  status_display: string;
  requested_at: string;
  expires_at: string | null;
  verified_at: string | null;
  /** فقط برای درخواست در انتظار */
  remaining_attempts: number | null;
  resends_left: number;
  /** ثانیه تا ارسال دوباره‌ی مجاز */
  resend_in: number;
}

export type PortalError = EnergyError<PortalRequest>;

export function readPortalError(err: unknown, fallback?: string): PortalError {
  return readEnergyError<PortalRequest>(err, fallback);
}

/**
 * کلاینت API پرتال مشترکین. پایه‌ی HTTP (ApiService) و خواندن خطا (energy-error.ts) با پنل کارکنان مشترک است.
 * پرتال صف آفلاین و کش ندارد: هر کار برخط است و داده‌ی مشترک روی دستگاه نمی‌ماند.
 * توکن نشست را رهگیر پرتال (portal/portal-auth.ts) در سرآیند می‌گذارد.
 */
@Injectable({ providedIn: 'root' })
export class PortalApiService {
  private api = inject(ApiService);

  config(): Observable<PortalConfig> {
    return this.api.get<PortalConfig>('portal/config');
  }

  /** درخواست کد ورود: اول معمای محاسباتی تازه از سرور گرفته و حل می‌شود (api/pow.ts)، بعد درخواست کد */
  requestCode(mobile: string): Observable<PortalCodeSent> {
    return this.api.post<PowChallenge>('portal/auth/challenge', {}).pipe(
      switchMap(challenge => from(this.solve(challenge))),
      switchMap(pow => this.api.post<PortalCodeSent>('portal/auth/request-code', { mobile, pow })),
    );
  }

  /** حل‌کننده‌ی معما؛ جدا تا آزمون‌ها بتوانند جایش را بگیرند */
  solve(challenge: PowChallenge): Promise<PowSolution> {
    return solvePow(challenge);
  }

  verifyCode(mobile: string, code: string): Observable<PortalLogin> {
    return this.api.post<PortalLogin>('portal/auth/verify-code', { mobile, code });
  }

  logout(): Observable<void> {
    return this.api.post<void>('portal/auth/logout', {});
  }

  me(): Observable<PortalMe> {
    return this.api.get<PortalMe>('portal/me');
  }

  subscriptions(): Observable<{ results: PortalRequest[] }> {
    return this.api.get<{ results: PortalRequest[] }>('portal/subscriptions');
  }

  /** ثبت اشتراک؛ سرور همیشه موبایل تأییدشده‌ی خود مشترک را به کاروران می‌فرستد */
  submit(keyno: string): Observable<PortalRequest> {
    return this.api.post<PortalRequest>('portal/subscriptions', { keyno });
  }

  getRequest(id: number): Observable<PortalRequest> {
    return this.api.get<PortalRequest>(`portal/requests/${id}`);
  }

  verify(id: number, otp: string): Observable<PortalRequest> {
    return this.api.post<PortalRequest>(`portal/requests/${id}/verify`, { otp });
  }

  resend(id: number): Observable<PortalRequest> {
    return this.api.post<PortalRequest>(`portal/requests/${id}/resend`, {});
  }
}
