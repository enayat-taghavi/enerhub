import type { CapacitorConfig } from '@capacitor/cli';

/**
 * پیکربندی Capacitor برای اپ موبایل پرتال مشترکین انرهاب.
 * مقادیر appId، androidScheme و hostname پس از اولین انتشار دائمی هستند.
 */
const config: CapacitorConfig = {
  appId: 'ir.enerhub.app',
  appName: 'انرهاب مشترکین',
  webDir: '../dist-mobile/portal/browser',
  server: {
    androidScheme: 'https',
    hostname: 'localhost',
  },
};

export default config;
