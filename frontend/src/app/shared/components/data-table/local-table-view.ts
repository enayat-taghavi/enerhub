import { Directive, Input } from '@angular/core';
import type { SortState } from './data-table.component';

/**
 * مرتب‌سازی و فیلتر سمت کاربر برای جدول مشترک (`app-data-table`) — برای فهرست‌هایی که
 * همهٔ ردیف‌هایشان در صفحه است (مثل جدول‌های تنخواه). جدول مشترک خودش ردیف‌ها را
 * نمی‌چیند و فیلتر نمی‌کند؛ این ابزار همان کار را با همان کلیدهای فیلتر جدول انجام می‌دهد
 * تا صفحه‌ها مثل جدول دستور پرداخت شوند (فیلتر سرستون + کلیک روی خانه برای فیلتر).
 *
 * نوع فیلتر هر ستون باید با `filterType` همان ستون در قالب هم‌خوان باشد:
 * - `text`  ← `filterType="text"` (کلید: نام ستون)
 * - `list`  ← `checkbox` / `checkbox_text` (کلید: نام ستون، جستجو: `<ستون>_search`)
 * - `range` ← `range` (کلیدها: `<ستون>_min` / `<ستون>_max` یا `minKey`/`maxKey`)
 * - `date`  ← `date_range` با `dateRangeValue="shamsi"` (کلیدها: `<ستون>_after` / `<ستون>_before`)
 */
export type LocalFilterKind = 'text' | 'list' | 'range' | 'date';

export interface LocalColumnSpec<T> {
  /** مقدار ستون برای مرتب‌سازی و فیلتر (برای تاریخ: رشتهٔ شمسی مثل 1405/08/20) */
  value: (row: T) => string | number | null | undefined;
  /** نوع فیلتر؛ بی آن ستون فقط مرتب می‌شود */
  filter?: LocalFilterKind;
  minKey?: string;
  maxKey?: string;
}

export type LocalColumnSpecs<T> = Record<string, LocalColumnSpec<T>>;

export interface LocalFilterOption {
  label: string;
  value: string;
}

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/** رقم‌های فارسی و عربی را لاتین می‌کند */
export function latinDigits(s: string): string {
  return s.replace(/[۰-۹٠-٩]/g, ch => {
    const fa = FA_DIGITS.indexOf(ch);
    return String(fa >= 0 ? fa : AR_DIGITS.indexOf(ch));
  });
}

/** تاریخ شمسی را به شکل قابل مقایسهٔ YYYY/MM/DD درمی‌آورد؛ نامعتبر = '' */
export function normalizeShamsi(v: unknown): string {
  const s = latinDigits(String(v ?? '')).trim();
  const m = s.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})/);
  return m ? `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}` : '';
}

