// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { EnergyTargetImportPage } from './target-import-page';
import { EnergyApiService, TargetImportBatch } from '../../api/energy-api.service';
import { ToastService } from '../../../../shared/components/toast/toast.component';

const batch = (o: Partial<TargetImportBatch>): TargetImportBatch => ({
  id: 1, contract: 'residential', contract_display: 'طرح بهینه‌سازی ۱۵۰ هزار مشترک', file_name: 'list.xlsx',
  file_size: 1024, status: 'done', status_display: 'انجام شد', progress: 100, attempts: 1, rows_total: 10,
  rows_ok: 9, rows_error: 1, warnings_count: 0, targets_created: 9, targets_updated: 0, targets_unchanged: 0,
  consumption_created: 90, consumption_updated: 0, consumption_unchanged: 0, unknown_columns: [], error_message: '',
  created_by_name: 'کارمند', created_at: new Date().toISOString(), started_at: null, finished_at: null, ...o,
});

describe('EnergyTargetImportPage (target list import)', () => {
  let fixture: ComponentFixture<EnergyTargetImportPage>;
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let toast: Record<string, ReturnType<typeof vi.fn>>;

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const render = async () => {
    fixture = TestBed.createComponent(EnergyTargetImportPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  // مثل سرور: active دسته‌ی در جریان شرکت است، جدا از ردیف‌های صفحه
  const page = (results: TargetImportBatch[], active?: TargetImportBatch | null) => of({
    count: results.length, next: null, previous: null, results,
    active: active !== undefined ? active : results.find(r => r.status === 'pending' || r.status === 'running') ?? null,
  });

  beforeEach(() => {
    api = {
      listTargetImports: vi.fn().mockReturnValue(page([batch({})])),
      getTargetImport: vi.fn().mockReturnValue(of({
        ...batch({}), errors: [{ row: 7, keyno: '5100000001', level: 'error', message: 'این شماره اشتراک در همین فایل تکراری است.' }],
      })),
      uploadTargets: vi.fn().mockReturnValue(of(batch({ id: 2, status: 'pending', status_display: 'در صف', progress: 0 }))),
    };
    toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    TestBed.configureTestingModule({
      imports: [EnergyTargetImportPage],
      providers: [
        provideRouter([]),
        { provide: EnergyApiService, useValue: api },
        { provide: ToastService, useValue: toast },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1. loads the history and shows the batch', async () => {
    await render();
    expect(api['listTargetImports']).toHaveBeenCalledWith(1, 10);
    expect(fixture.nativeElement.textContent).toContain('list.xlsx');
    expect(q('import-active')).toBeNull();
  });

  it('2. sending without a file shows the error next to the field and calls nothing', async () => {
    await render();
    fixture.componentInstance.upload();
    fixture.detectChanges();
    expect(q('import-file-error')?.textContent).toContain('فایل اکسل را انتخاب کنید');
    expect(api['uploadTargets']).not.toHaveBeenCalled();
  });

  it('3. sends the chosen contract and file, then reloads from page 1', async () => {
    await render();
    const cmp = fixture.componentInstance;
    const file = new File(['x'], 'targets.xlsx');
    cmp.contract = 'greenhouse';
    cmp.onFile(file);
    cmp.upload();
    expect(api['uploadTargets']).toHaveBeenCalledWith('greenhouse', file);
    expect(toast['success']).toHaveBeenCalled();
    expect(cmp.file()).toBeNull();
    // انتخابگر فایل از نو ساخته می‌شود تا همان فایل دوباره انتخاب‌شدنی باشد
    expect(cmp.fileInputKey()).toBe(1);
    expect(api['listTargetImports']).toHaveBeenCalledTimes(2);
  });

  it('4. a server field error stays next to the file field; a conflict shows a message', async () => {
    await render();
    const cmp = fixture.componentInstance;
    cmp.onFile(new File(['x'], 'targets.xlsx'));
    api['uploadTargets'].mockReturnValue(throwError(() => new HttpErrorResponse({
      status: 400, error: { file: ['ستون «اشتراک» در سرستون فایل پیدا نشد.'] } })));
    cmp.upload();
    fixture.detectChanges();
    expect(q('import-file-error')?.textContent).toContain('اشتراک');
    api['uploadTargets'].mockReturnValue(throwError(() => new HttpErrorResponse({
      status: 409, error: { detail: 'یک فایل دیگر در حال ورود است.', code: 'IMPORT_IN_PROGRESS' } })));
    cmp.upload();
    fixture.detectChanges();
    expect(q('import-upload-error')?.textContent).toContain('در حال ورود');
  });

  it('5. an active batch shows progress, disables sending and is polled until it ends', async () => {
    vi.useFakeTimers();
    api['listTargetImports'].mockReturnValue(page([batch({ status: 'running', status_display: 'در حال پردازش', progress: 40 })]));
    await render();
    expect(q('import-active')?.textContent).toContain('۴۰');
    expect((q('import-submit') as HTMLButtonElement).disabled).toBe(true);
    expect(q('import-submit-wait')).not.toBeNull();
    expect(q('import-live')?.textContent).toContain('list.xlsx');
    api['listTargetImports'].mockReturnValue(page([batch({})]));
    vi.advanceTimersByTime(3000);
    fixture.detectChanges();
    expect(api['listTargetImports']).toHaveBeenCalledTimes(2);
    expect(toast['success']).toHaveBeenCalledWith(expect.stringContaining('ورود فایل به پایان رسید'));
    expect(q('import-active')).toBeNull();
    vi.advanceTimersByTime(10000);
    expect(api['listTargetImports']).toHaveBeenCalledTimes(2);
  });

  it('6. details show counts and the row issues, and focus moves to them', async () => {
    await render();
    fixture.componentInstance.openDetail(batch({}));
    fixture.detectChanges();
    await new Promise(r => setTimeout(r));
    expect((document.activeElement as HTMLElement | null)?.id).toBe('import-detail-title');
    expect(api['getTargetImport']).toHaveBeenCalledWith(1);
    expect(q('import-issues')?.textContent).toContain('5100000001');
    expect(q('import-detail-counts')?.textContent).toContain('۹');
    fixture.componentInstance.closeDetail();
    fixture.detectChanges();
    expect(q('import-detail')).toBeNull();
  });

  it('7. a batch running while another history page is open still shows progress and is polled', async () => {
    vi.useFakeTimers();
    const running = batch({ id: 9, file_name: 'new.xlsx', status: 'running', status_display: 'در حال پردازش', progress: 20 });
    api['listTargetImports'].mockReturnValue(page([batch({})], running));
    await render();
    expect(q('import-active')?.textContent).toContain('new.xlsx');
    expect((q('import-submit') as HTMLButtonElement).disabled).toBe(true);
    api['listTargetImports'].mockReturnValue(page([batch({})], null));
    vi.advanceTimersByTime(3000);
    fixture.detectChanges();
    expect(api['listTargetImports']).toHaveBeenCalledTimes(2);
    expect(toast['success']).toHaveBeenCalled();
    expect(q('import-active')).toBeNull();
  });

  it('8. an older detail response does not overwrite a newer one', async () => {
    await render();
    const cmp = fixture.componentInstance;
    const first = new Subject<unknown>();
    api['getTargetImport'].mockReturnValueOnce(first).mockReturnValueOnce(of({ ...batch({ id: 2, file_name: 'b.xlsx' }), errors: [] }));
    cmp.openDetail(batch({ id: 1 }));
    cmp.openDetail(batch({ id: 2 }));
    first.next({ ...batch({ id: 1, file_name: 'a.xlsx' }), errors: [] });
    expect(cmp.detail()?.file_name).toBe('b.xlsx');
  });
});
