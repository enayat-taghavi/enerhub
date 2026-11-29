import { Injectable, Injector, OnDestroy, inject } from '@angular/core';
import { Subject, BehaviorSubject, Observable, filter, merge, debounceTime, map } from 'rxjs';
import { AuthService } from '../auth/auth.service';
import { ToastService } from '../../shared';
import { wsUrl } from '../platform/server-origin';
import { normalizeScope, resolveOfflineDbStrict, DEFAULT_OFFLINE_SCOPE } from '../services/offline-db';
import { ActiveCompanyService } from '../services/active-company.service';
import { ReliableSocket } from './reliable-socket';
import { markServerDataChanged } from './server-change-mark';

/** رویداد عمومی «سند تغییر کرد» سرور (ص۶ طرح ۲.۵)؛ doc_type دادهٔ ماژول است. */
export interface DocumentChangedEvent {
  type: 'document_changed';
  doc_type: string;
  doc_id: number;
  action: string;
  status?: string | null;
  company_id?: number;
  section_id?: number | null;
}

/**
 * پیام چندسندی سرور (`docs`، طرح تغییر زنده) را به رویدادهای تک‌سندی همان قالب قدیمی باز می‌کند.
 * پیام دیگر: null (همان پیام بی‌تغییر پخش می‌شود).
 */
export function expandDocumentChanged(msg: any): any[] | null {
  const isDoc = !!msg && (msg.type === 'document_changed' || msg.type_str === 'document_changed');
  if (!isDoc || !Array.isArray(msg.docs)) return null;
  const { docs, ...base } = msg;
  return docs
    .filter((d: any) => d && d.doc_id != null)
    .map((d: any) => ({
      ...base,
      doc_id: d.doc_id,
      action: d.action ?? 'updated',
      status: d.status ?? null,
      section_id: d.section_id ?? null,
    }));
}

/**
 * ص۶: تغییر وضعیت سند را درجا روی ردیف همان شناسه می‌نشاند و true می‌دهد.
 * false یعنی ردیف در فهرست نیست یا تغییر چیزی جز وضعیت است؛ صفحه بی‌صدا دوباره می‌خواند.
 */
export function patchDocumentRow(rows: readonly any[] | null | undefined, ev: DocumentChangedEvent,
                                 statusField = 'status'): boolean {
  if (ev.action !== 'status_changed' || ev.status == null || !rows) return false;
  const row = rows.find(r => r && Number(r.id) === Number(ev.doc_id));
  if (!row) return false;
  row[statusField] = ev.status;
  return true;
}

/** فهرست بی ردیف همان سند رویداد (برای سند حذف‌شده یا سندی که از این فهرست بیرون رفت). */
export function withoutDocumentRow<T>(rows: readonly T[], ev: DocumentChangedEvent): T[] {
  return rows.filter(r => Number((r as any)?.id) !== Number(ev.doc_id));
}

/**
 * Coalesce seq hints arriving within `ms` into one value (max seq, or null if any was null);
 * the timer only runs after an event, so an idle app never wakes up.
 */
export function coalesceSeq(ms: number) {
  return (source: Observable<number | null>) => new Observable<number | null>(sub => {
    let pending: (number | null)[] | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const inner = source.subscribe({
      next: v => {
        (pending ??= []).push(v);
        if (timer) return;
        timer = setTimeout(() => {
          const batch = pending!;
          pending = null;
          timer = null;
          sub.next(batch.some(x => x === null) ? null : Math.max(...(batch as number[])));
        }, ms);
      },
      error: e => sub.error(e),
      complete: () => sub.complete(),
    });
    return () => {
      inner.unsubscribe();
      if (timer) clearTimeout(timer);
    };
  });
}

@Injectable({
  providedIn: 'root'
})
export class WebSocketService implements OnDestroy {
  public notifications$ = new Subject<any>();
  public connected$ = new BehaviorSubject<boolean>(false);
  /** وصل دوبارهٔ سوکت پس از یک اتصال موفق پیشین (شاید رویدادی از دست رفته باشد). */
  public readonly reconnected$ = new Subject<void>();
  /** بازگشت صفحه یا اپ بومی به جلو. */
  public readonly appResumed$ = new Subject<void>();

  // شناسه یکتای تب مرورگر جهت جلوگیری از اکو روی همان تب بدون بلاک کردن سایر دستگاه‌های کاربر
  public readonly tabId: string = typeof window !== 'undefined'
    ? (sessionStorage.getItem('wh_tab_session_id') || this.initTabId())
    : 'tab_server';

  private initTabId(): string {
    const id = 'tab_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
    try { sessionStorage.setItem('wh_tab_session_id', id); } catch {}
    return id;
  }

  private injector = inject(Injector);

