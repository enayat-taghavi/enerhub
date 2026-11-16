// @vitest-environment jsdom
import '@angular/compiler';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { WebSocketService } from './websocket.service';
import { AuthService } from '../auth/auth.service';
import { ToastService } from '../../shared';
import { ActiveCompanyService } from '../services/active-company.service';

class FakeSocket {
  static instances: FakeSocket[] = [];
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeSocket.CONNECTING;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: any) => void) | null = null;
  onclose: ((e: any) => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  constructor(public url: string) { FakeSocket.instances.push(this); }
  send(text: string): void { this.sent.push(JSON.parse(text)); }
  close(): void { this.readyState = FakeSocket.CLOSED; }
  open(): void { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
  receive(data: any): void { this.onmessage?.({ data: JSON.stringify(data) }); }
}

/**
 * The app signs in with JWT, so the notifications socket must introduce the user in its first message;
 * the server joins the company and user channels only after that.
 */
describe('WebSocketService first-message authentication', () => {
  let service: WebSocketService;
  let toast: { show: ReturnType<typeof vi.fn> };
  let token: string | null;
  let originalWs: any;

  beforeEach(() => {
    originalWs = (globalThis as any).WebSocket;
    FakeSocket.instances = [];
    token = 'jwt-1';
    sessionStorage.setItem('active_app_module', 'accounting');
    (globalThis as any).WebSocket = FakeSocket;
    toast = { show: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        WebSocketService,
        { provide: AuthService, useValue: { getAccessToken: () => token } },
        { provide: ToastService, useValue: toast },
        { provide: ActiveCompanyService, useValue: { activeCompanySignal: signal<any>(null) } }
      ]
    });
    service = TestBed.inject(WebSocketService);
  });

  afterEach(() => {
    service.ngOnDestroy();
    TestBed.resetTestingModule();
    (globalThis as any).WebSocket = originalWs;
  });

  it('1. the first message after open carries the token, and the address does not', () => {
    service.connect();
    const ws = FakeSocket.instances[0];
    ws.open();
    expect(ws.sent[0]).toEqual({ type: 'authenticate', token: 'jwt-1' });
    expect(ws.url).not.toContain('jwt-1');
  });

  it('2. a reconnect sends the token that is current at that moment', () => {
    service.connect();
    FakeSocket.instances[0].open();
    FakeSocket.instances[0].readyState = FakeSocket.CLOSED;
    token = 'jwt-2';
    service.connect();
    FakeSocket.instances[1].open();
    expect(FakeSocket.instances[1].sent[0]).toEqual({ type: 'authenticate', token: 'jwt-2' });
  });

  it('3. without a token nothing is sent as authentication', () => {
    token = null;
    service.connect();
    FakeSocket.instances[0].open();
    expect(FakeSocket.instances[0].sent.some(m => m.type === 'authenticate')).toBe(false);
  });

  it('4. "authenticated" after a reconnect asks pages to catch up, and is not passed on as an event', () => {
    const reconnected = vi.fn();
    const events = vi.fn();
    service.reconnected$.subscribe(reconnected);
    service.notifications$.subscribe(events);

    service.connect();
    FakeSocket.instances[0].open();
    FakeSocket.instances[0].receive({ type: 'authenticated', user_id: 1 });
    expect(reconnected).not.toHaveBeenCalled();

    FakeSocket.instances[0].readyState = FakeSocket.CLOSED;
    service.connect();
    FakeSocket.instances[1].open();
    expect(reconnected).toHaveBeenCalledTimes(1);
    // the company channels are joined only now: one more catch-up signal
    FakeSocket.instances[1].receive({ type: 'authenticated', user_id: 1 });
    expect(reconnected).toHaveBeenCalledTimes(2);
    expect(events).not.toHaveBeenCalled();
  });

  it('5. an authentication error is neither toasted nor passed on', () => {
    const events = vi.fn();
    service.notifications$.subscribe(events);
    service.connect();
    FakeSocket.instances[0].open();
    FakeSocket.instances[0].receive({ type: 'error', code: 4003, message: 'x' });
    expect(toast.show).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
  });

  it('6. an ordinary server message still reaches pages', () => {
    const events = vi.fn();
    service.notifications$.subscribe(events);
    service.connect();
    FakeSocket.instances[0].open();
    FakeSocket.instances[0].receive({ type: 'personnel_updated', type_str: 'personnel_updated', personnel_id: 4 });
    expect(events).toHaveBeenCalledWith(expect.objectContaining({ personnel_id: 4 }));
  });
});
