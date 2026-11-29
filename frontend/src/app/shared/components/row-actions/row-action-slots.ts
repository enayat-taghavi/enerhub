/**
 * چیدمان دکمه‌های هر ردیف جدول (کاربر، ۲۳ نوامبر ۲۰۲۶): همیشه حداکثر ۴ دکمه در ۴ جای ثابت، و پنجمی «...»
 * فقط وقتی بیش از ۴ کار هست. جای ثابت هر نوع کار باعث می‌شود دکمه‌های ردیف‌ها زیر هم بیفتند.
 *
 * ستون‌ها (در راست‌به‌چپ از راست، کنار داده‌ها):
 *   ۱ «کار اصلی» مرحله: تایید، ارسال، ثبت، پرداخت (فایل بانک)…
 *   ۲ «کار دوم»: برگشت، ویرایش، رد… یا کار اصلی دوم
 *   ۳ «خروجی»: در کامپیوتر چاپ، در موبایل همرسانی
 *   ۴ «دیدن»: سابقه و گردش کار، دیدن پیوست
 *   ۵ «...»: بقیه، به ترتیب اهمیت؛ حذف همیشه آخر
 * اگر ردیفی برای ستونی کاری ندارد، جای خالی با پرکاربردترین کار باقی‌مانده پر می‌شود تا «...» فقط برای بیش از ۴ کار بیاید.
 */

export type RowActionDevice = 'desktop' | 'mobile';

export const ROW_ACTION_VISIBLE = 4;
export const ROW_ACTION_MORE_COLUMN = 5;

type Category = 'do' | 'fix' | 'out' | 'see' | 'other' | 'del';

const CATEGORY: Record<string, Category> = {
  approve: 'do', confirm: 'do', send: 'do', create: 'do', save: 'do', sync: 'do',
  return: 'fix', edit: 'fix', reject: 'fix', attach: 'fix', upload: 'fix', copy: 'fix',
  lock: 'fix', unlock: 'fix', restore: 'fix', terminate: 'fix', settings: 'fix',
  print: 'out', share: 'out', download: 'out', 'export-excel': 'out',
  history: 'see', view: 'see', expand: 'see', collapse: 'see',
  delete: 'del',
};

/** ترتیب اهمیت درون هر دسته (عدد کمتر = مهم‌تر) */
const RANK: Record<string, number> = {
  approve: 10, confirm: 11, send: 12, create: 13, save: 14, sync: 15,
  return: 20, edit: 21, reject: 22, attach: 23, upload: 24, copy: 25,
  lock: 26, unlock: 26, restore: 27, settings: 28, terminate: 29,
  history: 40, view: 41, expand: 42, collapse: 42,
  delete: 90,
};

/** خروجی‌ها به دستگاه بسته‌اند: پشت کامپیوتر چاپ می‌گیرند، با گوشی همرسانی می‌کنند */
const OUT_RANK: Record<RowActionDevice, Record<string, number>> = {
  desktop: { print: 30, download: 31, 'export-excel': 32, share: 33 },
  mobile: { share: 30, print: 31, download: 32, 'export-excel': 33 },
};

const OTHER_RANK = 50;

export interface RowActionPlacement {
  /** ستون ۱ تا ۴؛ null یعنی داخل «...» */
  column: number | null;
  /** ترتیب داخل «...» (فقط برای column=null) */
  menuOrder: number;
}

function categoryOf(action: string | null): Category {
  return (action && CATEGORY[action]) || 'other';
}

function rankOf(action: string | null, device: RowActionDevice): number {
  if (!action) return OTHER_RANK;
  return OUT_RANK[device][action] ?? RANK[action] ?? OTHER_RANK;
}

/**
 * جای هر دکمه را از روی کلید کارش (`appAction`) و دستگاه حساب می‌کند. تابع خالص است: جدول و منوی «...»
 * که دو نمونهٔ یک قالب‌اند با یک ورودی یک نتیجه می‌گیرند.
 */
export function placeRowActions(actions: ReadonlyArray<string | null>, device: RowActionDevice): RowActionPlacement[] {
  const items = actions.map((action, index) => ({
    index,
    category: categoryOf(action),
    rank: rankOf(action, device),
  }));
  const byRank = [...items].sort((a, b) => a.rank - b.rank || a.index - b.index);
  const column = new Array<number | null>(items.length).fill(null);
  const taken = new Set<number>();

  const take = (col: number, pick: (it: (typeof items)[number]) => boolean): void => {
    if (taken.has(col)) return;
    const it = byRank.find(x => column[x.index] === null && pick(x));
    if (!it) return;
    column[it.index] = col;
    taken.add(col);
  };

  take(1, it => it.category === 'do');
  take(2, it => it.category === 'do' || it.category === 'fix');
  take(3, it => it.category === 'out');
  take(4, it => it.category === 'see');
  // جای خالی با پرکاربردترین کار باقی‌مانده؛ حذف آخر از همه و ترجیحاً در ستون «کار دوم»، نه زیر چاپ و سابقهٔ
  // ردیف‌های دیگر (کلیک اشتباه)
  for (let col = 1; col <= ROW_ACTION_VISIBLE; col++) take(col, it => it.category !== 'del');
  for (const col of [2, 1, 3, 4]) take(col, () => true);

  let menuOrder = 0;
  const menu = new Map<number, number>();
  for (const it of byRank) {
    if (column[it.index] === null) menu.set(it.index, menuOrder++);
  }
  return items.map(it => ({ column: column[it.index], menuOrder: menu.get(it.index) ?? 0 }));
}