  /**
   * ق۴: رویداد زندهٔ همین زبانه، یا رویداد شرکتی جز شرکت فعال، کنار گذاشته می‌شود.
   * سرور هم اکوی زبانه را می‌گیرد؛ این بررسی برای کاربر چندشرکتی و پیام‌های بی‌شناسهٔ زبانه است.
   */
  skipLiveEvent(msg: any): boolean {
    if (!msg) return true;
    if (msg.client_tab_id && msg.client_tab_id === this.tabId) return true;
    const eventCompanyId = msg.company_id ?? msg.metadata?.company_id;
    // تزریق دیرهنگام تا وابستگی چرخه‌ای ساخته نشود
    const activeCompanyId = this.injector.get(ActiveCompanyService, null)?.activeCompanySignal()?.id;
    return !!(eventCompanyId && activeCompanyId && Number(eventCompanyId) !== Number(activeCompanyId));
  }

  /**
   * ص۶: رویدادهای «سند تغییر کرد» از نوع‌های داده‌شده، پس از skipLiveEvent.
   * `allCompanies`: صفحه‌ای که دادهٔ همهٔ شرکت‌های کاربر را نشان می‌دهد، رویداد شرکت غیرفعال را هم می‌گیرد
   * (فقط رویداد همین زبانه کنار می‌رود؛ سرور فقط رویداد شرکت‌های خود کاربر را می‌فرستد).
   */
  documentChanges$(docTypes: readonly string[], opts?: { allCompanies?: boolean }): Observable<DocumentChangedEvent> {
    return this.notifications$.pipe(
      filter((msg: any): msg is DocumentChangedEvent =>
        !!msg && (msg.type === 'document_changed' || msg.type_str === 'document_changed')
        && docTypes.includes(msg.doc_type)
        && !(opts?.allCompanies ? this.isOwnTabEvent(msg) : this.skipLiveEvent(msg)))
    );
  }

  /** رویدادی که همین زبانه فرستاده است */
  isOwnTabEvent(msg: any): boolean {
    return !msg || (!!msg.client_tab_id && msg.client_tab_id === this.tabId);
  }

  /**
   * گام د: نشانهٔ بازخوانی بی‌صدای فهرست‌ها، با وصل دوبارهٔ سوکت یا بازگشت به برنامه.
   * این دو معمولاً با هم می‌آیند و یکی می‌شوند.
   */
  liveRefresh$(): Observable<void> {
    return merge(this.reconnected$, this.appResumed$).pipe(debounceTime(800));
  }

  private isDestroyed = false;
  /** این اتصال پس از یک اتصال موفق پیشین باز شده و هنوز پاسخ احراز هویتش نرسیده است */
  private reconnectAwaitingAuth = false;
  /** اتصال پایدار مشترک (گام ۹): عقب‌نشینی، مهلت pong و اتصال فوری با برگشت شبکه یا برنامه */
  private readonly socket = new ReliableSocket({
    logTag: 'WebSocket',
    url: () => wsUrl(`/ws/notifications/?app=${encodeURIComponent(this.activeApp())}&tab_id=${encodeURIComponent(this.tabId)}`),
    shouldReconnect: () => !this.isDestroyed,
    onOpen: (ws, reconnect) => {
      this.connected$.next(true);
      this.reconnectAwaitingAuth = reconnect;
      // پیام اول: توکن در بدنه (نه در نشانی). سرور فقط پس از آن کانال شرکت‌ها و کانال شخصی را وصل می‌کند
      this.authenticateSocket(ws);
      if (reconnect) this.reconnected$.next();
      this.switchAppChannel(this.activeApp());
    },
    onClose: () => this.connected$.next(false),
    onMessage: (data) => this.handleMessage(data),
  });

