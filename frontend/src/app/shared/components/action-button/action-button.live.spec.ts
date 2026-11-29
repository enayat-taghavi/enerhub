// @vitest-environment jsdom
import '@angular/compiler';
import { Component } from '@angular/core';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { describe, it, expect, afterEach } from 'vitest';
import { ActionButtonComponent } from './action-button.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

/** کاربر، ۲۳ نوامبر ۲۰۲۶: دکمهٔ تازه‌سازی تحت هر شرایطی دیده می‌شود؛ `live` فقط نشانهٔ صفحهٔ زنده است. */
@Component({
  standalone: true,
  imports: [ActionButtonComponent],
  template: `<button id="live" type="button" appAction="refresh" live></button>`,
})
class HostComponent {}

describe('ActionButton live', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('a live refresh button is always visible', () => {
    TestBed.configureTestingModule({ imports: [HostComponent] });
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement.querySelector('#live') as HTMLButtonElement;
    expect(el.hidden).toBe(false);
    expect(el.className).toContain('inline-flex');
  });
});
