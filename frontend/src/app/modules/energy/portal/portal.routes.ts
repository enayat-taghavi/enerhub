import { Routes } from '@angular/router';
import { BRANDING } from '../../../core/branding';
import { portalAuthGuard, portalGuestGuard } from './portal-auth';
import { PortalShell } from './portal-shell';

const title = (page: string) => `${page} — ${BRANDING.shortName}`;

/** مسیرهای پرتال مشترکین؛ صفحه‌ها تنبل بار می‌شوند تا بسته‌ی اولیه کوچک بماند */
export const PORTAL_ROUTES: Routes = [
  {
    path: 'login',
    canActivate: [portalGuestGuard],
    title: title('ورود'),
    loadComponent: () => import('./pages/login-page').then(m => m.PortalLoginPage),
  },
  {
    path: '',
    canActivate: [portalAuthGuard],
    component: PortalShell,
    children: [
      {
        path: '',
        pathMatch: 'full',
        title: title('اشتراک‌های من'),
        loadComponent: () => import('./pages/subscriptions-page').then(m => m.PortalSubscriptionsPage),
      },
      {
        path: 'add',
        title: title('افزودن اشتراک'),
        loadComponent: () => import('./pages/add-page').then(m => m.PortalAddPage),
      },
      {
        path: 'requests/:id',
        title: title('وضعیت درخواست'),
        loadComponent: () => import('./pages/request-page').then(m => m.PortalRequestPage),
      },
    ],
  },
  { path: '**', redirectTo: '' },
];
