// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { runInInjectionContext, Injector } from '@angular/core';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ConfirmDialogComponent, ConfirmDialogService } from './confirm-dialog.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('ConfirmDialogComponent', () => {
  let component: ConfirmDialogComponent;
  let service: ConfirmDialogService;

  beforeEach(() => {
    service = new ConfirmDialogService();
    const injector = Injector.create({
      providers: [
        { provide: ConfirmDialogService, useValue: service }
      ]
    });

    runInInjectionContext(injector, () => {
      component = new ConfirmDialogComponent(service);
    });
  });

  it('should create component instance', () => {
    expect(component).toBeTruthy();
  });

  it('should enable confirm button by default when requireText is not specified', () => {
    service.open({
      title: 'تأیید عملیات',
      message: 'آیا مطمئن هستید؟',
    });

    expect(component.isConfirmDisabled).toBe(false);
  });

  it('should disable confirm button when requireText is specified and input is empty or mismatch', () => {
    service.open({
      title: 'حذف دیتابیس',
      message: 'هشدار امنیتی',
      requireText: 'RESTORE_DATABASE_CONFIRM',
    });

    expect(component.isConfirmDisabled).toBe(true);

    component.inputText.set('WRONG_TEXT');
    expect(component.isConfirmDisabled).toBe(true);
  });

  it('should enable confirm button when input matches requireText exactly', () => {
    service.open({
      title: 'حذف دیتابیس',
      message: 'هشدار امنیتی',
      requireText: 'RESTORE_DATABASE_CONFIRM',
    });

    component.inputText.set('RESTORE_DATABASE_CONFIRM');
    expect(component.isConfirmDisabled).toBe(false);
  });

  it('should not call dialog.confirm if confirm() is called while isConfirmDisabled is true', () => {
    const confirmSpy = vi.spyOn(service, 'confirm');
    service.open({
      title: 'حذف دیتابیس',
      message: 'هشدار امنیتی',
      requireText: 'RESTORE_DATABASE_CONFIRM',
    });

    component.inputText.set('MISMATCH');
    component.confirm();

    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('should render details as read-only body text and not as a third action button', async () => {
    await TestBed.configureTestingModule({
      imports: [ConfirmDialogComponent],
      providers: [{ provide: ConfirmDialogService, useValue: service }]
    }).compileComponents();

    const fixture: ComponentFixture<ConfirmDialogComponent> = TestBed.createComponent(ConfirmDialogComponent);
    service.open({
      title: 'ذخیرهٔ تنظیم',
      message: 'با این تغییر، ۳ سند منتظر می‌ماند.',
      details: 'نمونه:\n• درخواست تغییر پرونده – هاشم احمدی',
      confirmText: 'ذخیره',
      cancelText: 'انصراف'
    });
    fixture.detectChanges();
    await fixture.whenStable();

    const el: HTMLElement = fixture.nativeElement;
    const detailsBox = el.querySelector('[data-testid="confirm-dialog-details"]');
    expect(detailsBox).toBeTruthy();
    expect(detailsBox?.textContent).toContain('هاشم احمدی');

    const buttons = Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(buttons).toEqual(['انصراف', 'ذخیره']);
    TestBed.resetTestingModule();
  });
});
