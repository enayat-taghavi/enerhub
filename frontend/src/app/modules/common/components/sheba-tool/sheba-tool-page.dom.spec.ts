// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ɵresolveComponentResources } from '@angular/core';
import { provideRouter } from '@angular/router';
import { HttpErrorResponse, HttpHeaders, HttpResponse } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import * as fs from 'fs';
import * as path from 'path';

import { ShebaToolPageComponent, SHEBA_TOOL_CONVERT_ENDPOINT, SHEBA_TOOL_TEMPLATE_ENDPOINT } from './sheba-tool-page';
import { FileOutputService } from '../../../../core/platform/file-output';
import { ApiService } from '../../../../core/api/api.service';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';
import { ActiveCompanyService } from '../../../../core/services/active-company.service';
import { By } from '@angular/platform-browser';
import { BankAccountFieldsComponent } from '../../../../shared/components/bank-account-fields/bank-account-fields.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const SHARED = path.resolve(__dirname, '../../../../shared/components');

describe('ShebaToolPageComponent: DOM (Vitest + JSDOM)', () => {
  let fixture: ComponentFixture<ShebaToolPageComponent>;
  let api: { download: ReturnType<typeof vi.fn>; downloadPostWithHeaders: ReturnType<typeof vi.fn> };
  let saveBlob: ReturnType<typeof vi.fn>;
  let toast: { show: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn>; success: ReturnType<typeof vi.fn> };

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const render = async () => {
    fixture = TestBed.createComponent(ShebaToolPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeAll(async () => {
    await ɵresolveComponentResources(async (url) => {
      const name = path.basename(url);
      const candidates = [path.resolve(__dirname, name), path.resolve(SHARED, name.replace(/\.component\.html$/, ''), name)];
      const found = candidates.find(p => fs.existsSync(p));
      return found ? fs.readFileSync(found, 'utf-8') : '';
    });
  });

  beforeEach(() => {
    TestBed.resetTestingModule();
    saveBlob = vi.fn().mockResolvedValue(undefined);
    api = { download: vi.fn(), downloadPostWithHeaders: vi.fn() };
    toast = { show: vi.fn(), error: vi.fn(), success: vi.fn() };
    TestBed.configureTestingModule({
      imports: [ShebaToolPageComponent],
      providers: [
        provideRouter([]),
        { provide: ApiService, useValue: api },
        { provide: ToastService, useValue: toast },
        { provide: FileOutputService, useValue: { saveBlob } },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: vi.fn() } },
      ],
    });
  });

  it('شامل کادر مشترک بانک/حساب/شبا، بخش اکسل و هشدار تأییدنشده است', async () => {
    await render();
    expect(fixture.nativeElement.querySelector('app-bank-account-fields')).toBeTruthy();
    expect(q('sheba-tool-template')).toBeTruthy();
    expect(q('sheba-tool-warning')?.textContent).toContain('تأییدنشده');
  });

  it('پاک کردن کادرهای ورود دستی را خالی می‌کند', async () => {
    await render();
    fixture.componentInstance.manual.sheba_number = 'IR123';
    fixture.componentInstance.manual.bank_name = 'بانک ملت';
    q('sheba-tool-clear')!.click();
    expect(fixture.componentInstance.manual).toEqual({ sheba_number: '', account_number: '', bank_name: '' });
  });

  it('دریافت نمونه فایل سرور را ذخیره می‌کند', async () => {
    const blob = new Blob(['x']);
    api.download.mockReturnValue(of(blob));
    await render();
    await fixture.componentInstance.downloadTemplate();
    expect(api.download).toHaveBeenCalledWith(SHEBA_TOOL_TEMPLATE_ENDPOINT);
    expect(saveBlob).toHaveBeenCalledWith(blob, expect.stringContaining('.xlsx'));
  });

  it('فایل فرستاده می‌شود، نتیجه ذخیره و خلاصه با شمار ردیف‌ها نشان داده می‌شود', async () => {
    const body = new Blob(['y']);
    api.downloadPostWithHeaders.mockReturnValue(of(new HttpResponse({
      body, headers: new HttpHeaders({ 'X-Rows-Total': '3', 'X-Rows-Ok': '2' }),
    })));
    await render();
    await fixture.componentInstance.onFile(new File(['z'], 'in.xlsx'));
    fixture.detectChanges();
    const [endpoint, form] = api.downloadPostWithHeaders.mock.calls[0];
    expect(endpoint).toBe(SHEBA_TOOL_CONVERT_ENDPOINT);
    expect((form as FormData).get('file')).toBeTruthy();
    expect(saveBlob).toHaveBeenCalledWith(body, expect.stringContaining('.xlsx'));
    expect(q('sheba-tool-summary')?.textContent).toContain('۲ از ۳');
  });

  it('خطای ۴۰۰ پیام فارسی سرور را نشان می‌دهد', async () => {
    const error = new Blob([JSON.stringify({ detail: 'فایل اکسل نامعتبر است.' })], { type: 'application/json' });
    api.downloadPostWithHeaders.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 400, error })));
    await render();
    await fixture.componentInstance.onFile(new File(['z'], 'in.xlsx'));
    expect(toast.error).toHaveBeenCalledWith('فایل اکسل نامعتبر است.');
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it('شناسهٔ شرکت فعال را بی‌نام موردانتظار به کادر شبا می‌دهد', async () => {
    TestBed.overrideProvider(ActiveCompanyService, { useValue: { activeCompanyId: 12 } });
    await render();
    const box = fixture.debugElement.query(By.directive(BankAccountFieldsComponent)).componentInstance as BankAccountFieldsComponent;
    expect(box.companyId).toBe(12);
    expect(box.expectedName).toBeNull();
  });
});
