import '@angular/compiler';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Component } from '@angular/core';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { FileUploadComponent, fileMatchesAccept } from './file-upload.component';
import { FilePickDirective } from '../../directives/file-pick.directive';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function pick(input: HTMLInputElement, files: File[]): void {
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change'));
}

const pdf = (name = 'a.pdf', size = 10) => new File([new Uint8Array(size)], name, { type: 'application/pdf' });
const jpg = (name = 'p.jpg') => new File([new Uint8Array(5)], name, { type: 'image/jpeg' });

describe('fileMatchesAccept', () => {
  it('matches extensions, full types and type groups', () => {
    expect(fileMatchesAccept(pdf(), '.pdf')).toBe(true);
    expect(fileMatchesAccept(pdf(), 'application/pdf')).toBe(true);
    expect(fileMatchesAccept(jpg(), 'image/*,.pdf')).toBe(true);
    expect(fileMatchesAccept(pdf(), 'image/*')).toBe(false);
    expect(fileMatchesAccept(pdf('x.PDF'), '.pdf')).toBe(true);
    expect(fileMatchesAccept(pdf(), '')).toBe(true);
  });
});

describe('FileUploadComponent — button mode', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [FileUploadComponent] }).compileComponents();
  });

  it('shows the button, then the file name and a remove button after a valid pick', () => {
    const fixture = TestBed.createComponent(FileUploadComponent);
    const c = fixture.componentInstance;
    c.mode = 'button';
    c.accept = 'image/*,.pdf';
    c.label = 'رسید';
    const selected = vi.fn();
    c.fileSelected.subscribe(selected);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.textContent).toContain('انتخاب فایل');
    const input = el.querySelector('input[type="file"]:not([capture])') as HTMLInputElement;
    expect(input.getAttribute('aria-label')).toBe('انتخاب فایل: رسید');

    pick(input, [pdf('receipt.pdf')]);
    fixture.detectChanges();
    expect(selected).toHaveBeenCalledWith(expect.objectContaining({ name: 'receipt.pdf' }));
    expect(el.textContent).toContain('receipt.pdf');

    const removed = vi.fn();
    c.fileRemoved.subscribe(removed);
    (el.querySelector('button[label="حذف فایل"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(removed).toHaveBeenCalled();
    expect(el.textContent).not.toContain('receipt.pdf');
  });

  it('rejects a wrong type or a too-large file with a Persian error', () => {
    const fixture = TestBed.createComponent(FileUploadComponent);
    const c = fixture.componentInstance;
    c.mode = 'button';
    c.accept = '.pdf';
    c.maxSizeMB = 1;
    const selected = vi.fn();
    c.fileSelected.subscribe(selected);
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('input[type="file"]') as HTMLInputElement;
    pick(input, [jpg()]);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('فرمت فایل مجاز نیست');
    pick(input, [pdf('big.pdf', 2 * 1048576)]);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('حجم فایل');
    expect(selected).not.toHaveBeenCalled();
  });

  it('camera button accepts images only and emits the photo', () => {
    const fixture = TestBed.createComponent(FileUploadComponent);
    const c = fixture.componentInstance;
    c.mode = 'button';
    c.camera = true;
    c.accept = '.pdf';
    const selected = vi.fn();
    c.fileSelected.subscribe(selected);
    fixture.detectChanges();
    const cam = fixture.nativeElement.querySelector('input[capture="environment"]') as HTMLInputElement;
    expect(cam).toBeTruthy();
    pick(cam, [jpg('photo.jpg')]);
    expect(selected).toHaveBeenCalledWith(expect.objectContaining({ name: 'photo.jpg' }));
  });

  it('multiple emits all valid files and keeps no name', () => {
    const fixture = TestBed.createComponent(FileUploadComponent);
    const c = fixture.componentInstance;
    c.mode = 'button';
    c.multiple = true;
    c.accept = '.pdf';
    const many = vi.fn();
    c.filesSelected.subscribe(many);
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.multiple).toBe(true);
    pick(input, [pdf('1.pdf'), jpg(), pdf('2.pdf')]);
    fixture.detectChanges();
    expect(many).toHaveBeenCalledWith([expect.objectContaining({ name: '1.pdf' }), expect.objectContaining({ name: '2.pdf' })]);
    expect(fixture.nativeElement.textContent).not.toContain('1.pdf');
  });

  it('shows a lost draft name and the legacy compact flag keeps the icon mode', () => {
    const fixture = TestBed.createComponent(FileUploadComponent);
    const c = fixture.componentInstance;
    c.mode = 'button';
    c.fileName = 'old.pdf';
    c.lost = true;
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('دوباره انتخاب کنید');

    const f2 = TestBed.createComponent(FileUploadComponent);
    f2.componentInstance.compact = true;
    f2.componentInstance.label = 'پیوست فاکتور';
    f2.detectChanges();
    expect(f2.nativeElement.querySelector('button[aria-label="پیوست فاکتور"]')).toBeTruthy();
  });
});

@Component({
  standalone: true,
  imports: [FilePickDirective],
  template: `<button type="button" [disabled]="off" appFilePick=".xlsx" (filePicked)="got = $event">ورود از اکسل</button>`,
})
class PickHost {
  off = false;
  got: File | null = null;
}

describe('FilePickDirective', () => {
  it('opens a hidden input on click and emits the picked file; disabled does nothing', async () => {
    await TestBed.configureTestingModule({ imports: [PickHost] }).compileComponents();
    const fixture = TestBed.createComponent(PickHost);
    fixture.detectChanges();
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    (fixture.nativeElement.querySelector('button') as HTMLButtonElement).click();
    expect(clickSpy).toHaveBeenCalledTimes(1);
    const input = document.body.querySelector('input[type="file"][accept=".xlsx"]') as HTMLInputElement;
    expect(input.hidden).toBe(true);
    const file = new File(['x'], 'b.xlsx');
    pick(input, [file]);
    expect(fixture.componentInstance.got).toBe(file);

    fixture.componentInstance.off = true;
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('button') as HTMLButtonElement).click();
    expect(clickSpy).toHaveBeenCalledTimes(1);
    clickSpy.mockRestore();
    fixture.destroy();
    expect(document.body.querySelector('input[type="file"][accept=".xlsx"]')).toBeNull();
  });
});
