/**
 * صفحهٔ انتظار index.html (`#boot-splash`): تا راه‌اندازی برنامه دیده می‌شود و پیش از بازسازی صفحه
 * (تغییر شرکت) دوباره نشان داده می‌شود تا کاربر به جای صفحهٔ سفید، لوگو و پیام ببیند.
 */
const SPLASH_ID = 'boot-splash';
/** نام شرکت مقصد برای اسکریپت index.html پس از بازسازی صفحه */
export const BOOT_SPLASH_COMPANY_KEY = 'boot-splash-company';

/** پس از راه‌اندازی برنامه: صفحهٔ انتظار پنهان می‌شود (حذف نمی‌شود تا دوباره نشان داده شود) */
export function hideBootSplash(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): void {
  const el = doc?.getElementById(SPLASH_ID);
  if (el) el.style.display = 'none';
}

/** پیش از بازسازی صفحه برای رفتن به شرکت دیگر */
export function showCompanySwitchSplash(companyName: string | null | undefined,
                                        doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): void {
  const name = (companyName ?? '').trim();
  try {
    if (name) sessionStorage.setItem(BOOT_SPLASH_COMPANY_KEY, name);
  } catch {
    // حافظهٔ نشست بسته است: پس از بازسازی همان پیام پیش‌فرض دیده می‌شود
  }
  const el = doc?.getElementById(SPLASH_ID);
  if (!el) return;
  const text = doc!.getElementById(SPLASH_ID + '-text');
  if (text) text.textContent = name ? `در حال رفتن به شرکت «${name}»…` : 'در حال بارگذاری…';
  el.style.display = 'flex';
}
