import { Subscription } from 'rxjs';
import type { DocumentChangedEvent, WebSocketService } from './websocket.service';

/**
 * طرح تغییر زنده (Documents/Live_Updates، ۴.۳): یک ابزار برای هر صفحه‌ای که داده‌اش با تغییر دیگران عوض می‌شود.
 *
 * - به `document_changed` نوع‌های داده‌شده و به `liveRefresh$` (اتصال دوباره، برگشت به برنامه) گوش می‌دهد؛
 * - رویدادهای نزدیک به هم (کار گروهی، چند تغییر پیاپی) در `debounceMs` یکی می‌شوند و `reload` یک بار صدا زده می‌شود؛
 * - `matches` رویدادهای بی‌ربط به این صفحه را کنار می‌گذارد (شناسهٔ سند، بخش، شرکت…)؛
 * - وقتی `isDirty()` درست است (فرم یا جدول ذخیره‌نشده) دادهٔ صفحه عوض نمی‌شود و فقط یک بار `onConflict` صدا زده
 *   می‌شود (صفحه پیام «همکار دیگری تغییرش داد» را نشان می‌دهد)؛ همین که ویرایش تمام شد `reload([])` خودکار می‌آید
 *   و صفحه باید نشانهٔ تعارض خود را در همان بازخوانی پاک کند.
 *
 * `reload(events)`: رویدادهای این دسته؛ فهرست خالی یعنی «بی‌گمان دوباره بخوان» (اتصال دوباره یا برگشت به برنامه).
 */
export interface LiveListOptions {
  ws: (Pick<WebSocketService, 'documentChanges$' | 'liveRefresh$'>
    & Partial<Pick<WebSocketService, 'notifications$' | 'skipLiveEvent' | 'isOwnTabEvent'>>) | null | undefined;
  docTypes: readonly string[];
  /**
   * رویدادهای ویژهٔ قدیمی (نه document_changed)، مثل `count_task_update` یا `org_structure_updated`:
   * همان دسته‌بندی و بازخوانی؛ رویداد به `matches` به شکل خام می‌رسد.
   */
  eventTypes?: readonly string[];
  reload: (events: DocumentChangedEvent[]) => void;
  matches?: (ev: DocumentChangedEvent) => boolean;
  isDirty?: () => boolean;
  onConflict?: (events: DocumentChangedEvent[]) => void;
  /** صفحه دادهٔ همهٔ شرکت‌های کاربر را نشان می‌دهد (نه فقط شرکت فعال) */
  allCompanies?: boolean;
  /** پیش‌فرض ۶۰۰ میلی‌ثانیه */
  debounceMs?: number;
  /** پیش‌فرض true: پس از اتصال دوباره یا برگشت به برنامه هم دوباره بخوان */
  onResume?: boolean;
}

/** هر چند وقت سنجیده شود که ویرایش ذخیره‌نشده تمام شده تا تغییر جامانده خوانده شود */
export const CONFLICT_RECHECK_MS = 1500;

export function watchLiveList(opts: LiveListOptions): Subscription {
  const sub = new Subscription();
  const ms = opts.debounceMs ?? 600;
  let pending: DocumentChangedEvent[] = [];
  // اتصال دوباره یا برگشت به برنامه در این دسته: «بی‌گمان دوباره بخوان» (reload با فهرست خالی)
  let resync = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  // تغییری که زیر ویرایش ذخیره‌نشده رسید: یک بار onConflict، و همین که ویرایش تمام شد یک بازخوانی کامل
  let missed = false;
  let watch: ReturnType<typeof setInterval> | null = null;
  const stopWatch = (): void => {
    if (watch) clearInterval(watch);
    watch = null;
  };
  const startWatch = (): void => {
    if (watch) return;
    watch = setInterval(() => {
      if (opts.isDirty?.()) return;
      stopWatch();
      missed = false;
      opts.reload([]);
    }, CONFLICT_RECHECK_MS);
  };

  const fire = (): void => {
    const batch = resync ? [] : pending;
    pending = [];
    resync = false;
    timer = null;
    if (opts.isDirty?.()) {
      if (!missed) opts.onConflict?.(batch);
      missed = true;
      startWatch();
      return;
    }
    missed = false;
    stopWatch();
    opts.reload(batch);
  };
  const queue = (ev: DocumentChangedEvent | null): void => {
    if (ev) pending.push(ev);
    else resync = true;
    if (!timer) timer = setTimeout(fire, ms);
  };

  const docs = opts.docTypes.length
    ? opts.ws?.documentChanges$?.(opts.docTypes, { allCompanies: !!opts.allCompanies })
    : null;
  const types = opts.eventTypes ?? [];
  const raw = types.length ? opts.ws?.notifications$ : null;
  if (raw) {
    sub.add(raw.subscribe((msg: any) => {
      const t = msg?.type_str ?? msg?.type;
      if (!msg || !types.includes(t)) return;
      const skip = opts.allCompanies ? opts.ws?.isOwnTabEvent?.(msg) : opts.ws?.skipLiveEvent?.(msg);
      if (skip) return;
      if (opts.matches && !opts.matches(msg)) return;
      queue(msg);
    }));
  }
  if (docs) {
    sub.add(docs.subscribe(ev => {
      if (opts.matches && !opts.matches(ev)) return;
      queue(ev);
    }));
  }
  if (opts.onResume !== false) {
    const live = opts.ws?.liveRefresh$?.();
    if (live) sub.add(live.subscribe(() => queue(null)));
  }
  sub.add(() => {
    if (timer) clearTimeout(timer);
    timer = null;
    pending = [];
    stopWatch();
  });
  return sub;
}
