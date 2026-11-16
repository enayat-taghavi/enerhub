/**
 * ابزار تولید هوشمند شرح بابت پرداخت‌های بانکی (پایا / ساتنا) با سقف ۳۰ کاراکتر
 * همراه با اختصارات خودکار حسابداری و برش در مرز کلمات (Word-Boundary Cut).
 */

/** سقف طول شرح بابت بانکی (پایا / ساتنا) */
export const BANK_MEMO_MAX_LENGTH = 30;

export const JALALI_MONTH_NAMES_FA: readonly string[] = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'
];

/**
 * کلمات ربط و عبارات توقف جهت آزادسازی فضای شرح بابت
 */
const STOP_WORDS = new Set([
  'بابت',
  'جهت',
  'برای',
  'به',
  'از',
  'در',
  'فاکتور',
  'فاکتورشماره',
  'شماره',
]);

/**
 * جدول اختصارات هوشمند مالی و ساختمانی (پشتیبانی کامل از نویسه‌های یونیکد فارسی)
 */
const ABBREVIATIONS: ReadonlyArray<[RegExp, string]> = [
  [/صورت\s*وضعیت/gu, 'ص‌وضعیت'],
  [/صورتحساب/gu, 'ص‌حساب'],
  [/(^|\s)شرکت(?=\s|$)/gu, '$1ش'],
  [/(^|\s)مهندس(?=\s|$)/gu, '$1م'],
  [/(^|\s)دستگاه(?=\s|$)/gu, '$1دست'],
  [/(^|\s)تنخواه(?=\s|$)/gu, '$1تن'],
  [/(^|\s)ساختمان(?=\s|$)/gu, '$1ساخت'],
  [/(^|\s)پروژه\s+/gu, '$1'],
];

/**
 * تبدیل تاریخ شمسی به ساختار «عدد روز + ماه» (مثلاً: "15 آبان")
 */
export function formatPaymentDayMonth(dateStr: string | null | undefined): string {
  if (!dateStr) return '';
  const clean = String(dateStr).trim().replace(/[^\d/ -]/g, '');
  const parts = clean.split(/[/ -]/).filter(Boolean);
  let month = 0;
  let day = 0;

  if (parts.length >= 3) {
    month = parseInt(parts[1], 10);
    day = parseInt(parts[2], 10);
  } else if (clean.length === 8 && /^\d{8}$/.test(clean)) {
    month = parseInt(clean.substring(4, 6), 10);
    day = parseInt(clean.substring(6, 8), 10);
  }

  if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
    const monthName = JALALI_MONTH_NAMES_FA[month - 1];
    return `${day} ${monthName}`;
  }
  return '';
}

/**
 * اعمال اختصارات هوشمند، حذف کلمات زائد و یکپارچه‌سازی فاصله‌ها
 */
export function abbreviateAndCleanText(text: string | null | undefined): string {
  if (!text) return '';
  let str = String(text).trim();

  // اعمال اختصارات
  for (const [pattern, repl] of ABBREVIATIONS) {
    str = str.replace(pattern, repl);
  }

  // حذف کلمات زائد در سطح توکن
  const words = str
    .split(/\s+/)
    .map(w => w.trim())
    .filter(w => w.length > 0 && !STOP_WORDS.has(w));

  return words.join(' ').trim();
}

/**
 * کوتاه کردن متن بر اساس سقف کاراکتر با رعایت مرز کلمات (بدون نصفه کردن کلمات)
 */
export function truncateAtWordBoundary(text: string, maxLen: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  if (maxLen <= 0) return '';

  const words = trimmed.split(/\s+/).filter(Boolean);
  const resultWords: string[] = [];
  let currentLen = 0;

  for (const word of words) {
    const space = resultWords.length > 0 ? 1 : 0;
    if (currentLen + space + word.length <= maxLen) {
      resultWords.push(word);
      currentLen += space + word.length;
    } else {
      break;
    }
  }

  return resultWords.join(' ');
}

export interface BuildPaymentMemoOptions {
  projectName?: string | null;
  docDescription?: string | null;
  counterpartyName?: string | null;
  paymentDate?: string | null;
  maxLength?: number;
}

/**
 * ساخت خودکار شرح بابت انتقال بانکی (حداکثر ۳۰ کاراکتر)
 * اولویت: ۱) نام پروژه  ۲) شرح سند (در صورت لزوم خلاصه در مرز کلمه)  ۳) طرف‌حساب (در صورت داشتن فضا)  ۴) تاریخ پرداخت (در صورت داشتن فضا)
 */
export function buildPaymentMemo(options: BuildPaymentMemoOptions): string {
  const maxLen = typeof options.maxLength === 'number' && options.maxLength > 0 ? options.maxLength : 30;

  const cleanProject = abbreviateAndCleanText(options.projectName);
  const cleanDesc = abbreviateAndCleanText(options.docDescription);
  const cleanParty = abbreviateAndCleanText(options.counterpartyName);
  const cleanDate = formatPaymentDayMonth(options.paymentDate);

  // ۱. نام پروژه
  let projectPart = cleanProject;
  if (projectPart.length > maxLen) {
    projectPart = truncateAtWordBoundary(projectPart, maxLen);
  }

  // ۲. شرح سند (تخصیص بودجه باقی‌مانده)
  let descPart = '';
  const descBudget = maxLen - projectPart.length - (projectPart ? 1 : 0);
  if (cleanDesc && descBudget > 0) {
    if (cleanDesc.length <= descBudget) {
      descPart = cleanDesc;
    } else {
      descPart = truncateAtWordBoundary(cleanDesc, descBudget);
    }
  }

  // ترکیب پایه: پروژه + شرح
  let memo = [projectPart, descPart].filter(Boolean).join(' ').trim();

  // ۳. طرف‌حساب اگر جا شد
  const partyBudget = maxLen - memo.length - (memo ? 1 : 0);
  if (cleanParty && partyBudget > 0) {
    if (cleanParty.length <= partyBudget) {
      memo = memo ? `${memo} ${cleanParty}` : cleanParty;
    } else {
      const shortParty = truncateAtWordBoundary(cleanParty, partyBudget);
      if (shortParty.length > 0) {
        memo = memo ? `${memo} ${shortParty}` : shortParty;
      }
    }
  }

  // ۴. تاریخ پرداخت اگر جا شد
  const dateBudget = maxLen - memo.length - (memo ? 1 : 0);
  if (cleanDate && dateBudget >= cleanDate.length) {
    memo = memo ? `${memo} ${cleanDate}` : cleanDate;
  }

  // اطمینان نهایی از اینکه هرگز بیش از سقف نشود
  if (memo.length > maxLen) {
    memo = truncateAtWordBoundary(memo, maxLen);
  }

  return memo;
}

/**
 * نام فایل سند واریز از روی شرح بابت؛ پسوند فایل اصلی می‌ماند. نویسه‌های غیرمجاز نام فایل حذف می‌شوند و اگر
 * شرحی نماند همان نام اصلی برمی‌گردد. مثلاً «عنایت تقوی تن‌خواه ۲۶ آبان.pdf».
 */
export function fileNameFromMemo(memo: string | null | undefined, originalName: string): string {
  const base = String(memo ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '');
  if (!base) return originalName;
  const dot = originalName.lastIndexOf('.');
  const ext = dot > 0 ? originalName.slice(dot).toLowerCase() : '';
  return `${base}${ext}`;
}
