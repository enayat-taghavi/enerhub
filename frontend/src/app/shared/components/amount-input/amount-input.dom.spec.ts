// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';

import { AmountInputComponent } from './amount-input.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('AmountInputComponent DOM Spec', () => {
  let fixture: ComponentFixture<AmountInputComponent>;
  let component: AmountInputComponent;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [AmountInputComponent],
    });

    fixture = TestBed.createComponent(AmountInputComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persian digits become plain rial string', () => {
    const onChange = vi.fn();
    component.registerOnChange(onChange);

    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    const faDigits = '1250000'.replace(/\d/g, (d) => String.fromCharCode(0x06f0 + Number(d)));
    inputEl.value = faDigits;
    inputEl.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(onChange).toHaveBeenCalledWith('1250000');
    expect(inputEl.value).toBe('1,250,000');
  });

  it('arabic digits accepted', () => {
    const onChange = vi.fn();
    component.registerOnChange(onChange);

    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    const arDigits = '1250000'.replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d)));
    inputEl.value = arDigits;
    inputEl.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(onChange).toHaveBeenCalledWith('1250000');
  });

  it('empty gives null', () => {
    const onChange = vi.fn();
    component.registerOnChange(onChange);

    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    inputEl.value = '';
    inputEl.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(onChange).toHaveBeenCalledWith(null);
    expect(fixture.nativeElement.textContent).not.toContain('تومان');
  });

  it('toman text shown', () => {
    component.writeValue(1250000);
    fixture.detectChanges();

    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    expect(inputEl.value).toBe('1,250,000');

    // همان ارقام و جداکنندهٔ خود باکس
    const toman = fixture.nativeElement.querySelector('[data-toman]') as HTMLElement;
    expect(toman.textContent?.trim()).toBe('125,000 تومان');
  });

  it('tomanClass floats the toman text so it takes no height in the row', () => {
    fixture.componentRef.setInput('tomanClass', 'absolute top-full');
    component.writeValue(25114454);
    fixture.detectChanges();

    const toman = fixture.nativeElement.querySelector('[data-toman]') as HTMLElement;
    expect(toman.textContent?.trim()).toBe('2,511,445 تومان');
    expect(toman.classList).toContain('absolute');
    expect(toman.classList).toContain('text-fg-muted');
    expect(fixture.nativeElement.classList).toContain('relative');
  });

  it('leading zeros stripped', () => {
    const onChange = vi.fn();
    component.registerOnChange(onChange);

    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    inputEl.value = '00012';
    inputEl.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(onChange).toHaveBeenCalledWith('12');
  });

  it('disabled state', () => {
    component.setDisabledState(true);
    fixture.detectChanges();

    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    expect(inputEl.disabled).toBe(true);
  });

  it('selects all text on focus so existing zero is easily replaced', () => {
    component.writeValue(0);
    fixture.detectChanges();

    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    expect(inputEl.value).toBe('0');
    const selectSpy = vi.spyOn(inputEl, 'select');

    inputEl.dispatchEvent(new Event('focus'));
    expect(selectSpy).toHaveBeenCalled();
  });

  function type(value: string): HTMLInputElement {
    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    inputEl.value = value;
    inputEl.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    return inputEl;
  }

  it('opens numeric keyboard and drops letters', () => {
    const onChange = vi.fn();
    component.registerOnChange(onChange);
    const inputEl = type('12a3b');
    expect(inputEl.getAttribute('inputmode')).toBe('numeric');
    expect(onChange).toHaveBeenLastCalledWith('123');
    expect(inputEl.value).toBe('123');
  });

  it('integer mode ignores decimal point', () => {
    const onChange = vi.fn();
    component.registerOnChange(onChange);
    type('12.5');
    expect(onChange).toHaveBeenLastCalledWith('125');
  });

  it('valueType number emits numbers and null', () => {
    fixture.componentRef.setInput('valueType', 'number');
    fixture.detectChanges();
    const onChange = vi.fn();
    component.registerOnChange(onChange);
    type('۲۵۰۰۰۰');
    expect(onChange).toHaveBeenLastCalledWith(250000);
    type('');
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('valueType number keeps the previous value beyond safe integer', () => {
    fixture.componentRef.setInput('valueType', 'number');
    fixture.detectChanges();
    const onChange = vi.fn();
    component.registerOnChange(onChange);
    type('9007199254740991');
    expect(onChange).toHaveBeenLastCalledWith(9007199254740991);
    const inputEl = type('90071992547409919');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(inputEl.value).toBe('9,007,199,254,740,991');
  });

  it('fractionDigits allows one decimal mark, limited digits', () => {
    fixture.componentRef.setInput('fractionDigits', 2);
    fixture.detectChanges();
    const onChange = vi.fn();
    component.registerOnChange(onChange);
    const inputEl = type('1234٫567.8');
    expect(inputEl.getAttribute('inputmode')).toBe('decimal');
    expect(inputEl.value).toBe('1,234.56');
    expect(onChange).toHaveBeenLastCalledWith('1234.56');
    type('12.');
    expect(onChange).toHaveBeenLastCalledWith('12');
    type('.5');
    expect(onChange).toHaveBeenLastCalledWith('0.5');
  });

  it('fractionDigits writeValue keeps decimals and strips commas', () => {
    fixture.componentRef.setInput('fractionDigits', 2);
    fixture.detectChanges();
    component.writeValue('1,234.50');
    fixture.detectChanges();
    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    expect(inputEl.value).toBe('1,234.50');
  });

  it('server decimal string shows integer rial', () => {
    component.writeValue('3500000.00');
    fixture.detectChanges();
    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    expect(inputEl.value).toBe('3,500,000');
  });

  it('compact centered cell', () => {
    fixture.componentRef.setInput('compact', true);
    fixture.componentRef.setInput('align', 'center');
    fixture.detectChanges();
    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    expect(inputEl.classList).toContain('text-center');
    expect(inputEl.classList).toContain('text-xs');
    expect(inputEl.classList).not.toContain('text-end');
  });

  it('showWords defaults to false and wordsText is empty', () => {
    component.writeValue(12500000);
    fixture.detectChanges();

    expect(component.showWords()).toBe(false);
    expect(component.wordsText()).toBe('');
    const wordsEl = fixture.nativeElement.querySelector('[data-words]');
    expect(wordsEl).toBeNull();
  });
});
