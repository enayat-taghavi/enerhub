// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { AuthService } from '../auth/auth.service';
import { SKIP_OFFLINE } from '../interceptors/offline.interceptor';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';
import { TASKS_ACCESS_STORAGE_KEY, TasksAccessService } from './tasks-access.service';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function createStorageMock() {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, val: string) => { store[key] = String(val); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
    get length() { return Object.keys(store).length; },
    key: (i: number) => Object.keys(store)[i] || null,
  };
}

describe('TasksAccessService', () => {
  let service: TasksAccessService;
  let http: HttpTestingController;
  let user: ReturnType<typeof signal<any>>;
  let mockLocal: ReturnType<typeof createStorageMock>;

  function createService(): TasksAccessService {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        TasksAccessService,
        { provide: AuthService, useValue: { user } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    return TestBed.inject(TasksAccessService);
  }

  beforeEach(() => {
    mockLocal = createStorageMock();
    vi.stubGlobal('localStorage', mockLocal);
    user = signal<any>({ id: 7 });
  });

  afterEach(() => {
    http?.verify();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('1. reads the cached value synchronously per user before the server answers', () => {
    mockLocal.setItem(TASKS_ACCESS_STORAGE_KEY(7), 'true');
    mockLocal.setItem(TASKS_ACCESS_STORAGE_KEY(8), 'false');

    service = createService();
    expect(service.allowed()).toBe(true);

    user.set({ id: 8 });
    expect(service.allowed()).toBe(false);

    user.set(null);
    expect(service.allowed()).toBe(false);
    expect(mockLocal.getItem(TASKS_ACCESS_STORAGE_KEY(7))).toBe('true');
  });

  it('2. refresh fetches /api/tasks/access/ without SKIP_OFFLINE and updates memory and localStorage', async () => {
    mockLocal.setItem(TASKS_ACCESS_STORAGE_KEY(7), 'false');
    service = createService();
    expect(service.allowed()).toBe(false);

    const p = service.refresh();
    const req = http.expectOne('/api/tasks/access/');
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(false);
    expect(req.request.context.get(SKIP_GLOBAL_ERROR_TOAST)).toBe(true);
    req.flush({ allowed: true });

    expect(await p).toBe(true);
    expect(service.allowed()).toBe(true);
    expect(mockLocal.getItem(TASKS_ACCESS_STORAGE_KEY(7))).toBe('true');
  });

  it('3. refresh failure keeps the cached allowed value intact', async () => {
    mockLocal.setItem(TASKS_ACCESS_STORAGE_KEY(7), 'true');
    service = createService();

    const p = service.refresh();
    const req = http.expectOne('/api/tasks/access/');
    req.flush(null, { status: 503, statusText: 'Service Unavailable' });

    expect(await p).toBe(true);
    expect(service.allowed()).toBe(true);
    expect(mockLocal.getItem(TASKS_ACCESS_STORAGE_KEY(7))).toBe('true');
  });

  it('4. getPolicy and setPolicy read and write /api/tasks/policies/<userId>/ online-only', async () => {
    service = createService();

    const pGet = service.getPolicy(12);
    const reqGet = http.expectOne('/api/tasks/policies/12/');
    expect(reqGet.request.method).toBe('GET');
    expect(reqGet.request.context.get(SKIP_OFFLINE)).toBe(true);
    reqGet.flush({ user_id: 12, tasks_allowed: true });
    expect(await pGet).toEqual({ user_id: 12, tasks_allowed: true });

    const pPut = service.setPolicy(12, false);
    const reqPut = http.expectOne('/api/tasks/policies/12/');
    expect(reqPut.request.method).toBe('PUT');
    expect(reqPut.request.body).toEqual({ tasks_allowed: false });
    expect(reqPut.request.context.get(SKIP_OFFLINE)).toBe(true);
    reqPut.flush({ user_id: 12, tasks_allowed: false });
    expect(await pPut).toEqual({ user_id: 12, tasks_allowed: false });
  });
});
