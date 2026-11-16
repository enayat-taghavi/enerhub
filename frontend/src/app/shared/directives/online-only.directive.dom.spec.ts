// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Component } from '@angular/core';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { BehaviorSubject } from 'rxjs';

import { OnlineOnlyDirective, ONLINE_ONLY_REASON_FA, ONLINE_ONLY_SHORT_FA } from './online-only.directive';
import { NetworkStatusService, ConnectionState } from '../../core/services/network-status.service';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

@Component({
  standalone: true,
  imports: [OnlineOnlyDirective],
  template: `
    <button id="a" type="button" appOnlineOnly title="عنوان اولیه" (click)="clicks = clicks + 1">پرداخت</button>
    <button id="b" type="button" [appOnlineOnly]="'علت اختصاصی'" [disabled]="pageDisabled">خروجی</button>
    <button id="c" type="button" appOnlineOnly aria-label="ورود اکسل"><svg aria-hidden="true"></svg></button>
  `,
})
class HostComponent {
  clicks = 0;
  pageDisabled = true;
}

describe('OnlineOnlyDirective', () => {
  let state$: BehaviorSubject<ConnectionState>;
  let fixture: ComponentFixture<HostComponent>;

  const btn = (id: string) => fixture.nativeElement.querySelector('#' + id) as HTMLButtonElement;

  beforeEach(() => {
    state$ = new BehaviorSubject<ConnectionState>('online');
    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue({
      state$: state$.asObservable(),
      get isOnline() {
        return state$.value === 'online';
      },
    } as unknown as NetworkStatusService);
    fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('online: the button is untouched and clickable', () => {
    const a = btn('a');
    expect(a.disabled).toBe(false);
    expect(a.getAttribute('title')).toBe('عنوان اولیه');
    expect(a.textContent).not.toContain(ONLINE_ONLY_SHORT_FA);
    a.click();
    expect(fixture.componentInstance.clicks).toBe(1);
  });

  it('offline: disabled, full reason, short label, click blocked; online again restores', () => {
    state$.next('offline');
    fixture.detectChanges();
    const a = btn('a');
    // the page's own disabled is never touched; the button is aria-disabled and keeps its name
    expect(a.disabled).toBe(false);
    expect(a.getAttribute('aria-disabled')).toBe('true');
    expect(a.getAttribute('title')).toBe(`عنوان اولیه؛ ${ONLINE_ONLY_REASON_FA}`);
    expect(a.getAttribute('aria-label')).toBe(`پرداخت؛ ${ONLINE_ONLY_REASON_FA}`);
    expect(a.getAttribute('data-online-only')).toBe('off');
    expect(a.textContent).toContain(ONLINE_ONLY_SHORT_FA);
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(fixture.componentInstance.clicks).toBe(0);

    state$.next('online');
    fixture.detectChanges();
    expect(a.hasAttribute('aria-disabled')).toBe(false);
    expect(a.getAttribute('title')).toBe('عنوان اولیه');
    expect(a.hasAttribute('aria-label')).toBe(false);
    expect(a.hasAttribute('data-online-only')).toBe(false);
    expect(a.textContent).not.toContain(ONLINE_ONLY_SHORT_FA);
    a.click();
    expect(fixture.componentInstance.clicks).toBe(1);
  });

  it('server-unreachable counts as offline', () => {
    state$.next('server-unreachable');
    fixture.detectChanges();
    expect(btn('a').getAttribute('aria-disabled')).toBe('true');
  });

  it('a custom reason is used, and a page-disabled button stays disabled after going online', () => {
    state$.next('offline');
    fixture.detectChanges();
    expect(btn('b').getAttribute('title')).toBe('خروجی؛ علت اختصاصی');
    // the page disables the button while offline; reconnecting must not enable it
    fixture.componentInstance.pageDisabled = false;
    fixture.detectChanges();
    fixture.componentInstance.pageDisabled = true;
    fixture.detectChanges();
    state$.next('online');
    fixture.detectChanges();
    expect(btn('b').disabled).toBe(true);
  });

  it('an icon-only button gets no extra visible label', () => {
    state$.next('offline');
    fixture.detectChanges();
    expect(btn('a').querySelectorAll('[data-online-only-label]').length).toBe(1);
    expect(btn('c').querySelectorAll('[data-online-only-label]').length).toBe(0);
    expect(btn('c').getAttribute('aria-label')).toBe(`ورود اکسل؛ ${ONLINE_ONLY_REASON_FA}`);
  });
});
