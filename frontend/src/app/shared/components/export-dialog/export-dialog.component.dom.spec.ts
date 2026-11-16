// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ɵresolveComponentResources } from '@angular/core';
import * as fs from 'fs';
import * as path from 'path';

import { ExportDialogComponent } from './export-dialog.component';
import { ExportDialogService } from './export-dialog.service';
import { ExportColumnDef, ExportRequestPayload } from './export-dialog.types';
import { ToastService } from '../toast/toast.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('ExportDialogComponent DOM and Service Tests', () => {
  let fixture: ComponentFixture<ExportDialogComponent>;
  let component: ExportDialogComponent;
  let mockToast: { error: ReturnType<typeof vi.fn>; success: ReturnType<typeof vi.fn> };

  const sampleColumns: ExportColumnDef[] = [
    { key: 'code', label: 'کد کالا', group: 'col_code' },
    { key: 'name', label: 'نام کالا', group: 'col_name' },
    { key: 'qty', label: 'موجودی', group: 'col_qty' },
    { key: 'price', label: 'قیمت واحد', group: 'col_price' },
  ];

  beforeAll(async () => {
    await ɵresolveComponentResources(async (url) => {
      const filename = path.basename(url);
      const localPath = path.resolve(__dirname, filename);
      if (fs.existsSync(localPath)) {
        return fs.readFileSync(localPath, 'utf-8');
      }
      return '';
    });
  });

  beforeEach(async () => {
    mockToast = {
      error: vi.fn(),
      success: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [ExportDialogComponent],
      providers: [
        ExportDialogService,
        { provide: ToastService, useValue: mockToast },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ExportDialogComponent);
    component = fixture.componentInstance;
    component.exportColumns = sampleColumns;
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('1. should render dialog when isOpen is true and hide when isOpen is false', () => {
    fixture.componentRef.setInput('isOpen', false);
    fixture.detectChanges();
    let modalEl = fixture.nativeElement.querySelector('.fixed.inset-0');
    expect(modalEl).toBeNull();

    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();
    modalEl = fixture.nativeElement.querySelector('.fixed.inset-0');
    expect(modalEl).toBeTruthy();
  });

  it('2. should display rows scope options: all, filtered, selected', () => {
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();

    const radioInputs: HTMLInputElement[] = Array.from(
      fixture.nativeElement.querySelectorAll('input[name="exportDataScope"]')
    );
    expect(radioInputs.length).toBe(3);
    const values = radioInputs.map((r) => r.value);
    expect(values).toContain('all');
    expect(values).toContain('filtered');
    expect(values).toContain('selected');
  });

  it('3. should disable selected scope radio when selectedCount is 0 and enable when > 0', () => {
    fixture.componentRef.setInput('isOpen', true);
    fixture.componentRef.setInput('selectedCount', 0);
    fixture.detectChanges();
    let selectedRadio: HTMLInputElement = fixture.nativeElement.querySelector(
      'input[name="exportDataScope"][value="selected"]'
    );
    expect(selectedRadio.disabled).toBe(true);

    fixture.componentRef.setInput('selectedCount', 5);
    fixture.detectChanges();
    selectedRadio = fixture.nativeElement.querySelector(
      'input[name="exportDataScope"][value="selected"]'
    );
    expect(selectedRadio.disabled).toBe(false);
  });

  it('4. should toggle custom column checkboxes with select all and clear all', () => {
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();
    component.onColumnScopeChange('custom');
    fixture.detectChanges();

    expect(component.columnScope).toBe('custom');
    expect(component.customColumns.size).toBe(sampleColumns.length);

    // دکمه هیچ (clear all)
    component.deselectAllColumns();
    expect(component.customColumns.size).toBe(0);

    // تاگل یک ستون
    component.toggleColumn('name');
    expect(component.customColumns.has('name')).toBe(true);
    expect(component.customColumns.size).toBe(1);

    // دکمه همه (select all)
    component.selectAllColumns();
    expect(component.customColumns.size).toBe(sampleColumns.length);
  });

  it('5. should show include_lines checkbox when showLines is true and hide when false', () => {
    fixture.componentRef.setInput('isOpen', true);
    fixture.componentRef.setInput('showLines', false);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('برگهٔ ردیف‌ها');

    fixture.componentRef.setInput('showLines', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('برگهٔ ردیف‌ها');
  });

  it('6. should emit exportRequested with chosen options on submit', () => {
    fixture.componentRef.setInput('isOpen', true);
    component.resetState();
    fixture.detectChanges();

    let emittedPayload: ExportRequestPayload | null = null;
    component.exportRequested.subscribe((p) => (emittedPayload = p));

    component.dataScope = 'all';
    component.columnScope = 'all';
    component.showLines = true;
    component.includeLines = true;

    component.submit();

    expect(emittedPayload).toBeTruthy();
    expect(emittedPayload!.data_scope).toBe('all');
    expect(emittedPayload!.columns_scope).toBe('all');
    expect(emittedPayload!.columns_list).toEqual(['code', 'name', 'qty', 'price']);
    expect(emittedPayload!.include_lines).toBe(true);
    expect(emittedPayload!.file_format).toBe('xlsx');
  });

  it('7. should emit closed event when close or cancel button is triggered', () => {
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();

    let closedCount = 0;
    component.closed.subscribe(() => closedCount++);

    component.close();
    expect(closedCount).toBe(1);

    component.onEscape();
    expect(closedCount).toBe(2);
  });

  it('8. should resolve visible columns properly when columns_scope is visible', () => {
    fixture.componentRef.setInput('isOpen', true);
    component.columnScope = 'visible';
    component.visibleColumnKeys = ['col_name', 'col_price'];

    const resolved = component.resolveColumnsList();
    expect(resolved).toEqual(['name', 'price']);
  });

  it('9. should verify ExportDialogService buildParams and error handling', () => {
    const service = TestBed.inject(ExportDialogService);

    const payload: ExportRequestPayload = {
      data_scope: 'selected',
      columns_scope: 'custom',
      columns_list: ['code', 'name'],
      selected_ids: [10, 20],
      include_lines: false,
      file_format: 'xlsx',
    };

    const params = service.buildParams(payload, { extra: 'val' });
    expect(params['data_scope']).toBe('selected');
    expect(params['columns_scope']).toBe('custom');
    expect(params['columns']).toBe('code,name');
    expect(params['ids']).toBe('10,20');
    expect(params['lines']).toBe('0');
    expect(params['file_format']).toBe('xlsx');
    expect(params['format']).toBe('xlsx');
    expect(params['extra']).toBe('val');

    // تست خطا با سرور غیرقابل دسترس (offline / 0 status)
    service.handleExportError({ status: 0 });
    expect(mockToast.error).toHaveBeenCalledWith('اتصال به سرور برقرار نیست؛ خروجی اکسل فقط آنلاین ممکن است.');
  });

  it('10. should default to xlsx file format in radio options and payload', () => {
    fixture.componentRef.setInput('isOpen', true);
    component.resetState();
    fixture.detectChanges();

    const formatRadios: HTMLInputElement[] = Array.from(
      fixture.nativeElement.querySelectorAll('input[name="exportFileFormat"]')
    );
    expect(formatRadios.length).toBe(2);
    const checkedRadio = formatRadios.find((r) => r.checked);
    expect(checkedRadio?.value).toBe('xlsx');
    expect(component.fileFormat).toBe('xlsx');

    let emittedPayload: ExportRequestPayload | null = null;
    component.exportRequested.subscribe((p) => (emittedPayload = p));
    component.submit();

    expect(emittedPayload).toBeTruthy();
    expect(emittedPayload!.file_format).toBe('xlsx');
  });

  it('11. should emit file_format csv when CSV radio option is selected', () => {
    fixture.componentRef.setInput('isOpen', true);
    component.resetState();
    fixture.detectChanges();

    const csvRadio: HTMLInputElement = fixture.nativeElement.querySelector(
      'input[name="exportFileFormat"][value="csv"]'
    );
    csvRadio.click();
    csvRadio.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(component.fileFormat).toBe('csv');
    const submitBtn = fixture.nativeElement.querySelector('button[type="button"].bg-emerald-600');
    expect(submitBtn.textContent).toContain('دریافت CSV');

    let emittedPayload: ExportRequestPayload | null = null;
    component.exportRequested.subscribe((p) => (emittedPayload = p));
    component.submit();

    expect(emittedPayload).toBeTruthy();
    expect(emittedPayload!.file_format).toBe('csv');
  });
});
