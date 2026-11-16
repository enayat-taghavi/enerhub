// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { AuthService } from '../../../core/auth/auth.service';
import { MobileNavService } from './mobile-nav.service';
import type { MobileBottomNavItem } from './mobile-bottom-nav.component';

// jsdom here has no usable localStorage: a small in-memory one
if (typeof (globalThis as any).localStorage?.clear !== 'function') {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
}

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 6, 9, 0, 0);
const USER = 7;

const item = (id: string): MobileBottomNavItem => ({ id, label: id, title: id, icon: 'box', active: false });
const ITEMS = ['a', 'b', 'c', 'd'].map(item);
const ids = (list: MobileBottomNavItem[]) => list.map(i => i.id);

/** usage: { itemId: count } placed `daysAgo` days before NOW */
function seedUsage(usage: Record<string, number>, daysAgo = 0): void {
  const day = String(Math.floor((NOW - daysAgo * DAY) / DAY));
  const key = `mobile-nav-usage:${USER}`;
  const store = JSON.parse(localStorage.getItem(key) || '{}');
  for (const [id, n] of Object.entries(usage)) (store[id] ??= {})[day] = n;
  localStorage.setItem(key, JSON.stringify(store));
}

function seedRanking(rankIds: string[], daysAgo: number): void {
  localStorage.setItem(`mobile-nav-ranking:${USER}`, JSON.stringify({ ids: rankIds, at: NOW - daysAgo * DAY }));
}

/** a fresh service = the app was opened again */
function openApp(): MobileNavService {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [{ provide: AuthService, useValue: { user: signal({ id: USER }) } }] });
  return TestBed.inject(MobileNavService);
}

describe('MobileNavService', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('new user with no history: menu order (role default)', () => {
    expect(ids(openApp().pick(ITEMS, 2))).toEqual(['a', 'b']);
  });

  it('most used items of the last 28 days come first at app start', () => {
    seedUsage({ c: 9, b: 4 });
    expect(ids(openApp().pick(ITEMS, 2))).toEqual(['c', 'b']);
  });

  it('usage older than 28 days is ignored', () => {
    seedUsage({ d: 50 }, 30);
    seedUsage({ b: 2 }, 1);
    expect(ids(openApp().pick(ITEMS, 1))).toEqual(['b']);
  });

  it('never changes mid-session, however much another item is used', () => {
    seedUsage({ a: 3 });
    const s = openApp();
    expect(ids(s.pick(ITEMS, 1))).toEqual(['a']);
    for (let i = 0; i < 40; i++) s.recordUse('c');
    expect(ids(s.pick(ITEMS, 1))).toEqual(['a']);
  });

  it('within 7 days the stored choice stays unless another item clearly leads', () => {
    seedRanking(['a'], 3);
    seedUsage({ a: 6, b: 8 });
    expect(ids(openApp().pick(ITEMS, 1))).toEqual(['a']);
  });

  it('after 7 days the ranking is refreshed from usage', () => {
    seedRanking(['a'], 8);
    seedUsage({ a: 6, b: 8 });
    expect(ids(openApp().pick(ITEMS, 1))).toEqual(['b']);
  });

  it('a clear lead (>= 1.5x and >= 10 more) replaces the choice even within 7 days', () => {
    seedRanking(['a'], 1);
    seedUsage({ a: 4, b: 15 });
    expect(ids(openApp().pick(ITEMS, 1))).toEqual(['b']);
  });

  it('an item no longer in the menu (access removed) is never picked', () => {
    seedRanking(['x', 'b'], 1);
    seedUsage({ x: 99, b: 2 });
    const picked = ids(openApp().pick(ITEMS, 2));
    expect(picked).not.toContain('x');
    expect(picked[0]).toBe('b');
  });

  it('recordUse counts once per active change through publish', () => {
    const s = openApp();
    s.publish(ITEMS.map(i => ({ ...i, active: i.id === 'c' })));
    s.publish(ITEMS.map(i => ({ ...i, active: i.id === 'c' })));
    const usage = JSON.parse(localStorage.getItem(`mobile-nav-usage:${USER}`) || '{}');
    expect(Object.values(usage['c'] as Record<string, number>)).toEqual([1]);
  });

  it('a pin beats usage, survives an app restart, is limited to max and can be removed', () => {
    seedUsage({ c: 20 });
    let s = openApp();
    expect(s.togglePin('d', 1)).toBe(true);
    expect(ids(s.pick(ITEMS, 1))).toEqual(['d']);

    s = openApp();
    expect(ids(s.pick(ITEMS, 1))).toEqual(['d']);
    expect(s.togglePin('b', 1)).toBe(true); // replaces the oldest pin
    expect(s.isPinned('d')).toBe(false);
    expect(ids(s.pick(ITEMS, 1))).toEqual(['b']);

    expect(s.togglePin('b', 1)).toBe(false);
    expect(ids(s.pick(ITEMS, 1))).toEqual(['c']);
  });

  it('corrupt stored data is ignored and the menu order is used', () => {
    localStorage.setItem(`mobile-nav-usage:${USER}`, '{not json');
    localStorage.setItem(`mobile-nav-ranking:${USER}`, '"oops"');
    localStorage.setItem(`mobile-nav-pins:${USER}`, '{"a":1}');
    expect(ids(openApp().pick(ITEMS, 2))).toEqual(['a', 'b']);
  });

  it('without a logged-in user nothing is stored and menu order is used', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: AuthService, useValue: { user: signal(null) } }] });
    const s = TestBed.inject(MobileNavService);
    s.recordUse('c');
    expect(s.togglePin('c')).toBe(false);
    expect(ids(s.pick(ITEMS, 1))).toEqual(['a']);
    expect(localStorage.length).toBe(0);
  });
});
