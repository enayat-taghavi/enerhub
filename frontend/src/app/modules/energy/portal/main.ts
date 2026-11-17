import { bootstrapApplication } from '@angular/platform-browser';
import { PortalApp } from './portal-app';
import { portalConfig } from './portal.config';

/** پرتال مشترکین (test.enerhub.ir / app.enerhub.ir): برنامه‌ی جدا از پنل کارکنان، بی zone.js و بی Service Worker */
bootstrapApplication(PortalApp, portalConfig).catch(err => console.error(err));
