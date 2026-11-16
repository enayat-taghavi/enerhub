import 'zone.js';
import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { preventIosInputZoom } from './app/core/utils/ios-viewport';
import { hideBootSplash } from './app/core/utils/boot-splash';

// آیفون روی ورودی‌های ریز زوم می‌کند و صفحه زوم‌شده می‌ماند (اسکرول اضافه)
preventIosInputZoom(typeof document !== 'undefined' ? document : undefined,
                    typeof navigator !== 'undefined' ? navigator : undefined);

bootstrapApplication(App, appConfig)
  .then(() => hideBootSplash())
  .catch((err) => {
    // خطای راه‌اندازی: صفحهٔ انتظار کنار می‌رود تا صفحه برای همیشه روی «در حال بارگذاری» نماند
    hideBootSplash();
    console.error(err);
  });
