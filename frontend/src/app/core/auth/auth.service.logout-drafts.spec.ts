// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { AuthService } from './auth.service';
import { FormDraft } from '../utils/form-draft';
import { ConfirmDialogService } from '../../shared/components/confirm-dialog/confirm-dialog.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

/** خروج از حساب پیش‌نویس‌ها را پاک می‌کند؛ اگر پیش‌نویسی هست اول پرسیده می‌شود */
describe('AuthService.requestLogout (unsaved drafts)', () => {
  let confirm: { open: ReturnType<typeof vi.fn> };
  let auth: AuthService;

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
    confirm = { open: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        { provide: HttpClient, useValue: { post: vi.fn() } },
        { provide: Router, useValue: { navigate: vi.fn() } },
        { provide: ConfirmDialogService, useValue: confirm },
      ],
    });
    auth = TestBed.inject(AuthService);
    vi.spyOn(auth, 'user').mockReturnValue({ id: 5 } as any);
    vi.spyOn(auth, 'logout').mockImplementation(() => {});
  });

  function leaveDraft(): void {
    let value = { title: '' };
    const draft = new FormDraft<{ title: string }>({
      form: 'logout-spec', userId: () => 5, snapshot: () => ({ ...value }), apply: v => { value = v; },
    });
    draft.start();
    value = { title: 'typed' };
    draft.touch();
    draft.destroy();
  }

  it('no drafts: logs out without asking', async () => {
    await expect(auth.requestLogout()).resolves.toBe(true);
    expect(confirm.open).not.toHaveBeenCalled();
    expect(auth.logout).toHaveBeenCalled();
  });

  it('with a draft: asks first and stays when the user says no', async () => {
    leaveDraft();
    confirm.open.mockResolvedValue(false);
    await expect(auth.requestLogout()).resolves.toBe(false);
    expect(confirm.open).toHaveBeenCalledTimes(1);
    expect(auth.logout).not.toHaveBeenCalled();
  });

  it('with a draft: logs out after the user confirms', async () => {
    leaveDraft();
    confirm.open.mockResolvedValue(true);
    await expect(auth.requestLogout()).resolves.toBe(true);
    expect(auth.logout).toHaveBeenCalled();
  });
});
