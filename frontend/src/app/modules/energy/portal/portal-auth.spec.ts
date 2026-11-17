// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, UrlTree, provideRouter } from '@angular/router';
import { portalAuthGuard, portalAuthInterceptor, portalGuestGuard, portalReturnUrl } from './portal-auth';
import { PortalSession } from './portal-session';

const TOKEN = 'abcDEF123_-abcDEF123_-abcDEF123_-abcDEF123';
const KEY = 'enerhub_portal_session';

/** حافظه‌ی ساده به‌جای localStorage (jsdom این محیط آن را ندارد) */
function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (k: string) => { data.delete(k); },
    setItem: (k: string, v: string) => { data.set(k, String(v)); },
  };
}

describe('portal session, interceptor and guards', () => {
  let http: HttpClient;
  let ctrl: HttpTestingController;

  const setup = () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: '**', children: [] }]),
        provideHttpClient(withInterceptors([portalAuthInterceptor])),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpClient);
    ctrl = TestBed.inject(HttpTestingController);
  };

  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('1. the subscriber token goes only to api/portal/ and never to login or staff APIs', () => {
    localStorage.setItem(KEY, JSON.stringify({ token: TOKEN, mobile: '09171234567' }));
    setup();
    http.get('/api/portal/subscriptions/').subscribe();
    http.post('/api/portal/auth/request-code/', {}).subscribe();
    http.post('/api/portal/auth/verify-code/', {}).subscribe();
    http.get('/api/energy/enrollments/').subscribe();
    http.get('/api/accounts/me/').subscribe();
    const reqs = ctrl.match(() => true);
    const auth = Object.fromEntries(reqs.map(r => [r.request.url, r.request.headers.get('Authorization')]));
    expect(auth['/api/portal/subscriptions/']).toBe(`Subscriber ${TOKEN}`);
    expect(auth['/api/portal/auth/request-code/']).toBeNull();
    expect(auth['/api/portal/auth/verify-code/']).toBeNull();
    expect(auth['/api/energy/enrollments/']).toBeNull();
    expect(auth['/api/accounts/me/']).toBeNull();
  });

  it('2. a 401 on a portal API ends the session and goes to login', async () => {
    localStorage.setItem(KEY, JSON.stringify({ token: TOKEN, mobile: '09171234567' }));
    setup();
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/requests/12');
    const session = TestBed.inject(PortalSession);
    expect(session.signedIn()).toBe(true);
    http.get('/api/portal/requests/12/').subscribe({ error: () => undefined });
    ctrl.expectOne('/api/portal/requests/12/').flush({ detail: 'نشست به پایان رسیده است.' }, { status: 401, statusText: 'Unauthorized' });
    await new Promise(r => setTimeout(r));
    expect(session.signedIn()).toBe(false);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(router.url).toBe('/login?returnUrl=%2Frequests%2F12');
  });

  it('3. a 401 from the login endpoints does not touch the session', () => {
    localStorage.setItem(KEY, JSON.stringify({ token: TOKEN, mobile: '09171234567' }));
    setup();
    http.post('/api/portal/auth/verify-code/', {}).subscribe({ error: () => undefined });
    ctrl.expectOne('/api/portal/auth/verify-code/').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(TestBed.inject(PortalSession).signedIn()).toBe(true);
  });

  it('4. a damaged or foreign stored value is not a session', () => {
    localStorage.setItem(KEY, '{not json');
    setup();
    expect(TestBed.inject(PortalSession).signedIn()).toBe(false);
    TestBed.resetTestingModule();
    localStorage.setItem(KEY, JSON.stringify({ token: 'Bearer <script>' }));
    setup();
    expect(TestBed.inject(PortalSession).signedIn()).toBe(false);
  });

  it('5. start/end write and clear storage', () => {
    setup();
    const session = TestBed.inject(PortalSession);
    session.start(TOKEN, '09171234567');
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ token: TOKEN, mobile: '09171234567' });
    expect(session.token()).toBe(TOKEN);
    session.end();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(session.token()).toBeNull();
  });

  it('6. guards: no session goes to login with a safe return address; a session skips login', () => {
    setup();
    const run = (guard: typeof portalAuthGuard, url: string) =>
      TestBed.runInInjectionContext(() => guard({} as never, { url } as never)) as boolean | UrlTree;
    const router = TestBed.inject(Router);
    expect(router.serializeUrl(run(portalAuthGuard, '/requests/7') as UrlTree)).toBe('/login?returnUrl=%2Frequests%2F7');
    expect(router.serializeUrl(run(portalAuthGuard, '/') as UrlTree)).toBe('/login');
    expect(run(portalGuestGuard, '/login')).toBe(true);
    TestBed.inject(PortalSession).start(TOKEN, '09171234567');
    expect(run(portalAuthGuard, '/')).toBe(true);
    expect(router.serializeUrl(run(portalGuestGuard, '/login') as UrlTree)).toBe('/');
  });

  it('7. return address accepts only portal pages', () => {
    expect(portalReturnUrl('/')).toBe('/');
    expect(portalReturnUrl('/add')).toBe('/add');
    expect(portalReturnUrl('/add?keyno=7123456789')).toBe('/add?keyno=7123456789');
    expect(portalReturnUrl('/requests/15')).toBe('/requests/15');
    for (const bad of ['//evil.com', 'https://evil.com', '/requests/0', '/requests/1/../../x', '/app/energy', '/add?keyno=<x>', '\\\\evil', '', null, 5]) {
      expect(portalReturnUrl(bad)).toBeNull();
    }
  });
});
