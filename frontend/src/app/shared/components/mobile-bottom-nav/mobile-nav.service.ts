import { Injectable, inject, signal } from '@angular/core';
import { AuthService } from '../../../core/auth/auth.service';
import type { MobileBottomNavItem } from './mobile-bottom-nav.component';

/** فقط استفادهٔ این چند روز اخیر شمرده می‌شود */
export const MOBILE_NAV_USAGE_WINDOW_DAYS = 28;
/** دکمهٔ پویا زودتر از این عوض نمی‌شود، مگر گزینه‌ای به‌وضوح جلو بزند */
export const MOBILE_NAV_KEEP_DAYS = 7;
/** «به‌وضوح جلو زدن»: دست‌کم این ضریب و این تعداد بیشتر */
export const MOBILE_NAV_LEAD_RATIO = 1.5;
export const MOBILE_NAV_LEAD_MIN = 10;

const DAY_MS = 86_400_000;
const USAGE_KEY = 'mobile-nav-usage:';
const RANKING_KEY = 'mobile-nav-ranking:';
const PINS_KEY = 'mobile-nav-pins:';
/** سقف سنجاق‌ها؛ نوار با چت دو و بدون چت سه جای پویا دارد */
export const MOBILE_NAV_MAX_PINS = 2;

/** شمارش روزانهٔ هر گزینه: شناسهٔ گزینه → شمارهٔ روز → تعداد */
type UsageStore = Record<string, Record<string, number>>;
interface RankingStore { ids: string[]; at: number }

interface Session {
  userId: number;
  /** شمارش ۲۸ روز اخیر در لحظهٔ باز شدن برنامه؛ تا پایان نشست ثابت می‌ماند */
  counts: Record<string, number>;
  /** ترتیب پایدار (حداکثر هفته‌ای یک بار تازه می‌شود) */
  ranking: string[];
}

/**
 * وضعیت مشترک نوار پایین موبایل:
 * - آخرین گزینه‌های پوستهٔ فعال (برای ثبت استفاده).
 * - شمارش استفاده و سنجاق، فقط روی همین دستگاه (localStorage، جدا برای هر کاربر). این فقط ترجیح نمایش است و دادهٔ
 *   کاری نیست؛ اگر خراب یا پاک شود، نوار به ترتیب پیش‌فرض منو برمی‌گردد.
 * - انتخاب پایدار دکمه‌های پویا: فقط یک بار در هر نشست سنجیده می‌شود و وسط کار عوض نمی‌شود.
 */
@Injectable({ providedIn: 'root' })
export class MobileNavService {
  private readonly auth = inject(AuthService);

  private readonly _items = signal<MobileBottomNavItem[]>([]);
  /** آخرین گزینه‌های پوستهٔ فعال */
  readonly items = this._items.asReadonly();

  /** با هر سنجاق یا برداشتن یکی زیاد می‌شود تا نوار و پنل دوباره ساخته شوند */
  private readonly pinsVersion = signal(0);

  private session: Session | null = null;
  /** سنجاق‌های کاربر فعلی (قدیمی‌ترین اول)؛ حافظهٔ ساده، نه سیگنال، تا خواندنش درون computed چیزی ننویسد */
  private pinsCache: { userId: number; ids: string[] } | null = null;
  private lastActiveId: string | null = null;

  /** پوسته گزینه‌هایش را می‌گذارد؛ عوض شدن گزینهٔ فعال یک بار استفاده ثبت می‌کند */
  publish(items: MobileBottomNavItem[]): void {
    this._items.set(items);
    const active = items.find(i => i.active)?.id ?? null;
    if (active && active !== this.lastActiveId) this.recordUse(active);
    this.lastActiveId = active;
  }

