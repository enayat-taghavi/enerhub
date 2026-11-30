import type { CapacitorConfig } from '@capacitor/cli';

/**
 * پیکربندی Capacitor برای اپ موبایل پنل کارکنان انرهاب.
 *
 * هشدار حیاتی:
 * مقادیر زیر پس از اولین انتشار دائمی و تغییرناپذیر هستند:
 * - appId: 'ir.enerhub.panel'
 * - server.androidScheme: 'https'
 * - server.hostname: 'localhost'
 *
 * تغییر هر یک از این مقادیر مبدأ امنیتی (Origin) برنامه در WebView را تغییر داده
 * و دسترسی به پایگاه‌داده آفلاین کاربر (IndexedDB/Dexie) و localStorage را برای همیشه از بین می‌برد.
 */
const config: CapacitorConfig = {
  appId: 'ir.enerhub.panel',
  appName: 'انرهاب',
  webDir: 'dist-mobile/warehouse-app/browser',
  server: {
    androidScheme: 'https',
    hostname: 'localhost'
  },
  plugins: {
    CapacitorUpdater: {
      autoUpdate: false,
      // به‌روزرسانی فقط از سرور خودمان می‌آید (live-update.ts). نشانی‌های پیش‌فرض افزونه
      // (plugin.capgo.app) خالی می‌شوند تا هیچ آمار یا اطلاعات دستگاهی به سرور بیرونی نرود.
      statsUrl: '',
      channelUrl: '',
      updateUrl: ''
    }
  }
};

export default config;
