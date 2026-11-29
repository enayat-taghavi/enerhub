// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { NavigationEnd, Router, provideRouter } from '@angular/router';
import { SwUpdate } from '@angular/service-worker';
import { Subject } from 'rxjs';

import { Layout } from './layout';
import { AppPersonaService } from '../../../../core/services/app-persona.service';
import { AuthStore } from '../../../../core/stores/auth.store';
import { TasksAccessService } from '../../../../core/services/tasks-access.service';
import { TasksService } from '../../../../core/services/tasks.service';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function ensureStorageMock() {
  if (typeof globalThis.localStorage !== 'undefined' && typeof globalThis.localStorage.getItem === 'function') return;
  let store: Record<string, string> = {};
  (globalThis as any).localStorage = {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, val: string) => { store[key] = String(val); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
    get length() { return Object.keys(store).length; },
    key: (i: number) => Object.keys(store)[i] || null,
  };
}
ensureStorageMock();

describe('Layout: حذف گزینه تکراری «کارها» و فعال بودن «کار من / کارهای من» (DOM)', () => {
  let fixture: ComponentFixture<Layout>;
  let allowedSig: ReturnType<typeof signal<boolean>>;
  let waitingMeSig: ReturnType<typeof signal<number>>;
  let router: Router;

  async function build(): Promise<void> {
    fixture = TestBed.createComponent(Layout);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    allowedSig = signal(true);
    waitingMeSig = signal(0);

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [Layout],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: SwUpdate, useValue: { isEnabled: false } },
        { provide: TasksAccessService, useValue: { allowed: allowedSig.asReadonly(), refresh: vi.fn() } },
        { provide: TasksService, useValue: { waitingMe: waitingMeSig.asReadonly(), start: vi.fn() } },
      ],
    }).compileComponents();

    const persona = TestBed.inject(AppPersonaService);
    persona.activeApp.set('accounting');

    const store = TestBed.inject(AuthStore);
    store.setWarehouseContext(false);

    router = TestBed.inject(Router);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    try { localStorage.clear(); } catch {}
    try { sessionStorage.clear(); } catch {}
  });

  it('گزینه تکراری «کارها» در منوی شخصی نیست حتی وقتی دسترسی کارها مجاز است', async () => {
    allowedSig.set(true);
    await build();

    const personalTasksBtn = fixture.nativeElement.querySelector('[data-testid="sidebar-personal-tasks"]');
    expect(personalTasksBtn).toBeNull();
  });

  it('گزینه «کار من» روی /app/tasks و /app/tasks/new فعال است و تب جاری my-tasks می‌شود', async () => {
    allowedSig.set(true);
    await build();

    const myTasksBtn = fixture.nativeElement.querySelector('[data-testid="sidebar-my-tasks"]') as HTMLButtonElement;
    expect(myTasksBtn).not.toBeNull();

    (router.events as Subject<any>).next(new NavigationEnd(1, '/app/tasks', '/app/tasks'));
    fixture.detectChanges();
    expect(fixture.componentInstance.currentTab).toBe('my-tasks');
    expect(fixture.componentInstance.isMyTasksActive()).toBe(true);
    expect(myTasksBtn.classList.contains('active')).toBe(true);

    (router.events as Subject<any>).next(new NavigationEnd(2, '/app/tasks/new', '/app/tasks/new'));
    fixture.detectChanges();
    expect(fixture.componentInstance.currentTab).toBe('my-tasks');
    expect(fixture.componentInstance.isMyTasksActive()).toBe(true);
    expect(myTasksBtn.classList.contains('active')).toBe(true);
  });
});