  /**
   * گزینه‌های دکمه‌های پویا از میان `items`: اول سنجاق‌ها، بعد ترتیب پایدار استفاده، بعد ترتیب منو (پیش‌فرض نقش).
   * گزینه‌ای که در `items` نیست (دسترسی رفته) هرگز برگردانده نمی‌شود.
   */
  pick(items: MobileBottomNavItem[], count: number): MobileBottomNavItem[] {
    if (count <= 0 || !items.length) return [];
    const byId = new Map(items.map(i => [i.id, i]));
    const result: MobileBottomNavItem[] = [];
    const taken = new Set<string>();
    const take = (id: string) => {
      const it = byId.get(id);
      if (it && !taken.has(id) && result.length < count) { result.push(it); taken.add(id); }
    };

    for (const id of [...this.readPins()].reverse()) take(id); // سنجاق تازه‌تر جلوتر
    const s = this.ensureSession();
    const free = count - result.length;
    if (free > 0) {
      const rest = items.filter(i => !taken.has(i.id));
      const rank = new Map((s?.ranking ?? []).map((id, i) => [id, i]));
      const ordered = [...rest].sort((a, b) =>
        (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || items.indexOf(a) - items.indexOf(b));
      const chosen = ordered.slice(0, free);
      // گزینه‌ای که به‌وضوح جلو زده، حتی پیش از گذشت هفته جای ضعیف‌ترین انتخاب را می‌گیرد
      if (s) {
        const counts = s.counts;
        for (const cand of ordered.slice(free).sort((a, b) => (counts[b.id] ?? 0) - (counts[a.id] ?? 0))) {
          let weakest = -1;
          for (let i = 0; i < chosen.length; i++) {
            if (weakest < 0 || (counts[chosen[i].id] ?? 0) < (counts[chosen[weakest].id] ?? 0)) weakest = i;
          }
          if (weakest < 0) break;
          const c = counts[cand.id] ?? 0;
          const w = counts[chosen[weakest].id] ?? 0;
          if (c >= w * MOBILE_NAV_LEAD_RATIO && c - w >= MOBILE_NAV_LEAD_MIN) chosen[weakest] = cand;
          else break;
        }
      }
      for (const it of chosen) take(it.id);
    }
    return result;
  }

  isPinned(id: string): boolean {
    return this.readPins().includes(id);
  }

  /**
   * سنجاق کردن یا برداشتن؛ سنجاق تازه جای قدیمی‌ترین را می‌گیرد (`max` = تعداد جای پویای نوار).
   * خروجی: پس از این کار سنجاق است یا نه.
   */
  togglePin(id: string, max = MOBILE_NAV_MAX_PINS): boolean {
    const userId = this.userId();
    if (userId === null) return false;
    const pins = this.readPins();
    const limit = Math.max(1, Math.min(max, MOBILE_NAV_MAX_PINS));
    const next = pins.includes(id) ? pins.filter(p => p !== id) : [...pins, id].slice(-limit);
    this.write(PINS_KEY + userId, next);
    this.pinsCache = { userId, ids: next };
    this.pinsVersion.update(v => v + 1);
    return next.includes(id);
  }

  /** یک بار استفاده از گزینه را برای امروز ثبت می‌کند (شمارش نشست جاری عوض نمی‌شود) */
  recordUse(id: string, now = Date.now()): void {
    const userId = this.userId();
    if (userId === null) return;
    this.ensureSession(now);
    const usage = this.readUsage(userId, now);
    const day = String(Math.floor(now / DAY_MS));
    (usage[id] ??= {})[day] = (usage[id][day] ?? 0) + 1;
    this.write(USAGE_KEY + userId, usage);
  }

  private userId(): number | null {
    const id = this.auth.user()?.id;
    return typeof id === 'number' ? id : null;
  }

  private readPins(): string[] {
    const userId = this.userId();
    if (userId === null) return [];
    this.pinsVersion();
    if (this.pinsCache?.userId !== userId) {
      const raw = this.read<unknown>(PINS_KEY + userId);
      const ids = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(-MOBILE_NAV_MAX_PINS) : [];
      this.pinsCache = { userId, ids };
    }
    return this.pinsCache.ids;
  }

  /** نشست کاربر فعلی را یک بار می‌سازد: شمارش ثابت و ترتیب پایدار */
  private ensureSession(now = Date.now()): Session | null {
    const userId = this.userId();
    if (userId === null) return null;
    if (this.session?.userId === userId) return this.session;

    const usage = this.readUsage(userId, now);
    const counts: Record<string, number> = {};
    for (const [id, days] of Object.entries(usage)) {
      counts[id] = Object.values(days).reduce((sum, n) => sum + n, 0);
    }
    const stored = this.read<RankingStore>(RANKING_KEY + userId);
    const storedIds = stored && Array.isArray(stored.ids) ? stored.ids.filter(x => typeof x === 'string') : [];
    const fresh = stored && typeof stored.at === 'number' && now - stored.at < MOBILE_NAV_KEEP_DAYS * DAY_MS && now >= stored.at;

    let ranking = storedIds;
    if (!fresh) {
      const prev = new Map(storedIds.map((id, i) => [id, i]));
      ranking = Object.keys(counts)
        .filter(id => counts[id] > 0)
        .sort((a, b) => counts[b] - counts[a] || (prev.get(a) ?? Infinity) - (prev.get(b) ?? Infinity));
      this.write(RANKING_KEY + userId, { ids: ranking, at: now } satisfies RankingStore);
    }
    this.session = { userId, counts, ranking };
    return this.session;
  }

  /** شمارش روزانه، فقط ۲۸ روز اخیر (روزهای قدیمی‌تر کنار گذاشته می‌شوند) */
  private readUsage(userId: number, now: number): UsageStore {
    const raw = this.read<unknown>(USAGE_KEY + userId);
    const today = Math.floor(now / DAY_MS);
    const out: UsageStore = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [id, days] of Object.entries(raw as Record<string, unknown>)) {
      if (!days || typeof days !== 'object') continue;
      for (const [day, n] of Object.entries(days as Record<string, unknown>)) {
        const d = Number(day);
        if (typeof n === 'number' && n > 0 && Number.isFinite(d) && today - d < MOBILE_NAV_USAGE_WINDOW_DAYS && d <= today) {
          (out[id] ??= {})[day] = n;
        }
      }
    }
    return out;
  }

  private read<T>(key: string): T | null {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }

  private write(key: string, value: unknown): void {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // حافظهٔ دستگاه پر یا بسته است: فقط ترجیح نمایش ذخیره نمی‌شود
    }
  }
}
