// @vitest-environment jsdom
import { Component } from '@angular/core';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { FilterCellDirective, LocalTableView, applyLocalTableView, normalizeShamsi } from './local-table-view';

try { getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting()); } catch {}

interface Row { id: number; name: string; amount: number; date: string; note?: string }

const ROWS: Row[] = [
  { id: 1, name: 'علی', amount: 300, date: '1405/8/2' },
  { id: 2, name: 'رضا', amount: 100, date: '۱۴۰۵/۰۸/۱۰', note: 'خرید کاغذ' },
  { id: 3, name: 'علی', amount: 200, date: '' },
];

const SPECS = {
  name: { value: (r: Row) => r.name, filter: 'list' as const },
  amount: { value: (r: Row) => r.amount, filter: 'range' as const },
  date: { value: (r: Row) => r.date, filter: 'date' as const },
  note: { value: (r: Row) => r.note, filter: 'text' as const },
};

describe('local-table-view', () => {
  it('normalizes Shamsi dates with Persian digits and short parts', () => {
    expect(normalizeShamsi('۱۴۰۵/۰۸/۱۰')).toBe('1405/08/10');
    expect(normalizeShamsi('1405/8/2')).toBe('1405/08/02');
    expect(normalizeShamsi('')).toBe('');
  });

  it('sorts numbers and keeps empty values last in both directions', () => {
    const asc = applyLocalTableView(ROWS, SPECS, { key: 'amount', direction: 'asc' }, {});
    expect(asc.map(r => r.id)).toEqual([2, 3, 1]);
    const dateDesc = applyLocalTableView(ROWS, SPECS, { key: 'date', direction: 'desc' }, {});
    expect(dateDesc.map(r => r.id)).toEqual([2, 1, 3]);
    const dateAsc = applyLocalTableView(ROWS, SPECS, { key: 'date', direction: 'asc' }, {});
    expect(dateAsc.map(r => r.id)).toEqual([1, 2, 3]);
  });

  it('applies list, search, range, date and text filters with the shared table keys', () => {
    const f = (filters: Record<string, string>) => applyLocalTableView(ROWS, SPECS, { key: null, direction: 'asc' }, filters).map(r => r.id);
    expect(f({ name: 'علی' })).toEqual([1, 3]);
    expect(f({ name_search: 'رض' })).toEqual([2]);
    expect(f({ amount_min: '150', amount_max: '۳۰۰' })).toEqual([1, 3]);
    expect(f({ date_after: '1405/08/05' })).toEqual([2]);
    expect(f({ note: 'کاغذ' })).toEqual([2]);
    // برچسب نمایشی بازه (کلید خود ستون) فیلتر نیست
    expect(f({ amount: 'از 1 تا 2', date: 'از 1405/01/01' })).toEqual([1, 2, 3]);
  });

  it('returns the source array untouched when nothing is active and caches results', () => {
    let src = ROWS;
    const view = new LocalTableView<Row>(() => src, SPECS);
    expect(view.rows).toBe(ROWS);
    view.onSort({ key: 'amount', direction: 'desc' });
    const sorted = view.rows;
    expect(sorted.map(r => r.id)).toEqual([1, 3, 2]);
    expect(view.rows).toBe(sorted);
    src = [...ROWS, { id: 4, name: 'سارا', amount: 999, date: '1405/09/01' }];
    expect(view.rows[0].id).toBe(4);
  });

  it('toggles cell filters on and off, and builds sorted options', () => {
    const view = new LocalTableView<Row>(() => ROWS, SPECS);
    expect(view.options('name').map(o => o.value)).toEqual(['رضا', 'علی']);

    view.toggle('name', ROWS[0]);
    expect(view.filters).toEqual({ name: 'علی' });
    expect(view.isActive('name', ROWS[2])).toBe(true);
    expect(view.rows.map(r => r.id)).toEqual([1, 3]);
    view.toggle('name', ROWS[0]);
    expect(view.filters).toEqual({});

    view.toggle('amount', ROWS[1]);
    expect(view.filters).toEqual({ amount_min: '100', amount_max: '100' });
    expect(view.isActive('amount', ROWS[1])).toBe(true);
    view.toggle('amount', ROWS[1]);
    expect(view.filters).toEqual({});

    view.toggle('date', ROWS[1]);
    expect(view.filters).toEqual({ date_after: '1405/08/10', date_before: '1405/08/10' });
    expect(view.rows.map(r => r.id)).toEqual([2]);

    // خانهٔ بی‌مقدار فیلتر نمی‌سازد
    view.onFilter({});
    view.toggle('date', ROWS[2]);
    expect(view.filters).toEqual({});
  });
});

describe('FilterCellDirective keyboard access (one implementation for every host)', () => {
  @Component({
    standalone: true,
    imports: [FilterCellDirective],
    template: `<div (click)="rowClicks = rowClicks + 1"><span data-cell [appFilterCell]="view" filterKey="name" [filterRow]="row" filterHint="نام">{{ row.name }}</span></div>`,
  })
  class HostComponent {
    view = new LocalTableView<Row>(() => ROWS, SPECS);
    row = ROWS[0];
    rowClicks = 0;
  }

  it('is a focusable button with aria-pressed and a focus ring; Enter and Space toggle without reaching the row', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [HostComponent] });
    const f = TestBed.createComponent(HostComponent);
    f.detectChanges();
    const cell = f.nativeElement.querySelector('[data-cell]') as HTMLElement;
    expect(cell.getAttribute('tabindex')).toBe('0');
    expect(cell.getAttribute('role')).toBe('button');
    expect(cell.className).toContain('focus-visible:ring-2');
    expect(cell.getAttribute('aria-pressed')).toBe('false');

    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    cell.dispatchEvent(enter);
    f.detectChanges();
    expect(enter.defaultPrevented).toBe(true);
    expect(f.componentInstance.view.isActive('name', ROWS[0])).toBe(true);
    expect(cell.getAttribute('aria-pressed')).toBe('true');

    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    cell.dispatchEvent(space);
    f.detectChanges();
    expect(space.defaultPrevented).toBe(true);
    expect(cell.getAttribute('aria-pressed')).toBe('false');

    cell.click();
    f.detectChanges();
    expect(cell.getAttribute('aria-pressed')).toBe('true');
    expect(f.componentInstance.rowClicks).toBe(0);
  });
});