function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = Number(latinDigits(String(v)).replace(/[,٬،\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function text(v: unknown): string {
  return v === null || v === undefined ? '' : String(v).trim();
}

function includesText(hay: unknown, needle: string): boolean {
  return latinDigits(text(hay)).toLowerCase().includes(latinDigits(needle).toLowerCase());
}

function listOf(raw: string | undefined): string[] {
  return (raw || '').split(',').map(s => s.trim()).filter(Boolean);
}

function bounds<T>(key: string, spec: LocalColumnSpec<T>): { minKey: string; maxKey: string } {
  const date = spec.filter === 'date';
  return {
    minKey: spec.minKey || `${key}${date ? '_after' : '_min'}`,
    maxKey: spec.maxKey || `${key}${date ? '_before' : '_max'}`,
  };
}

function rowMatches<T>(row: T, specs: LocalColumnSpecs<T>, filters: Record<string, string>): boolean {
  for (const [key, spec] of Object.entries(specs)) {
    if (!spec.filter) continue;
    const v = spec.value(row);
    if (spec.filter === 'text') {
      const q = text(filters[key]);
      if (q && !includesText(v, q)) return false;
    } else if (spec.filter === 'list') {
      const picked = listOf(filters[key]);
      if (picked.length && !picked.includes(text(v))) return false;
      const q = text(filters[`${key}_search`]);
      if (q && !includesText(v, q)) return false;
    } else {
      const { minKey, maxKey } = bounds(key, spec);
      const lo = text(filters[minKey]);
      const hi = text(filters[maxKey]);
      if (!lo && !hi) continue;
      if (spec.filter === 'range') {
        const n = toNumber(v);
        const min = toNumber(lo);
        const max = toNumber(hi);
        if (n === null) return false;
        if (min !== null && n < min) return false;
        if (max !== null && n > max) return false;
      } else {
        const d = normalizeShamsi(v);
        const from = normalizeShamsi(lo);
        const to = normalizeShamsi(hi);
        if (!d) return false;
        if (from && d < from) return false;
        if (to && d > to) return false;
      }
    }
  }
  return true;
}

function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || text(v) === '';
}

/** مقایسهٔ دو مقدار غیرتهی */
function compareValues<T>(va: unknown, vb: unknown, spec: LocalColumnSpec<T>): number {
  if (spec.filter === 'date') return normalizeShamsi(va).localeCompare(normalizeShamsi(vb));
  const na = toNumber(va);
  const nb = toNumber(vb);
  if ((spec.filter === 'range' || (typeof va === 'number' && typeof vb === 'number')) && na !== null && nb !== null) {
    return na - nb;
  }
  return text(va).localeCompare(text(vb), 'fa', { numeric: true });
}

/** ردیف‌های فیلترشده و مرتب‌شده (پایدار؛ ردیف‌های بی‌مقدار همیشه آخر) */
export function applyLocalTableView<T>(
  rows: readonly T[],
  specs: LocalColumnSpecs<T>,
  sort: SortState,
  filters: Record<string, string>,
): T[] {
  const out = rows.filter(r => rowMatches(r, specs, filters));
  const spec = sort.key ? specs[sort.key] : undefined;
  if (!spec) return out;
  const dir = sort.direction === 'desc' ? -1 : 1;
  return out
    .map((row, i) => ({ row, i, v: spec.value(row) }))
    .sort((x, y) => {
      const ex = isEmpty(x.v);
      const ey = isEmpty(y.v);
      if (ex || ey) return ex === ey ? x.i - y.i : ex ? 1 : -1;
      return compareValues(x.v, y.v, spec) * dir || x.i - y.i;
    })
    .map(x => x.row);
}

/**
 * همان ردیف‌ها به همان ترتیب؟ منبع‌هایی که getter هستند هر بار آرایهٔ تازه می‌دهند؛
 * مقایسهٔ عضوبه‌عضو نتیجه را پایدار نگه می‌دارد. `prev` کپی است تا تغییر درجای منبع هم دیده شود.
 */
function sameRows<T>(prev: readonly T[], next: readonly T[], len: number): boolean {
  if (len !== next.length || prev.length !== next.length) return false;
  for (let i = 0; i < next.length; i++) if (prev[i] !== next[i]) return false;
  return true;
}

/**
 * وضعیت نمای محلی یک جدول: مرتب‌سازی، فیلترها، گزینه‌های فیلتر و کلیک روی خانه.
 * با فیلد ساده و سیگنال هر دو کار می‌کند؛ نتیجه تا تغییر منبع/مرتب‌سازی/فیلتر نگه داشته می‌شود
 * و وقتی هیچ مرتب‌سازی و فیلتری فعال نیست همان آرایهٔ منبع برمی‌گردد.
 */
export class LocalTableView<T> {
  sort: SortState = { key: null, direction: 'asc' };
  filters: Record<string, string> = {};

  private cache: { src: readonly T[]; len: number; sort: SortState; filters: Record<string, string>; rows: readonly T[] } | null = null;
  private optionCache = new Map<string, { src: readonly T[]; len: number; options: LocalFilterOption[] }>();

  constructor(
    private readonly source: () => readonly T[] | null | undefined,
    private readonly specs: LocalColumnSpecs<T>,
  ) {}

  /** ردیف‌های نمایش (ورودی `[data]` جدول) */
  get rows(): T[] {
    const src = this.source() ?? [];
    const c = this.cache;
    if (c && sameRows(c.src, src, c.len) && c.sort === this.sort && c.filters === this.filters) {
      return c.rows as T[];
    }
    const active = !!this.sort.key || Object.values(this.filters).some(v => text(v) !== '');
    const rows = active ? applyLocalTableView(src, this.specs, this.sort, this.filters) : src;
    this.cache = { src: [...src], len: src.length, sort: this.sort, filters: this.filters, rows };
    return rows as T[];
  }

  get count(): number {
    return this.rows.length;
  }

  onSort(state: SortState): void {
    this.sort = { ...state };
  }

  onFilter(filters: Record<string, string>): void {
    this.filters = { ...filters };
  }

  /** گزینه‌های فیلتر تیک‌دار یک ستون از مقدارهای ردیف‌های منبع (`[filterOptions]`) */
  options(key: string): LocalFilterOption[] {
    const src = this.source() ?? [];
    const hit = this.optionCache.get(key);
    if (hit && sameRows(hit.src, src, hit.len)) return hit.options;
    const spec = this.specs[key];
    const values = spec ? Array.from(new Set(src.map(r => text(spec.value(r))).filter(Boolean))) : [];
    values.sort((a, b) => a.localeCompare(b, 'fa', { numeric: true }));
    const options = values.map(v => ({ label: v, value: v }));
    this.optionCache.set(key, { src: [...src], len: src.length, options });
    return options;
  }

  /** مقدار این ردیف در فیلتر فعال ستون هست (برای پررنگ کردن خانه) */
  isActive(key: string, row: T): boolean {
    const spec = this.specs[key];
    if (!spec?.filter) return false;
    const v = text(spec.value(row));
    if (!v) return false;
    if (spec.filter === 'text') return text(this.filters[key]) === v;
    if (spec.filter === 'list') return listOf(this.filters[key]).includes(v);
    const { minKey, maxKey } = bounds(key, spec);
    const norm = spec.filter === 'date' ? normalizeShamsi : (x: unknown) => String(toNumber(x) ?? '');
    const nv = norm(v);
    return !!nv && norm(this.filters[minKey]) === nv && norm(this.filters[maxKey]) === nv;
  }

  /** کلیک روی خانه: فیلتر همین مقدار روشن یا خاموش می‌شود */
  toggle(key: string, row: T): void {
    const spec = this.specs[key];
    if (!spec?.filter) return;
    const v = text(spec.value(row));
    if (!v) return;
    const next = { ...this.filters };
    const on = this.isActive(key, row);
    if (spec.filter === 'text') {
      if (on) delete next[key]; else next[key] = v;
    } else if (spec.filter === 'list') {
      const picked = listOf(next[key]).filter(x => x !== v);
      if (!on) picked.push(v);
      if (picked.length) next[key] = picked.join(','); else delete next[key];
    } else {
      const { minKey, maxKey } = bounds(key, spec);
      if (on) {
        delete next[minKey];
        delete next[maxKey];
      } else {
        const bound = spec.filter === 'date' ? normalizeShamsi(v) : String(toNumber(v) ?? '');
        if (!bound) return;
        next[minKey] = bound;
        next[maxKey] = bound;
      }
    }
    this.filters = next;
  }
}

/**
 * خانهٔ قابل کلیک برای فیلتر، مثل جدول دستور پرداخت:
 * `<span [appFilterCell]="view" filterKey="custodian" [filterRow]="row">…</span>`
 */
@Directive({
  selector: '[appFilterCell]',
  standalone: true,
  host: {
    class: 'cursor-pointer transition-colors hover:text-indigo-600 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500',
    role: 'button',
    tabindex: '0',
    '[class.text-indigo-700]': 'active',
    '[class.font-bold]': 'active',
    '[attr.title]': 'hint',
    '[attr.aria-pressed]': 'active',
    '(click)': 'onClick($event)',
    '(keydown.enter)': 'onKey($event)',
    '(keydown.space)': 'onKey($event)',
  },
})
export class FilterCellDirective<T> {
  @Input({ required: true, alias: 'appFilterCell' }) view!: LocalTableView<T>;
  @Input({ required: true }) filterKey!: string;
  @Input({ required: true }) filterRow!: T;
  /** راهنمای خانه؛ «(کلیک برای فیلتر)» به آن افزوده می‌شود */
  @Input() filterHint = '';

  get active(): boolean {
    return this.view.isActive(this.filterKey, this.filterRow);
  }

  get hint(): string {
    return (this.filterHint ? this.filterHint + ' ' : '') + '(کلیک برای فیلتر)';
  }

  onClick(ev: MouseEvent): void {
    ev.stopPropagation();
    this.view.toggle(this.filterKey, this.filterRow);
  }

  /** keyboard: Enter and Space act like the click (no page scroll, never reaching the row's own click) */
  onKey(ev: Event): void {
    ev.preventDefault();
    ev.stopPropagation();
    this.view.toggle(this.filterKey, this.filterRow);
  }
}
