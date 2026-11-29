/**
 * حافظهٔ فیلتر، مرتب‌سازی و جستجوی هر جدول در همین زبانهٔ مرورگر (sessionStorage).
 * کلید = storageKey جدول + نشانی صفحه؛ پس فیلتر یک رکورد روی رکورد دیگر نمی‌نشیند.
 * با خروج از حساب پاک می‌شود (clearAllTableViewStates).
 */
export interface TableViewSort {
  key: string | null;
  direction: 'asc' | 'desc';
}

export interface TableViewState {
  filters?: Record<string, string>;
  sort?: TableViewSort;
  search?: string;
}

const PREFIX = 'dt-state:';
const liveCounts = new Map<string, number>();

function storage(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function tableViewStateKey(storageKey: string, path: string): string {
  return `${PREFIX}${storageKey}|${path}`;
}

export function readTableViewState(key: string): TableViewState | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as TableViewState) : null;
  } catch {
    return null;
  }
}

/** فقط مقدارهای پر نگه داشته می‌شوند؛ وضعیت خالی = حذف کلید */
export function writeTableViewState(key: string, patch: TableViewState): void {
  const s = storage();
  if (!s) return;
  const next: TableViewState = { ...(readTableViewState(key) ?? {}), ...patch };
  const filters: Record<string, string> = {};
  for (const [k, v] of Object.entries(next.filters ?? {})) {
    if (v !== null && v !== undefined && String(v).trim() !== '') filters[k] = String(v);
  }
  const clean: TableViewState = {};
  if (Object.keys(filters).length) clean.filters = filters;
  if (next.sort?.key) clean.sort = { key: next.sort.key, direction: next.sort.direction === 'desc' ? 'desc' : 'asc' };
  if (next.search && next.search.trim() !== '') clean.search = next.search;
  try {
    if (Object.keys(clean).length) s.setItem(key, JSON.stringify(clean));
    else s.removeItem(key);
  } catch {}
}

export function removeTableViewState(key: string): void {
  try {
    storage()?.removeItem(key);
  } catch {}
}

export function clearAllTableViewStates(): void {
  const s = storage();
  if (!s) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && k.startsWith(PREFIX)) keys.push(k);
    }
    keys.forEach(k => s.removeItem(k));
  } catch {}
}

/** شمار نمونه‌های زندهٔ یک کلید؛ جدولی که چند بار روی یک صفحه آمده چیزی برنمی‌گرداند */
export function registerLiveTableView(key: string): () => void {
  liveCounts.set(key, (liveCounts.get(key) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (liveCounts.get(key) ?? 1) - 1;
    if (n <= 0) liveCounts.delete(key);
    else liveCounts.set(key, n);
  };
}

export function liveTableViewCount(key: string): number {
  return liveCounts.get(key) ?? 0;
}
