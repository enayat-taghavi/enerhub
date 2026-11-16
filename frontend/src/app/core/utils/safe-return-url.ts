/**
 * آدرس برگشت (`returnUrl`) فقط مسیر داخلی برنامه پذیرفته می‌شود: با `/app/` شروع شود،
 * `//` یا `\` نداشته باشد (جلوی هدایت باز). در غیر این صورت `null`.
 */
export function safeAppReturnUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const url = raw.trim();
  if (!url.startsWith('/app/')) return null;
  if (url.includes('//') || url.includes('\\')) return null;
  // نویسهٔ کنترلی (مثل خط تازه) در آدرس پذیرفته نیست
  if (/[\u0000-\u001f\u007f]/.test(url)) return null;
  return url;
}
