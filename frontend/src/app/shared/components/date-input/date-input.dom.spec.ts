// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Component } from '@angular/core';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';

import { DateInputComponent } from './date-input.component';
import { toGregorianDay, toShamsiDay } from '../../../core/utils/date-utils';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, DateInputComponent],
  template: `
    <app-date-input [formControl]="shamsi" inputId="d1" (dateChange)="changed = $event" [clearable]="true"></app-date-input>
    <app-date-input [formControl]="gregorian" valueType="gregorian" inputId="d2"></app-date-input>
  `,
})
class HostComponent {
  shamsi = new FormControl<string | null>(null);
  gregorian = new FormControl<string | null>('2026-06-22');
  changed: string | null | undefined;
}

function type(el: HTMLInputElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event('input'));
}

describe('date helpers', () => {
  it('toShamsiDay accepts every input shape', () => {
    expect(toShamsiDay('2026-06-22')).toBe('1405/04/01');
    expect(toShamsiDay('1405/4/1')).toBe('1405/04/01');
    expect(toShamsiDay('14050401')).toBe('1405/04/01');
    expect(toShamsiDay('۱۴۰۵/۰۴/۰۱')).toBe('1405/04/01');
    expect(toShamsiDay('2026-06-22T00:00:00')).toBe('1405/04/01');
    expect(toShamsiDay('1405/13/01')).toBe('');
    expect(toShamsiDay('')).toBe('');
    expect(toShamsiDay(null)).toBe('');
  });

  it('toGregorianDay accepts every input shape', () => {
    expect(toGregorianDay('1405/04/01')).toBe('2026-06-22');
    expect(toGregorianDay('2026-06-22')).toBe('2026-06-22');
    expect(toGregorianDay('abc')).toBe('');
  });
});

describe('DateInputComponent DOM Spec', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let el1: HTMLInputElement;
  let el2: HTMLInputElement;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [HostComponent] });
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    fixture.detectChanges();
    el1 = fixture.nativeElement.querySelector('#d1');
    el2 = fixture.nativeElement.querySelector('#d2');
  });

  afterEach(() => vi.restoreAllMocks());

  it('gregorian model is shown as shamsi', () => {
    expect(el2.value).toBe('1405/04/01');
    expect(host.gregorian.value).toBe('2026-06-22');
  });

  it('typed shamsi date reaches the model', () => {
    type(el1, '1405/04/01');
    fixture.detectChanges();
    expect(host.shamsi.value).toBe('1405/04/01');
    expect(host.changed).toBe('1405/04/01');
  });

  it('persian digits are converted and accepted', () => {
    type(el1, '۱۴۰۵/۰۴/۰۱');
    fixture.detectChanges();
    expect(el1.value).toBe('1405/04/01');
    expect(host.shamsi.value).toBe('1405/04/01');
  });

  it('8 digits are accepted and formatted on blur', () => {
    type(el1, '14050401');
    expect(host.shamsi.value).toBe('1405/04/01');
    el1.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(el1.value).toBe('1405/04/01');
  });

  it('partial or invalid text gives null', () => {
    type(el1, '1405/04/01');
    type(el1, '1405/04');
    expect(host.shamsi.value).toBeNull();
    type(el1, '1405/12/31');
    expect(host.shamsi.value).toBeNull(); // month 12 has at most 30 days
  });

  it('partial text makes the control invalid and shows the error after blur', () => {
    type(el1, '1405/04');
    fixture.detectChanges();
    expect(host.shamsi.hasError('dateInvalid')).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-date-bad]')).toBeNull();
    el1.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-date-bad]')).not.toBeNull();
    expect(el1.getAttribute('aria-invalid')).toBe('true');
    type(el1, '1405/04/01');
    fixture.detectChanges();
    expect(host.shamsi.valid).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-date-bad]')).toBeNull();
  });

  it('gregorian control emits gregorian', () => {
    type(el2, '1405/04/02');
    expect(host.gregorian.value).toBe('2026-06-23');
  });

  it('model write updates the text without emitting', () => {
    const spy = vi.fn();
    host.shamsi.valueChanges.subscribe(spy);
    host.shamsi.setValue('1405/05/10');
    fixture.detectChanges();
    expect(el1.value).toBe('1405/05/10');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(host.changed).toBeUndefined();
  });

  it('clear button empties the model', () => {
    type(el1, '1405/04/01');
    fixture.detectChanges();
    const btn = fixture.nativeElement.querySelector('[data-date-clear]') as HTMLButtonElement;
    btn.click();
    fixture.detectChanges();
    expect(host.shamsi.value).toBeNull();
    expect(el1.value).toBe('');
  });

  it('disabled control disables input and calendar button', () => {
    host.shamsi.disable();
    fixture.detectChanges();
    expect(el1.disabled).toBe(true);
    const btn = fixture.nativeElement.querySelector('[data-date-toggle]') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('calendar button has a persian label and opens the calendar', () => {
    const btn = fixture.nativeElement.querySelector('[data-date-toggle]') as HTMLButtonElement;
    expect(btn.getAttribute('aria-label')).toBe('انتخاب از تقویم');
    btn.click();
    fixture.detectChanges();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
  });
});
