import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { vi } from 'vitest';
import { SystemHealthService, websocketHealthFor, ServerHealthResponse } from './system-health.service';
import { NetworkStatusService } from './network-status.service';
import { WebSocketService } from '../http/websocket.service';

const server = (ws?: any): ServerHealthResponse => ({
  status: 'healthy', health_score: 100, timestamp: '', server_time: '', app_scope: 'x',
  total_check_time_ms: 0, components: ws ? { websocket: ws } : {},
});

describe('websocketHealthFor', () => {
  it('keeps the server status while the live socket is connected', () => {
    expect(websocketHealthFor(server({ status: 'healthy', title: 't' }), true)?.status).toBe('healthy');
  });

  it('degrades a healthy server layer when this device socket is disconnected', () => {
    const res = websocketHealthFor(server({ status: 'healthy', title: 't' }), false);
    expect(res?.status).toBe('degraded');
    expect(res?.message).toContain('وصل نیست');
  });

  it('never upgrades an unhealthy server layer and tolerates a missing report', () => {
    expect(websocketHealthFor(server({ status: 'unhealthy', title: 't' }), true)?.status).toBe('unhealthy');
    expect(websocketHealthFor(null, false)).toBeUndefined();
  });
});

describe('SystemHealthService network ping', () => {
  let service: SystemHealthService;
  let http: HttpTestingController;
  const network = { isBrowserOnline: true };
  const connected$ = new BehaviorSubject<boolean>(false);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue(network as any);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: WebSocketService, useValue: { connected$ } },
      ],
    });
    service = TestBed.inject(SystemHealthService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function diagnoseWith(status: number) {
    const done = service.runFullDiagnostic(false);
    http.expectOne((r) => r.url.endsWith('/accounts/health/')).flush({}, { status, statusText: 'x' });
    await done;
    return firstValueFrom(service.networkPingMs$);
  }

  it('reports «disconnected» (-1) when the tunnel says the origin is down (530)', async () => {
    expect(await diagnoseWith(530)).toBe(-1);
  });

  it('keeps a real ping when the server answered with a client error (401)', async () => {
    expect(await diagnoseWith(401)).toBeGreaterThanOrEqual(0);
  });

  it('exposes the live-socket-aware websocket tile', async () => {
    const done = service.runFullDiagnostic(false);
    http.expectOne((r) => r.url.endsWith('/accounts/health/'))
      .flush(server({ status: 'healthy', title: 't' }));
    await done;
    expect((await firstValueFrom(service.websocketHealth$))?.status).toBe('degraded');
    connected$.next(true);
    expect((await firstValueFrom(service.websocketHealth$))?.status).toBe('healthy');
  });
});
