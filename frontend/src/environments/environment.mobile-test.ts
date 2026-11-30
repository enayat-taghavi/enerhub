/**
 * Environment — Mobile Staging / Test (test-panel.enerhub.ir)
 * در زمان build آزمایشی اپ موبایل پنل کارکنان استفاده می‌شود
 */

export const environment = {
  production: true,
  apiUrl: '/api',
  accessTokenLifetime: 15 * 60 * 1000,
  useMockData: false,
  // Local-First شمارش: false = برگشت فوری به مسیر سرور-محور قبلی (feature flag)
  useLocalFirstCounting: true,
  serverOrigin: 'https://test-panel.enerhub.ir',
  appChannel: 'direct',
};
