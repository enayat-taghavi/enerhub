// @vitest-environment jsdom
import '@angular/compiler';
import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { RowActionsComponent } from './row-actions.component';
import { ActionButtonComponent } from '../action-button/action-button.component';
import { placeRowActions } from './row-action-slots';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('placeRowActions (row button order)', () => {
  const cols = (keys: Array<string | null>, device: 'desktop' | 'mobile' = 'desktop') =>
    placeRowActions(keys, device).map(p => p.column);

  it('puts each kind in its fixed column: main 1, second 2, output 3, history 4', () => {
    expect(cols(['history', 'print', 'return', 'approve'])).toEqual([4, 3, 2, 1]);
  });

  it('desktop shows print and pushes share to "more"; mobile does the opposite', () => {
    const keys = ['approve', 'return', 'history', 'share', 'print'];
    expect(cols(keys, 'desktop')).toEqual([1, 2, 4, null, 3]);
    expect(cols(keys, 'mobile')).toEqual([1, 2, 4, 3, null]);
  });

  it('never shows more than four; delete is always last in "more"', () => {
    const placed = placeRowActions(['delete', 'send', 'edit', 'view', 'history', 'share', 'print'], 'desktop');
    expect(placed.filter(p => p.column !== null).length).toBe(4);
    const menu = placed
      .map((p, i) => ({ ...p, i }))
      .filter(p => p.column === null)
      .sort((a, b) => a.menuOrder - b.menuOrder)
      .map(p => p.i);
    // share (33) → view (41) → delete (90)
    expect(menu).toEqual([5, 3, 0]);
  });

  it('with four or fewer actions everything stays visible (empty columns are filled)', () => {
    expect(cols(['edit', 'delete'])).toEqual([2, 1]);
    expect(cols(['history', 'print', 'share'])).toEqual([4, 3, 1]);
  });

  it('a plain button or link without a key is still placed', () => {
    expect(cols([null, 'view'])).toEqual([1, 4]);
  });
});

@Component({
  standalone: true,
  imports: [RowActionsComponent, ActionButtonComponent],
  template: `
    <div id="outside">بیرون</div>
    <ng-template #acts let-row>
      @for (k of keys(); track k) {
        <button type="button" [appAction]="$any(k)" display="icon" size="sm" [attr.data-test]="k" (click)="clicked.push(k + ':' + row)"></button>
      }
      <span data-test-leaf>قفل</span>
    </ng-template>
    <app-row-actions [tpl]="acts" [ctx]="{ $implicit: 7 }" device="desktop"></app-row-actions>
  `,
})
class HostComponent {
  readonly keys = signal<string[]>(['approve', 'return', 'history', 'print']);
  clicked: string[] = [];
}

describe('RowActionsComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let el: HTMLElement;

  const settle = async () => {
    fixture.detectChanges();
    await new Promise(r => setTimeout(r, 0));
    fixture.detectChanges();
  };
  const grid = () => el.querySelector('[data-row-slots]') as HTMLElement;
  const inlineBtn = (k: string) => grid().querySelector(`[data-test="${k}"]`) as HTMLElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [HostComponent] }).compileComponents();
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    el = fixture.nativeElement;
    document.body.appendChild(el);
    await settle();
  });

  afterEach(() => {
    el.remove();
  });

  it('four actions: no "more" button, each in its column; text leaf goes after the slots', () => {
    expect(el.querySelector('[data-row-slots-more]')).toBeNull();
    expect(inlineBtn('approve').style.gridColumn).toBe('1');
    expect(inlineBtn('return').style.gridColumn).toBe('2');
    expect(inlineBtn('print').style.gridColumn).toBe('3');
    expect(inlineBtn('history').style.gridColumn).toBe('4');
    expect((el.querySelector('[data-test-leaf]') as HTMLElement).style.gridColumn).toBe('6');
  });

  it('a fifth action adds "more"; the menu holds only the hidden ones, labelled, and clicks still work', async () => {
    host.keys.set(['approve', 'return', 'history', 'print', 'share', 'delete']);
    await settle();
    await settle();
    expect(inlineBtn('share').hasAttribute('data-row-slot-hidden')).toBe(true);
    expect(inlineBtn('delete').hasAttribute('data-row-slot-hidden')).toBe(true);
    const more = el.querySelector('[data-row-slots-more]') as HTMLButtonElement;
    expect(more).not.toBeNull();
    expect(more.style.gridColumn).toBe('5');

    more.click();
    await settle();
    const menu = el.querySelector('[data-row-slots-menu]') as HTMLElement;
    expect(menu).not.toBeNull();
    const items = Array.from(menu.querySelectorAll('[data-row-slot-item]')) as HTMLElement[];
    expect(items.map(b => b.getAttribute('data-test')).sort()).toEqual(['delete', 'share']);
    // icon-only share shows its label via ::after; delete (sensitive, unguarded) already renders its own label span
    const share = items.find(b => b.getAttribute('data-test') === 'share')!;
    const del = items.find(b => b.getAttribute('data-test') === 'delete')!;
    expect(share.hasAttribute('data-row-slot-text')).toBe(true);
    expect(del.hasAttribute('data-row-slot-text')).toBe(false);
    expect(del.querySelector(':scope > span')).not.toBeNull();
    expect((menu.querySelector('[data-test="approve"]') as HTMLElement).hasAttribute('data-row-slot-hidden')).toBe(true);
    expect(more.getAttribute('aria-expanded')).toBe('true');

    (menu.querySelector('[data-test="share"]') as HTMLElement).click();
    await settle();
    expect(host.clicked).toEqual(['share:7']);
    expect(more.getAttribute('aria-expanded')).toBe('false');
  });

  it('a click outside closes the menu; Escape closes it and returns focus to "more"', async () => {
    host.keys.set(['approve', 'return', 'history', 'print', 'share']);
    await settle();
    await settle();
    const more = el.querySelector('[data-row-slots-more]') as HTMLButtonElement;
    more.click();
    await settle();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    (el.querySelector('#outside') as HTMLElement).click();
    await settle();
    expect(more.getAttribute('aria-expanded')).toBe('false');

    more.click();
    await settle();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(more);
  });

  it('dropping back to four actions removes "more"', async () => {
    host.keys.set(['approve', 'return', 'history', 'print', 'share']);
    await settle();
    await settle();
    expect(el.querySelector('[data-row-slots-more]')).not.toBeNull();
    host.keys.set(['approve', 'history']);
    await settle();
    await settle();
    expect(el.querySelector('[data-row-slots-more]')).toBeNull();
  });
});