  private authenticateSocket(ws: WebSocket): void {
    const token = this.auth?.getAccessToken?.();
    if (!token || !ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify({ type: 'authenticate', token }));
    } catch {}
  }

  constructor(private auth: AuthService, private toast: ToastService) {
    // a reconnect or return to the app may have missed events: cached GETs older than now are re-fetched first
    // (subscribed before any page, so the mark is set before their reloads run)
    merge(this.reconnected$, this.appResumed$).subscribe(() => markServerDataChanged());
    this.setupBrowserLifecycleListeners();
  }

  ngOnDestroy(): void {
    this.isDestroyed = true;
    this.cleanupListeners();
    this.disconnect();
  }

  private activeApp(): string {
    return typeof window !== 'undefined'
      // انبار مرورگر ممکن است در دسترس نباشد (محیط آزمون Node)؛ آن‌وقت دامنهٔ پیش‌فرض
      ? (globalThis.sessionStorage?.getItem('active_app_module') || globalThis.localStorage?.getItem('active_app_module')
         || DEFAULT_OFFLINE_SCOPE)
      : DEFAULT_OFFLINE_SCOPE;
  }

  private setupBrowserLifecycleListeners(): void {
    if (typeof window === 'undefined') return;

    window.addEventListener('online', this.onNetworkOnline);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    // Capacitor با برگشت اپ بومی به جلو رویداد 'resume' را روی document می‌فرستد
    document.addEventListener('resume', this.onAppResume);
  }

  private cleanupListeners(): void {
    if (typeof window === 'undefined') return;

    window.removeEventListener('online', this.onNetworkOnline);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    document.removeEventListener('resume', this.onAppResume);
  }

  private onAppResume = (): void => {
    if (this.isDestroyed) return;
    this.appResumed$.next();
    this.socket.reconnectNow();
  };

  private onNetworkOnline = (): void => {
    if (this.isDestroyed) return;
    this.socket.reconnectNow();
  };

  private onVisibilityChange = (): void => {
    if (this.isDestroyed || document.visibilityState !== 'visible') return;
    this.appResumed$.next();
    // سوکتی که در پس‌زمینه مرده بود همین حالا سنجیده و دوباره وصل می‌شود
    this.socket.reconnectNow();
  };

  connect(): void {
    if (this.isDestroyed) return;
    this.socket.connect();
  }

  disconnect(): void {
    this.socket.close();
    this.connected$.next(false);
  }

  private handleMessage(data: any): void {
    // پیام‌های چرخهٔ احراز هویت سوکت به صفحه‌ها نمی‌روند و اعلان هم نمی‌شوند
    if (data?.type === 'authenticated') {
      // کانال‌های شرکت تازه وصل شده‌اند: هر رویدادی که در زمان قطعی افتاده با یک بازخوانی جبران می‌شود
      if (this.reconnectAwaitingAuth) this.reconnected$.next();
      this.reconnectAwaitingAuth = false;
      return;
    }
    if (data?.type === 'error' && typeof data.code === 'number') {
      console.warn('[WebSocket] auth error', data.code);
      return;
    }
    // a live event: the server changed, so a page's silent reload must not paint the older cached copy
    // (marked before the event reaches any page)
    if (data?.type !== 'pong' && data?.type !== 'ping') markServerDataChanged();
    // چند سندِ یک تراکنش در یک پیام (طرح تغییر زنده): هر سند جدا و به همان قالب تک‌سندی پخش می‌شود،
    // تا هر صفحه‌ای که doc_id را می‌خواند بی‌تغییر کار کند
    const docs = expandDocumentChanged(data);
    if (docs) {
      for (const doc of docs) this.notifications$.next(doc);
      return;
    }
    this.notifications$.next(data);

    // نمایش اعلان‌های سیستم در Toast (صرفاً برای رویدادهای کاربری و پیام‌های معتبر، نه لاگ‌های پس‌زمینه و ممیزی)
    const silentTypes = [
      'count_task_update',
      'doc_task_update',
      'pong',
      'ping',
      'fleet_update',
      'telemetry_update',
      'audit_log_created',
      'login_log_created',
      'warehouse_mutation',
      'attendance_updated',
      'personnel_updated',
      'fleet_trips_updated',
      'org_structure_updated',
      'session_revoked',
      'permissions_updated',
      'users_changed',
      'sync_changed'
    ];
    const validToastTypes: string[] = ['info', 'warning', 'success', 'error'];
    if (data?.message && data.type && !silentTypes.includes(data.type) && validToastTypes.includes(data.type)) {
      this.toast.show(data.type as any, data.message);
    }
  }

  /**
   * گام ۹: «دفتر تغییرها جلو رفت» (شمارهٔ seq سرور)، و هر اتصال دوباره یا برگشت برنامه (شاید رویدادی افتاده)،
   * یکی‌شده در ۳۰۰ میلی‌ثانیه. مخزن‌های محلی با آن `sync/pull` را از مکان‌نمای خودشان صدا می‌زنند، پس هیچ تغییری
   * گم نمی‌شود حتی اگر پیامی در راه بیفتد. seq بی‌شمار (null) یعنی «بی‌گمان دوباره بکش».
   */
  syncNeeded$(): Observable<number | null> {
    return merge(
      this.notifications$.pipe(
        filter((msg: any) => !!msg && msg.type === 'sync_changed'),
        map((msg: any) => (typeof msg.seq === 'number' ? msg.seq : null)),
      ),
      merge(this.reconnected$, this.appResumed$).pipe(map(() => null)),
    ).pipe(coalesceSeq(300));
  }

  /**
   * سوئیچ پویای کانال رویدادهای زنده قلمرو به ماژول فعال (Domain Isolation)
   */
  switchAppChannel(app: string): void {
    if (this.socket.isOpen) {
      // نام مستعار قلمروهای آفلاین (مثل personnel) به قلمرو اصلی؛ operations و بقیه دست‌نخورده
      const normalizedApp = resolveOfflineDbStrict(app) ? normalizeScope(app) : app;
      this.socket.send({ type: 'switch_app', app: normalizedApp, tab_id: this.tabId });
      console.log(`[WebSocket] 🔀 کانال رویدادهای زنده به قلمرو ${normalizedApp} تغییر یافت.`);
    }
  }

  /**
   * مخابره بلادرنگ رویداد خروج تب جاری روی وب‌سوکت
   */
  sendLogout(tabId?: string): void {
    this.socket.send({ type: 'logout', tab_id: tabId || this.tabId });
  }
}
