// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from 'vitest';
import { of } from 'rxjs';
import { ExcelImportModal } from './excel-import-modal';
import { ImportResult } from '../../../core/http/accounts-http.service';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ɵresolveComponentResources } from '@angular/core';
import * as fs from 'fs';
import * as path from 'path';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('ExcelImportModal Component & DOM Normalization Tests', () => {
  let component: ExcelImportModal;
  let mockCdr: any;

  beforeEach(() => {
    mockCdr = {
      detectChanges: vi.fn(),
      markForCheck: vi.fn()
    };
    component = new ExcelImportModal(mockCdr);
  });

  it('should initialize in select step with initial zeroed stats', () => {
    expect(component.step).toBe('select');
    expect(component.selectedFile).toBeNull();
    expect(component.previewResult).toBeNull();
  });

  it('should correctly normalize summary when backend returns legacy created/updated format', () => {
    // نمونه حالتی که سرور تنها created و updated و skipped ارسال کرده است
    const legacyResponse: ImportResult = {
      success: true,
      dry_run: true,
      errors: [],
      summary: {
        total_rows: 2,
        created: 2,
        updated: 0,
        skipped: 0
      } as any
    };

    const normalized = component.normalizeSummary(legacyResponse);

    expect(normalized.summary.total_rows).toBe(2);
    expect(normalized.summary.valid_count).toBe(2);
    expect(normalized.summary.error_count).toBe(0);
    // شرط کلیدی: جمع رکوردهای سالم و خطا دقیقاً با کل سطرها برابر باشد
    expect(normalized.summary.valid_count! + normalized.summary.error_count!).toBe(normalized.summary.total_rows);
  });

  it('should preserve and validate summary when backend sends explicit valid_count and error_count', () => {
    const modernResponse: ImportResult = {
      success: true,
      dry_run: true,
      errors: [],
      summary: {
        total_rows: 2,
        valid_count: 2,
        error_count: 0,
        created: 2,
        updated: 0,
        skipped: 0
      }
    };

    const normalized = component.normalizeSummary(modernResponse);

    expect(normalized.summary.total_rows).toBe(2);
    expect(normalized.summary.valid_count).toBe(2);
    expect(normalized.summary.error_count).toBe(0);
    expect(normalized.summary.valid_count! + normalized.summary.error_count!).toBe(normalized.summary.total_rows);
  });

  it('should handle sample counterparties template with dry_run and verify DOM preview state', () => {
    // شبیه‌سازی انتخاب فایل نمونه counterparties_template (6).xlsx
    const sampleBackendResult: ImportResult = {
      success: true,
      dry_run: true,
      errors: [],
      summary: {
        total_rows: 2,
        valid_count: 2,
        error_count: 0,
        created: 2,
        updated: 0,
        skipped: 0
      }
    };

    component.importFn = vi.fn().mockReturnValue(of(sampleBackendResult));
    const testFile = new File(['dummy xlsx content'], 'counterparties_template (6).xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });

    component.handleFileSelection(testFile);

    expect(component.step).toBe('preview');
    expect(component.previewResult).not.toBeNull();
    expect(component.previewResult?.summary.total_rows).toBe(2);
    expect(component.previewResult?.summary.valid_count).toBe(2);
    expect(component.previewResult?.summary.error_count).toBe(0);

    // شبیه‌سازی رندر DOM با استفاده از jsdom
    const container = document.createElement('div');
    const valid = component.previewResult?.summary.valid_count ?? ((component.previewResult?.summary.created || 0) + (component.previewResult?.summary.updated || 0));
    const error = component.previewResult?.summary.error_count ?? (component.previewResult?.summary.skipped || 0);
    const total = component.previewResult?.summary.total_rows || 0;

    container.innerHTML = `
      <div class="summary-badges">
        <span class="total-rows">${total}</span>
        <span class="valid-count">${valid}</span>
        <span class="error-count">${error}</span>
      </div>
      <button class="commit-btn" ${valid === 0 ? 'disabled' : ''}>تایید و ثبت نهایی (${valid} رکورد)</button>
    `;
    document.body.appendChild(container);

    const totalEl = container.querySelector('.total-rows');
    const validEl = container.querySelector('.valid-count');
    const errorEl = container.querySelector('.error-count');
    const commitBtn = container.querySelector('.commit-btn') as HTMLButtonElement;

    expect(totalEl?.textContent).toBe('2');
    expect(validEl?.textContent).toBe('2');
    expect(errorEl?.textContent).toBe('0');
    expect(Number(validEl?.textContent) + Number(errorEl?.textContent)).toBe(Number(totalEl?.textContent));
    expect(commitBtn.disabled).toBe(false);
    expect(commitBtn.textContent).toBe('تایید و ثبت نهایی (2 رکورد)');

    document.body.removeChild(container);
  });

  it('should correctly handle fields_info with detected, unrecognized, and missing fields', () => {
    const responseWithFields: ImportResult = {
      success: true,
      dry_run: true,
      errors: [],
      summary: {
        total_rows: 59,
        valid_count: 59,
        error_count: 0,
        created: 59,
        updated: 0,
        skipped: 0
      },
      fields_info: {
        detected_count: 45,
        detected_fields: [
          { column: 4, header: 'کد ملی', field: 'national_code', label: 'کد ملی' },
          { column: 5, header: 'نام', field: 'first_name', label: 'نام' },
          { column: 6, header: 'نام خانوادگی', field: 'last_name', label: 'نام خانوادگی' }
        ],
        unrecognized_count: 1,
        unrecognized_columns: [
          { column: 2, header: 'ردیف' }
        ],
        missing_count: 2,
        missing_fields: [
          { field: 'sheba_number', label: 'شماره شبا' },
          { field: 'bank_name', label: 'نام بانک' }
        ]
      }
    };

    component.importFn = vi.fn().mockReturnValue(of(responseWithFields));
    const testFile = new File(['sample'], 'personnel.xlsx');

    component.handleFileSelection(testFile);

    expect(component.step).toBe('preview');
    expect(component.previewResult?.fields_info).toBeDefined();
    expect(component.previewResult?.fields_info?.detected_count).toBe(45);
    expect(component.previewResult?.fields_info?.unrecognized_count).toBe(1);
    expect(component.previewResult?.fields_info?.missing_count).toBe(2);
    expect(component.activeFieldTab).toBe('detected');

    // تب را به ستون‌های ناشناخته تغییر دهیم
    component.activeFieldTab = 'unrecognized';
    expect(component.activeFieldTab).toBe('unrecognized');

    // تب را به فیلدهای غایب تغییر دهیم
    component.activeFieldTab = 'missing';
    expect(component.activeFieldTab).toBe('missing');

    // حذف فایل باید تب را ریست کند
    component.removeFile();
    expect(component.activeFieldTab).toBe('detected');
    expect(component.previewResult).toBeNull();
  });
});


describe('ExcelImportModal — showUpdateExisting / allOrNothing (DOM)', () => {
  const withErrors: ImportResult = {
    success: false,
    dry_run: true,
    message: '',
    errors: [{ row: 3, field: 'x', message: 'bad' } as any],
    summary: { total_rows: 2, created: 0, updated: 0, skipped: 0, valid_count: 1, error_count: 1 },
  };
  const clean: ImportResult = {
    success: true,
    dry_run: true,
    message: '',
    errors: [],
    summary: { total_rows: 2, created: 0, updated: 0, skipped: 0, valid_count: 2, error_count: 0 },
  };

  beforeAll(async () => {
    await ɵresolveComponentResources(async (url) => {
      const p = path.resolve(__dirname, path.basename(url));
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : '';
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  function make(inputs: Record<string, unknown>, result: ImportResult | null, step: 'select' | 'preview' = 'preview') {
    const fixture = TestBed.createComponent(ExcelImportModal);
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    fixture.componentInstance.step = step;
    fixture.componentInstance.previewResult = result;
    fixture.detectChanges();
    return fixture;
  }

  function commitButton(el: HTMLElement): HTMLButtonElement | undefined {
    return Array.from(el.querySelectorAll<HTMLButtonElement>('.modal-footer button')).find(b => (b.textContent || '').includes('ثبت نهایی'));
  }

  it('allOrNothing disables commit when errors exist and shows the all-or-nothing notice', () => {
    const f = make({ allOrNothing: true }, withErrors);
    const el: HTMLElement = f.nativeElement;
    expect(commitButton(el)!.disabled).toBe(true);
    expect(el.textContent).toContain('هیچ ردیفی ثبت نمی‌شود');
  });

  it('allOrNothing shows the server message instead of the fix-the-file advice when one is sent', () => {
    const f = make({ allOrNothing: true }, { ...withErrors, message: 'همهٔ ردیف‌های این فایل پیش‌تر ثبت شده‌اند.' });
    const el: HTMLElement = f.nativeElement;
    expect(commitButton(el)!.disabled).toBe(true);
    expect(el.textContent).toContain('پیش‌تر ثبت شده‌اند');
    expect(el.textContent).not.toContain('هیچ ردیفی ثبت نمی‌شود');
  });

  it('allOrNothing keeps commit enabled when there are no errors', () => {
    const f = make({ allOrNothing: true }, clean);
    expect(commitButton(f.nativeElement)!.disabled).toBe(false);
  });

  it('defaults: commit stays enabled with errors and the partial-save notice is shown', () => {
    const f = make({}, withErrors);
    const el: HTMLElement = f.nativeElement;
    expect(commitButton(el)!.disabled).toBe(false);
    expect(el.textContent).toContain('فقط رکوردهای معتبر');
  });

  it('showUpdateExisting=false hides the checkbox in preview and select steps; default shows it', () => {
    expect(make({ showUpdateExisting: false }, clean).nativeElement.querySelector('input[type="checkbox"]')).toBeNull();
    TestBed.resetTestingModule();
    expect(make({ showUpdateExisting: false }, null, 'select').nativeElement.querySelector('input[type="checkbox"]')).toBeNull();
    TestBed.resetTestingModule();
    expect(make({}, clean).nativeElement.querySelector('input[type="checkbox"]')).not.toBeNull();
    TestBed.resetTestingModule();
    expect(make({}, null, 'select').nativeElement.querySelector('input[type="checkbox"]')).not.toBeNull();
  });
});
