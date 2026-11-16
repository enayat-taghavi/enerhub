// @vitest-environment jsdom
import '@angular/compiler';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ReliableSocket, SOCKET_PING_INTERVAL_MS, SOCKET_PONG_TIMEOUT_MS, reconnectDelay } from './reliable-socket';
import { WebSocketService } from './websocket.service';
import { AuthService } from '../auth/auth.service';
import { ToastService } from '../../shared';
import { ActiveCompanyService } from '../services/active-company.service';

/** offline-first step 9: shared ReliableSocket (backoff, pong deadline, immediate reconnect) and syncNeeded$ */

class FakeSocket {
  static instances: FakeSocket[] = [];
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: any) => void) | null = null;
  onclose: ((e: any) => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  constructor(public url: string) { FakeSocket.instances.push(this); }
  send(d: string): void { this.sent.push(d); }
  close(): void { this.readyState = FakeSocket.CLOSED; }
  open(): void { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
  receive(data: any): void { this.onmessage?.({ data: JSON.stringify(data) }); }
  drop(): void { this.readyState = FakeSocket.CLOSED; this.onclose?.({}); }
}

let originalWs: any;
beforeEach(() => {
  vi.useFakeTimers();
  originalWs = (globalThis as any).WebSocket;
  FakeSocket.instances = [];
  (globalThis as any).WebSocket = FakeSocket;
});
afterEach(() => {
  (globalThis as any).WebSocket = originalWs;
  vi.useRealTimers();
});

describe('ReliableSocket (offline-first step 9)', () => {
  function make(extra: Partial<ConstructorParameters<typeof ReliableSocket>[0]> = {}) {
    const onMessage = vi.fn();
    const onOpen = vi.fn();
    const sock = new ReliableSocket({ url: () => 'ws://x/ws/', onMessage, onOpen, ...extra });
    return { sock, onMessage, onOpen };
  }

  it('backoff grows and is capped at 20 s plus at most 1 s jitter', () => {
    expect(reconnectDelay(0, () => 0)).toBe(1000);
    expect(reconnectDelay(1, () => 0)).toBe(1500);
    expect(reconnectDelay(50, () => 0)).toBe(20000);
    expect(reconnectDelay(50, () => 0.999)).toBeLessThan(21000);
  });

  it('a dead socket (no pong) is detected within 45 s and replaced', () => {
    const { sock, onOpen } = make();
    sock.connect();
    FakeSocket.instances[0].open();
    expect(onOpen).toHaveBeenCalledWith(expect.anything(), false);
    expect(SOCKET_PONG_TIMEOUT_MS + SOCKET_PING_INTERVAL_MS).toBeLessThanOrEqual(45000);
    vi.advanceTimersByTime(45000);
    expect(FakeSocket.instances.length).toBe(2);
    expect(FakeSocket.instances[0].readyState).toBe(FakeSocket.CLOSED);
    FakeSocket.instances[1].open();
    expect(onOpen).toHaveBeenLastCalledWith(expect.anything(), true);
    sock.close();
  });

  it('a live socket answering pongs is kept; pongs are not passed to onMessage', () => {
    const { sock, onMessage } = make();
    sock.connect();
    const ws = FakeSocket.instances[0];
    ws.open();
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(SOCKET_PING_INTERVAL_MS);
      ws.receive({ type: 'pong' });
    }
    expect(FakeSocket.instances.length).toBe(1);
    expect(ws.sent.length).toBe(6);
    expect(onMessage).not.toHaveBeenCalled();
    ws.receive({ type: 'document_changed', doc_id: 1 });
    expect(onMessage).toHaveBeenCalledWith({ type: 'document_changed', doc_id: 1 }, ws);
    sock.close();
  });

  it('an unwanted close reconnects after backoff; reconnectNow skips the wait; close() stops it', () => {
    const { sock } = make();
    sock.connect();
    FakeSocket.instances[0].open();
    FakeSocket.instances[0].drop();
    expect(FakeSocket.instances.length).toBe(1);
    sock.reconnectNow();
    expect(FakeSocket.instances.length).toBe(2);
    sock.close();
    FakeSocket.instances[1].drop();
    vi.advanceTimersByTime(60000);
    expect(FakeSocket.instances.length).toBe(2);
    sock.reconnectNow();
    expect(FakeSocket.instances.length).toBe(2);
  });

  it('a stale socket closing later does not trigger a reconnect', () => {
    const { sock } = make();
    sock.connect();
    const first = FakeSocket.instances[0];
    first.open();
    vi.advanceTimersByTime(45000); // replaced as dead
    const count = FakeSocket.instances.length;
    first.onclose?.({});
    vi.advanceTimersByTime(30000);
    expect(FakeSocket.instances.length).toBe(count);
    sock.close();
  });
});

describe('WebSocketService.syncNeeded$ (offline-first step 9)', () => {
  let service: WebSocketService;

  beforeEach(() => {
    sessionStorage.setItem('active_app_module', 'accounting');
    TestBed.configureTestingModule({
      providers: [
        WebSocketService,
        { provide: AuthService, useValue: { getToken: () => null } },
        { provide: ToastService, useValue: { show: vi.fn() } },
        { provide: ActiveCompanyService, useValue: { activeCompanySignal: signal<any>(null) } },
      ],
    });
    service = TestBed.inject(WebSocketService);
  });
  afterEach(() => {
    service.ngOnDestroy();
    TestBed.resetTestingModule();
  });

  it('coalesces sync_changed events within 300 ms into the highest seq, with no toast', () => {
    const got: (number | null)[] = [];
    const sub = service.syncNeeded$().subscribe(v => got.push(v));
    service.connect();
    const ws = FakeSocket.instances[0];
    ws.open();
    ws.receive({ type: 'sync_changed', company_id: 5, seq: 10, message: '' });
    ws.receive({ type: 'sync_changed', company_id: 5, seq: 14, message: '' });
    ws.receive({ type: 'sync_changed', company_id: 6, seq: 12, message: '' });
    expect(got).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(got).toEqual([14]);
    ws.receive({ type: 'sync_changed', access: true, seq: 20, message: '' });
    vi.advanceTimersByTime(300);
    expect(got).toEqual([14, 20]);
    sub.unsubscribe();
  });

  it('a reconnect asks for a pull without a seq (an event may have been lost)', () => {
    const got: (number | null)[] = [];
    const sub = service.syncNeeded$().subscribe(v => got.push(v));
    service.connect();
    FakeSocket.instances[0].open();
    vi.advanceTimersByTime(300);
    expect(got).toEqual([]); // the first open is not a reconnect
    FakeSocket.instances[0].drop();
    vi.advanceTimersByTime(2000);
    FakeSocket.instances[1].open();
    FakeSocket.instances[1].receive({ type: 'sync_changed', seq: 3, message: '' });
    vi.advanceTimersByTime(300);
    expect(got).toEqual([null]);
    sub.unsubscribe();
  });

  it('the network coming back reconnects at once instead of waiting for the backoff', () => {
    service.connect();
    FakeSocket.instances[0].open();
    FakeSocket.instances[0].drop();
    expect(FakeSocket.instances.length).toBe(1);
    window.dispatchEvent(new Event('online'));
    expect(FakeSocket.instances.length).toBe(2);
  });
});
