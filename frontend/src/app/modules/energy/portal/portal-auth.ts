import { inject } from '@angular/core';
import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { CanActivateFn, Router } from '@angular/router';
import { catchError, throwError } from 'rxjs';
import { environment } from '../../../../environments/environment';
import { PortalSession } from './portal-session';

const PORTAL_API = `${environment.apiUrl}/portal/`;
/** ورود و پیکربندی بی‌توکن است؛ ۴۰۱ نمی‌دهد و نشست را هم نمی‌بندد */
const PUBLIC_API = [`${PORTAL_API}config/`, `${PORTAL_API}auth/request-code/`, `${PORTAL_API}auth/verify-code/`];

/**
 * آدرس برگشت پس از ورود: فقط صفحه‌های خود پرتال (جلوی هدایت باز به بیرون).
 * `/`، `/add`، `/add?keyno=<رقم>` و `/requests/<شناسه>`
 */
export function portalReturnUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return /^\/(?:add(?:\?keyno=\d{1,30})?|requests\/[1-9]\d{0,9})?$/.test(raw) ? raw : null;
}

/** توکن مشترک فقط روی api/portal/ فرستاده می‌شود؛ ۴۰۱ یعنی نشست تمام شده و کاربر به صفحه‌ی ورود می‌رود */
export const portalAuthInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith(PORTAL_API) || PUBLIC_API.includes(req.url)) return next(req);
  const session = inject(PortalSession);
  const router = inject(Router);
  const token = session.token();
  const authed = token ? req.clone({ setHeaders: { Authorization: `Subscriber ${token}` } }) : req;
  return next(authed).pipe(
    catchError((err: unknown) => {
      if (err instanceof HttpErrorResponse && err.status === 401) {
        session.end();
        const current = portalReturnUrl(router.url);
        void router.navigate(['/login'], current && current !== '/' ? { queryParams: { returnUrl: current } } : {});
      }
      return throwError(() => err);
    }),
  );
};

/** صفحه‌های مشترک فقط با نشست؛ بی‌نشست به ورود با آدرس برگشت */
export const portalAuthGuard: CanActivateFn = (_route, state) => {
  if (inject(PortalSession).signedIn()) return true;
  const back = portalReturnUrl(state.url);
  return inject(Router).createUrlTree(['/login'], back && back !== '/' ? { queryParams: { returnUrl: back } } : {});
};

/** صفحه‌ی ورود برای کسی که نشست دارد لازم نیست */
export const portalGuestGuard: CanActivateFn = () =>
  inject(PortalSession).signedIn() ? inject(Router).createUrlTree(['/']) : true;
