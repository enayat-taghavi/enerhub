// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import { AuthService } from './auth.service';
import { ActiveCompanyService } from '../services/active-company.service';
import { SessionTabService } from '../services/session-tab.service';
import { getScopeSyncProfile } from '../services/offline-db';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

/**
 * رخداد soft (۱۵ نوامبر ۲۰۲۶): پس از انقضای توکن ۲۴ساعته، توکن تازه فقط در کلید عمومی می‌نشست و
 * درخواست‌ها همچنان توکن کهنهٔ کلید قلمرو را می‌فرستادند؛ هر تب هر دقیقه تمدید می‌گرفت.
 */
describe('AuthService.refreshToken', () => {
  let http: { post: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> };
  let router: { navigate: ReturnType<typeof vi.fn> };
  let auth: AuthService;
  let sessionTab: SessionTabService;
  let scopedKey: string;

  const memoryStorage = (): Storage => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
      setItem: (k: string, v: string) => void data.set(k, String(v)),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
      key: (i: number) => [...data.keys()][i] ?? null,
      get length() { return data.size; },
    } as Storage;
  };

  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('sessionStorage', memoryStorage());
    TestBed.resetTestingModule();
    http = { post: vi.fn(), get: vi.fn().mockReturnValue(of({ companies: [], is_superuser: false, count: 0 })) };
    router = { navigate: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        { provide: HttpClient, useValue: http },
        { provide: Router, useValue: router },
      ],
    });
    sessionTab = TestBed.inject(SessionTabService);
    scopedKey = getScopeSyncProfile(sessionTab.getActiveApp()).tokenKey;
    for (const store of [sessionStorage, localStorage]) {
      store.setItem('wh_access_token', 'OLD');
      store.setItem(scopedKey, 'OLD');
      store.setItem('wh_refresh_token', 'R1');
    }
    auth = TestBed.inject(AuthService);
  });

  it('next requests use the new token after a refresh (scoped key is updated too)', () => {
    http.post.mockReturnValue(of({ access: 'NEW', refresh: 'R2' }));
    let emitted = '';
    auth.refreshToken().subscribe((t) => (emitted = t));

    expect(emitted).toBe('NEW');
    expect(auth.getAccessToken()).toBe('NEW');
    expect(sessionTab.getScopedAccessToken()).toBe('NEW');
    expect(sessionStorage.getItem(scopedKey)).toBe('NEW');
    expect(localStorage.getItem(scopedKey)).toBe('NEW');
    expect(sessionStorage.getItem('wh_refresh_token')).toBe('R2');
  });

  it('keeps the old refresh token when the server returns none', () => {
    http.post.mockReturnValue(of({ access: 'NEW' }));
    auth.refreshToken().subscribe();
    expect(auth.getAccessToken()).toBe('NEW');
    expect(sessionStorage.getItem('wh_refresh_token')).toBe('R1');
  });

  for (const status of [429, 408, 0, 502, 530]) {
    it(`status ${status} on refresh does not log the user out`, () => {
      http.post.mockReturnValue(throwError(() => ({ status })));
      auth.refreshToken().subscribe({ error: () => {} });
      expect(router.navigate).not.toHaveBeenCalled();
      expect(sessionStorage.getItem('wh_refresh_token')).toBe('R1');
    });
  }

  it('an explicit 401 on refresh ends the session', () => {
    http.post.mockReturnValue(throwError(() => ({ status: 401 })));
    auth.refreshToken().subscribe({ error: () => {} });
    expect(router.navigate).toHaveBeenCalledWith(['/login']);
    expect(sessionStorage.getItem('wh_refresh_token')).toBeNull();
  });

  it('logout clears in-memory ActiveCompanyService so re-login restores X-Company-ID', () => {
    const companies = TestBed.inject(ActiveCompanyService);
    const tst = { id: 1, name: 'آزمایشی انرهاب', code: 'TST', enabled_modules: ['energy'] } as any;
    companies.selectCompany(tst, false, false);
    expect(companies.activeCompanyId).toBe(1);

    http.post.mockReturnValue(of({}));
    auth.logout();

    expect(companies.activeCompany).toBeNull();
    expect(companies.activeCompanyId).toBeNull();
    expect(sessionStorage.getItem('active_company_id')).toBeNull();

    // ورود کاربر تازه در همان تب بدون رفرش صفحه
    http.get.mockReturnValue(of({ companies: [tst], is_superuser: false, count: 1 }));
    companies.loadAvailableCompanies().subscribe();
    expect(companies.activeCompanyId).toBe(1);
    expect(sessionStorage.getItem('active_company_id')).toBe('1');
  });
});
