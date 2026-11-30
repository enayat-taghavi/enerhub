import { ApplicationConfig, inject, provideAppInitializer, provideBrowserGlobalErrorListeners, provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideRouter, withComponentInputBinding, withInMemoryScrolling } from '@angular/router';
import { apiOriginInterceptor } from '../../../core/interceptors/api-origin.interceptor';
import { WebUpdateService, provideAppServiceWorker } from '../../../core/platform/web-update.service';
import { PORTAL_ROUTES } from './portal.routes';
import { portalAuthInterceptor } from './portal-auth';

export const portalConfig: ApplicationConfig = {
  providers: [
    provideZonelessChangeDetection(),
    provideBrowserGlobalErrorListeners(),
    provideRouter(PORTAL_ROUTES, withComponentInputBinding(), withInMemoryScrolling({ scrollPositionRestoration: 'top' })),
    provideHttpClient(withInterceptors([portalAuthInterceptor, apiOriginInterceptor])),
    provideAppServiceWorker(),
    provideAppInitializer(() => {
      inject(WebUpdateService).init();
    }),
  ],
};
