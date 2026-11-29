import { ModuleRegistryService, getModuleRegistry } from './module-registry.service';

/** رنگ‌های نشان وضعیت (همان رنگ‌های app-status-badge) */
export type StatusColor =
  | 'slate' | 'green' | 'emerald' | 'teal' | 'cyan' | 'sky' | 'blue'
  | 'indigo' | 'purple' | 'amber' | 'orange' | 'rose';

/** تعریف یک وضعیت: برچسب کوتاه، رنگ و در صورت نیاز متن کامل برای title */
export interface StatusDef {
  label: string;
  color: StatusColor;
  /** متن کامل (title/راهنما)؛ برچسب همیشه کوتاه است */
  title?: string;
}

/** یک دامنهٔ وضعیت: کلید وضعیت ← تعریف */
export type StatusSet = Record<string, StatusDef>;

/**
 * مشارکت ماژول در extension `statusSets`: نام دامنه ← وضعیت‌ها.
 * نام دامنه سراسری است؛ هر ماژول نام‌های خودش را با پیشوند روشن می‌گذارد (مثل `invoice`، `wh_record`).
 */
export type StatusSetsExtension = Record<string, StatusSet>;

/** تعریف وضعیت از ماژول‌های نصب‌شده؛ نبود دامنه یا وضعیت ⇒ null */
export function statusDef(
  domain: string | null | undefined,
  status: string | null | undefined,
  registry: ModuleRegistryService = getModuleRegistry()
): StatusDef | null {
  if (!domain || !status) return null;
  for (const { extension } of registry.getExtensions('statusSets')) {
    const def = extension[domain]?.[status];
    if (def) return def;
  }
  return null;
}

/** برچسب کوتاه وضعیت؛ وضعیت ناشناخته ⇒ fallback یا خود کلید یا «—» */
export function statusLabel(
  domain: string | null | undefined,
  status: string | null | undefined,
  fallback?: string | null,
  registry: ModuleRegistryService = getModuleRegistry()
): string {
  return statusDef(domain, status, registry)?.label || fallback || status || '—';
}

/** متن کامل وضعیت برای title؛ بدون title همان برچسب */
export function statusTitle(
  domain: string | null | undefined,
  status: string | null | undefined,
  fallback?: string | null,
  registry: ModuleRegistryService = getModuleRegistry()
): string {
  const def = statusDef(domain, status, registry);
  return def?.title || def?.label || fallback || status || '—';
}

/** کلاس‌های رنگ هر StatusColor برای نشان و برای عنصرهای دیگر صفحه (کارت، ردیف) */
export const STATUS_COLOR_CLASSES: Record<StatusColor, { badge: string; dot: string; soft: string }> = {
  slate:   { badge: 'bg-slate-500/10 text-slate-600',     dot: 'bg-slate-400',   soft: 'bg-slate-50 text-slate-700 border-slate-200' },
  green:   { badge: 'bg-green-500/10 text-green-700',     dot: 'bg-green-500',   soft: 'bg-green-50 text-green-700 border-green-200' },
  emerald: { badge: 'bg-emerald-500/10 text-emerald-700', dot: 'bg-emerald-500', soft: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  teal:    { badge: 'bg-teal-500/10 text-teal-700',       dot: 'bg-teal-500',    soft: 'bg-teal-50 text-teal-700 border-teal-200' },
  cyan:    { badge: 'bg-cyan-500/10 text-cyan-700',       dot: 'bg-cyan-500',    soft: 'bg-cyan-50 text-cyan-700 border-cyan-200' },
  sky:     { badge: 'bg-sky-500/10 text-sky-700',         dot: 'bg-sky-500',     soft: 'bg-sky-50 text-sky-700 border-sky-200' },
  blue:    { badge: 'bg-blue-500/10 text-blue-700',       dot: 'bg-blue-500',    soft: 'bg-blue-50 text-blue-700 border-blue-200' },
  indigo:  { badge: 'bg-indigo-500/10 text-indigo-700',   dot: 'bg-indigo-500',  soft: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  purple:  { badge: 'bg-purple-500/10 text-purple-700',   dot: 'bg-purple-500',  soft: 'bg-purple-50 text-purple-700 border-purple-200' },
  amber:   { badge: 'bg-amber-500/10 text-amber-800',     dot: 'bg-amber-500',   soft: 'bg-amber-50 text-amber-800 border-amber-200' },
  orange:  { badge: 'bg-orange-500/10 text-orange-800',   dot: 'bg-orange-500',  soft: 'bg-orange-50 text-orange-800 border-orange-200' },
  rose:    { badge: 'bg-rose-500/10 text-rose-700',       dot: 'bg-rose-500',    soft: 'bg-rose-50 text-rose-700 border-rose-200' },
};

/**
 * توابع کمکی یک ماژول روی دامنه‌های خودش (بدون رجیستری)؛ هر ماژول یک بار می‌سازد:
 *   const h = createStatusHelpers(MY_STATUS_SETS);
 * وضعیت ناشناخته ⇒ fallback یا خود کلید یا «نامشخص».
 */
export function createStatusHelpers<S extends StatusSetsExtension>(sets: S) {
  const find = (domain: keyof S, status?: string | null): StatusDef | undefined =>
    status ? (sets[domain] as StatusSet | undefined)?.[status] : undefined;
  return {
    /** برچسب کوتاه */
    label: (domain: keyof S, status?: string | null, fallback?: string | null): string =>
      find(domain, status)?.label || fallback || status || 'نامشخص',
    /** متن کامل (title)؛ بدون title همان برچسب */
    title: (domain: keyof S, status?: string | null, fallback?: string | null): string => {
      const d = find(domain, status);
      return d?.title || d?.label || fallback || status || 'نامشخص';
    },
    /** کلاس «نرم» برای عنصرهایی که نشان نیستند */
    softClass: (domain: keyof S, status?: string | null): string =>
      STATUS_COLOR_CLASSES[find(domain, status)?.color || 'slate'].soft,
  };
}

/** کلاس «نرم» (زمینهٔ کم‌رنگ + متن + حاشیه) وضعیت برای عنصرهایی که نشان نیستند */
export function statusSoftClass(
  domain: string | null | undefined,
  status: string | null | undefined,
  registry: ModuleRegistryService = getModuleRegistry()
): string {
  const color = statusDef(domain, status, registry)?.color || 'slate';
  return STATUS_COLOR_CLASSES[color].soft;
}
