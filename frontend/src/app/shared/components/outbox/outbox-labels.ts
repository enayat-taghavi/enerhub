import { formatToStandardShamsi } from '../../../core/utils/date-utils';

/**
 * عنوان‌های انسانی کارهای صف و خطاها؛ مشترک بین نشان صف و صفحهٔ صندوق خروجی.
 * تابع‌ها خالص‌اند و appState (StateService.appState) اختیاری است.
 */
export interface HumanSyncSource {
  url?: string;
  method?: string;
  body?: any;
}

export interface HumanSyncDetails {
  title: string;
  subtitle: string;
  icon: string;
  badgeClass: string;
}

export function getTargetId(url?: string): string | null {
  if (!url) return null;
  const match = url.match(/\/(\d+)\/?(?:\?.*)?$/);
  return match ? match[1] : null;
}

export function resolveHumanSyncDetails(item: HumanSyncSource, appState?: any): { title: string; subtitle: string; icon: string; badgeClass: string } {
  const url = item.url || '';
  const method = item.method?.toUpperCase() || 'GET';
  const targetId = getTargetId(url);
  const body = item.body || {};

  // 1. حساب‌های کاربری (Users)
  if (url.includes('/users')) {
    let userName = '';
    let username = '';

    // ۱. جستجو در حافظه برنامه (StateService)
    const uFromState = appState?.users?.find((u: any) => String(u.id) === String(targetId));
    if (uFromState) {
      userName = (uFromState.first_name ? (uFromState.first_name + ' ' + (uFromState.last_name || '')).trim() : '') || uFromState.username;
      username = uFromState.username || '';
    }

    // ۲. اگر از طریق بدنه ارسال شده (POST / PATCH)
    if (!userName && (body.first_name || body.username)) {
      userName = (body.first_name ? (body.first_name + ' ' + (body.last_name || '')).trim() : '') || body.username;
      username = body.username || '';
    }

    const displayUser = userName ? `«${userName}»` : (targetId ? `کاربر شماره #${targetId}` : 'کاربر');
    const subInfo = username ? `نام کاربری: ${username}` : (targetId ? `شناسه سیستمی: #${targetId}` : '');

    if (method === 'DELETE') {
      return {
        title: `حذف حساب کاربر ${displayUser}`,
        subtitle: subInfo ? `${subInfo} • درخواست حذف دائمی از سیستم` : 'درخواست حذف دائمی حساب کاربری از سیستم',
        icon: '🗑️',
        badgeClass: 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
      };
    }
    if (method === 'POST') {
      return {
        title: `ایجاد کاربر جدید: ${displayUser}`,
        subtitle: subInfo || 'ثبت اطلاعات و دسترسی‌های کاربر جدید',
        icon: '👤',
        badgeClass: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
      };
    }
    return {
      title: `ویرایش مشخصات ${displayUser}`,
      subtitle: subInfo || 'بروزرسانی اطلاعات و دسترسی‌های کاربر',
      icon: '✏️',
      badgeClass: 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
    };
  }

  // 2. نقش‌های کاربری (Custom Roles)
  if (url.includes('/roles') || url.includes('/custom-roles')) {
    let roleTitle = body.name || body.title || '';
    if (!roleTitle) {
      const rFromState = appState?.roles?.find((r: any) => String(r.id) === String(targetId));
      if (rFromState) roleTitle = rFromState.title || rFromState.name;
    }
    const displayRole = roleTitle ? `«${roleTitle}»` : (targetId ? `نقش شماره #${targetId}` : 'نقش سازمانی');

    if (method === 'DELETE') {
      return {
        title: `حذف نقش کاربری ${displayRole}`,
        subtitle: 'درخواست حذف این نقش از لیست نقش‌های سیستم',
        icon: '🗑️',
        badgeClass: 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
      };
    }
    if (method === 'POST') {
      return {
        title: `تعریف نقش جدید: ${displayRole}`,
        subtitle: 'ایجاد نقش سازمانی و اعطای مجوزها',
        icon: '🛡️',
        badgeClass: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
      };
    }
    return {
      title: `ویرایش نقش کاربری ${displayRole}`,
      subtitle: 'تغییر مجوزها یا عنوان این نقش',
      icon: '✏️',
      badgeClass: 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
    };
  }

  // 3. دسترسی‌ها (Permissions)
  if (url.includes('/permissions')) {
    const permName = body.name || body.codename;
    if (method === 'DELETE') {
      return {
        title: 'حذف مجوز دسترسی',
        subtitle: permName ? `کد دسترسی: ${permName}` : 'حذف دسترسی از سیستم',
        icon: '🗑️',
        badgeClass: 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
      };
    }
    return {
      title: `مدیریت مجوزها ${permName ? ': ' + permName : ''}`,
      subtitle: 'بروزرسانی جدول دسترسی‌های سامانه',
      icon: '🔑',
      badgeClass: 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
    };
  }

  // 4. کارکرد روزانه پرسنل (Attendance)
  if (url.includes('/attendance')) {
    const person = body.personnel_name || body.personnel || '';
    const date = body.date || body.work_date || '';
    const statusFa = body.status === 'PRESENT' ? 'حاضر' : (body.status === 'ABSENT' ? 'غایب' : (body.status === 'LEAVE' ? 'مرخصی' : (body.status || '')));
    const hours = body.hours || body.effective_hours ? `${body.hours || body.effective_hours} ساعت` : '';
    const displayPerson = person ? `«${person}»` : 'پرسنل';

    if (method === 'DELETE') {
      return {
        title: `حذف کارکرد ${displayPerson}`,
        subtitle: date ? `مربوط به تاریخ ${date}` : 'لغو ثبت کارکرد روزانه',
        icon: '🗑️',
        badgeClass: 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
      };
    }
    return {
      title: `ثبت کارکرد ${displayPerson}${statusFa ? ' (' + statusFa + ')' : ''}`,
      subtitle: `${date ? 'تاریخ: ' + date : ''}${hours ? ' • کارکرد: ' + hours : ''}` || 'ثبت حضور و غیاب پرسنل',
      icon: '⏱️',
      badgeClass: 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
    };
  }

  // 5. تردد ناوگان (Fleet Trips)
  if (url.includes('/trips')) {
    const plate = body.plate_number || body.vehicle_name || '';
    const driver = body.driver_name || '';
    const displayVehicle = plate ? `خودرو «${plate}»` : 'ناوگان حمل و نقل';

    if (method === 'DELETE') {
      return {
        title: `حذف تردد ${displayVehicle}`,
        subtitle: driver ? `راننده: ${driver}` : 'لغو تردد ثبت‌شده',
        icon: '🗑️',
        badgeClass: 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
      };
    }
    return {
      title: `ثبت تردد ${displayVehicle}`,
      subtitle: driver ? `راننده: ${driver}` : 'ثبت تردد خودرو',
      icon: '🚛',
      badgeClass: 'bg-sky-100 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300'
    };
  }

  // 6. انبارگردانی و شمارش (Inventory Counts)
  if (url.includes('/count-tasks') || url.includes('/count')) {
    const tag = body.tag_number || body.tag || '';
    const qty = body.count_quantity ?? body.counted_quantity;
    const itemName = body.item_name || body.name || '';
    const displayItem = itemName ? `«${itemName}»` : (tag ? `تگ شمارش #${tag}` : 'کالای انبار');

    if (method === 'DELETE') {
      return {
        title: `حذف شمارش ${displayItem}`,
        subtitle: 'لغو رکورد شمارش فیزیکی',
        icon: '🗑️',
        badgeClass: 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
      };
    }
    return {
      title: `شمارش انبار: ${displayItem}`,
      subtitle: `${qty !== undefined ? 'تعداد: ' + qty + ' عدد' : ''}${tag ? ' • تگ: ' + tag : ''}` || 'ثبت شمارش فیزیکی کالا در انبارگردانی',
      icon: '📦',
      badgeClass: 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
    };
  }

  // 7. پرونده پرسنلی (Personnel Profiles)
  if (url.includes('/personnel') || url.includes('/profiles')) {
    const name = body.full_name || (body.first_name ? (body.first_name + ' ' + (body.last_name || '')).trim() : '');
    const code = body.personnel_code || '';
    const displayName = name ? `«${name}»` : (targetId ? `پرسنل شماره #${targetId}` : 'پرونده پرسنلی');

    if (method === 'DELETE') {
      return {
        title: `حذف پرونده ${displayName}`,
        subtitle: code ? `کد پرسنلی: ${code}` : 'حذف اطلاعات پرسنل از سیستم',
        icon: '🗑️',
        badgeClass: 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
      };
    }
    return {
      title: `ویرایش پرونده ${displayName}`,
      subtitle: code ? `کد پرسنلی: ${code}` : 'بروزرسانی مشخصات پرسنلی و احکام شغلی',
      icon: '👤',
      badgeClass: 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
    };
  }

  // 8. اقلام انبار (Items)
  if (url.includes('/items')) {
    const name = body.name || body.description || '';
    const code = body.code || body.sku || '';
    const displayItem = name ? `«${name}»` : (code ? `کد کالا ${code}` : (targetId ? `کالا #${targetId}` : 'کالای انبار'));

    if (method === 'DELETE') {
      return {
        title: `حذف کالای ${displayItem}`,
        subtitle: code ? `کد کالا: ${code}` : 'حذف قلم کالا از فهرست انبار',
        icon: '🗑️',
        badgeClass: 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
      };
    }
    return {
      title: `ویرایش کالای ${displayItem}`,
      subtitle: code ? `کد کالا: ${code}` : 'بروزرسانی مشخصات کالا در سیستم',
      icon: '📦',
      badgeClass: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
    };
  }

  // سایر موارد عمومی
  return {
    title: method === 'DELETE' ? `درخواست حذف رکورد #${targetId || ''}` : (method === 'POST' ? 'ثبت اطلاعات جدید در سیستم' : 'ویرایش اطلاعات در سیستم'),
    subtitle: 'تغییر ذخیره‌شده روی دستگاه، در انتظار همگام‌سازی با سرور',
    icon: '📝',
    badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
  };
}

/** عنوان نمایشی یک ردیف صندوق خروجی: labelFa، وگرنه عنوان انسانی از روی نشانی و بدنه */
export function outboxRowTitle(item: HumanSyncSource & { labelFa?: string }, appState?: any): string {
  return item.labelFa || resolveHumanSyncDetails(item, appState).title;
}

/** تاریخ و ساعت شمسی ردیف */
export function formatOutboxTime(ts?: number): string {
  if (!ts) return '';
  return formatToStandardShamsi(new Date(ts), true);
}
