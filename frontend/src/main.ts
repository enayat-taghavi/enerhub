// zone.js is loaded from the "polyfills" option of angular.json, not here: only then does the build turn
// async/await into code zone.js can follow; native await inside a Dexie transaction commits it too early
// (PrematureCommitError) and the local store never reports changes (live updates plan, 23 Nov 2026)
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
