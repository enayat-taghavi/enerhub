/**
 * ReliableSocket — اتصال وب‌سوکت پایدار مشترک (گام ۹ طرح آفلاین‌محور، بند ۳.۵).
 *
 * - اتصال دوباره با عقب‌نشینی نمایی و تأخیر تصادفی (`reconnectDelay`)؛
 * - تشخیص سوکت مرده: هر `pingIntervalMs` یک ping؛ اگر `pongTimeoutMs` هیچ پیامی (pong یا هر پیام دیگر) نرسید،
 *   سوکت بسته و دوباره وصل می‌شود (بدترین حالت: pongTimeout + pingInterval = ۴۰ ثانیه، زیر سقف ۴۵ ثانیهٔ طرح)؛
 * - `reconnectNow()` برای برگشت شبکه یا برگشت برنامه به جلو: بی انتظار عقب‌نشینی؛
 * - `close()` عمدی است و دیگر وصل نمی‌کند تا `connect()` بعدی.
 * این کلاس هیچ دانشی از پیام‌های کاربردی ندارد؛ مصرف‌کننده پیام‌ها را از `onMessage` می‌گیرد.
 */

/** فاصلهٔ ping و مهلت پاسخ (مشترک اعلان و چت) */
export const SOCKET_PING_INTERVAL_MS = 15000;
export const SOCKET_PONG_TIMEOUT_MS = 25000;
const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 20000;

/** تأخیر تلاش شمارهٔ `attempt` (از صفر): نمایی تا سقف ۲۰ ثانیه، با حداکثر ۱ ثانیه تأخیر تصادفی */
export function reconnectDelay(attempt: number, random: () => number = Math.random): number {
  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * Math.pow(1.5, Math.max(0, attempt))) + random() * 1000;
}

export interface ReliableSocketOptions {
  /** نشانی اتصال؛ null یعنی فعلاً وصل نشو (مثلاً هنوز وارد نشده) */
  url: () => string | null;
  /** پیام پارس‌شدهٔ سرور، جز pong */
  onMessage: (data: any, ws: WebSocket) => void;
  /** باز شدن؛ `reconnect` یعنی پیش‌تر هم یک بار باز شده بود (شاید رویدادی از دست رفته) */
  onOpen?: (ws: WebSocket, reconnect: boolean) => void;
  /** بسته شدن (عمدی یا نه) */
  onClose?: () => void;
  /** آیا پس از بسته شدن ناخواسته دوباره وصل شود (پیش‌فرض: بله) */
  shouldReconnect?: () => boolean;
  /** متن ping؛ پیش‌فرض `{type:'ping'}` */
  ping?: () => string;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  logTag?: string;
}

export class ReliableSocket {
  private ws: WebSocket | null = null;
  private closedOnPurpose = true;
  private attempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastMessageAt = 0;
  private openedOnce = false;

  constructor(private readonly opts: ReliableSocketOptions) {}

  /** سوکت باز است */
  get isOpen(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  /** سوکت باز یا در حال باز شدن است */
  get isActive(): boolean {
    return !!this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING);
  }

  /** فرستادن متن یا شیء (JSON)؛ false اگر سوکت باز نیست */
  send(data: string | object): boolean {
    if (!this.isOpen) return false;
    try {
      this.ws!.send(typeof data === 'string' ? data : JSON.stringify(data));
      return true;
    } catch {
      return false;
    }
  }

  /** وصل شو (اگر باز یا در حال باز شدن است کاری نمی‌کند) */
  connect(): void {
    this.closedOnPurpose = false;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    this.clearReconnect();
    this.stopPing();
    const url = this.opts.url();
    if (!url) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      console.warn(`[${this.tag}] connect failed`, err);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      const reconnect = this.openedOnce;
      this.openedOnce = true;
      this.attempts = 0;
      this.lastMessageAt = Date.now();
      this.startPing();
      this.opts.onOpen?.(ws, reconnect);
    };
    ws.onmessage = (event: MessageEvent) => {
      if (this.ws !== ws) return;
      this.lastMessageAt = Date.now();
      let data: any;
      try {
        data = JSON.parse(event.data);
      } catch (e) {
        console.warn(`[${this.tag}] bad message`, e);
        return;
      }
      if (data?.type === 'pong') return;
      this.opts.onMessage(data, ws);
    };
    ws.onerror = (err) => {
      console.warn(`[${this.tag}] socket error`, err);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return; // سوکت کهنه‌ای که عمداً کنار گذاشته شد
      this.ws = null;
      this.stopPing();
      this.opts.onClose?.();
      if (!this.closedOnPurpose) this.scheduleReconnect();
    };
  }

  /** بستن عمدی؛ تا `connect()` بعدی دوباره وصل نمی‌شود */
  close(): void {
    this.closedOnPurpose = true;
    this.clearReconnect();
    this.stopPing();
    this.attempts = 0;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      this.detach(ws);
      try { ws.close(); } catch {}
      this.opts.onClose?.();
    }
  }

  /** برگشت شبکه یا برنامه: اگر باز نیست بی انتظار وصل شو؛ اگر باز است ولی خاموش مانده، همین حالا بسنج */
  reconnectNow(): void {
    if (this.closedOnPurpose) return;
    if (this.isOpen) {
      this.checkAlive();
      return;
    }
    this.attempts = 0;
    this.clearReconnect();
    this.connect();
  }

  private get tag(): string {
    return this.opts.logTag || 'ReliableSocket';
  }

  private get pongTimeout(): number {
    return this.opts.pongTimeoutMs ?? SOCKET_PONG_TIMEOUT_MS;
  }

  private detach(ws: WebSocket): void {
    try {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
    } catch {}
  }

  /** سوکت مرده: بی پیام بیش از مهلت؛ بسته و دوباره وصل می‌شود */
  private checkAlive(): boolean {
    if (!this.ws || Date.now() - this.lastMessageAt <= this.pongTimeout) return true;
    console.warn(`[${this.tag}] no pong in time, reconnecting`);
    const ws = this.ws;
    this.ws = null;
    this.stopPing();
    this.detach(ws);
    try { ws.close(); } catch {}
    this.opts.onClose?.();
    this.attempts = 0;
    this.connect();
    return false;
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (!this.checkAlive()) return;
      this.send(this.opts.ping ? this.opts.ping() : { type: 'ping', timestamp: Date.now() });
    }, this.opts.pingIntervalMs ?? SOCKET_PING_INTERVAL_MS);
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.closedOnPurpose) return;
    if (this.opts.shouldReconnect && !this.opts.shouldReconnect()) return;
    const delay = reconnectDelay(this.attempts++);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
