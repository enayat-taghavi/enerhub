// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { EnergyTargetsPage } from './targets-page';
import { EnergyApiService, TargetExportJob, TargetRow } from '../../api/energy-api.service';
import { PermissionService } from '../../../../core/services/permission.service';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { FileOutputService } from '../../../../core/platform/file-output';


const row = (o: Partial<TargetRow>): TargetRow => ({
  id: 1, keyno: '5100000001', name: 'مشترک یک', contract: 'residential', contract_display: 'طرح بهینه‌سازی ۱۵۰ هزار مشترک',
  region_code: 501, region_name: 'شیراز', usage_code: 40, usage_type: 'خانگی', area_kind: 'urban',
  area_kind_display: 'شهری', last_reading: '2026-05-18', registration: 'covered', ...o,
});
const job = (o: Partial<TargetExportJob>): TargetExportJob => ({
  id: 7, status: 'pending', status_display: 'در صف', progress: 0, total_rows: 2, rows_written: 0, file_size: 0,
  error_message: '', created_at: new Date().toISOString(), finished_at: null, file_available: false, ...o,
});

describe('EnergyTargetsPage (target subscriber list)', () => {
  let fixture: ComponentFixture<EnergyTargetsPage>;
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let toast: Record<string, ReturnType<typeof vi.fn>>;
  let canExport: boolean;
  let saveBlob: ReturnType<typeof vi.fn<(blob: Blob, name: string) => Promise<void>>>;

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const render = async () => {
    fixture = TestBed.createComponent(EnergyTargetsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const lastFilters = () => api['listTargets'].mock.calls.at(-1);

  beforeEach(() => {
    canExport = true;
    saveBlob = vi.fn<(blob: Blob, name: string) => Promise<void>>().mockResolvedValue(undefined);
    api = {
      listTargets: vi.fn().mockReturnValue(of({
        count: 2, next: null, previous: null,
        results: [row({}), row({ id: 2, keyno: '5100000002', name: 'مشترک دو', registration: 'none' })],
      })),
      targetOptions: vi.fn().mockReturnValue(of({
        regions: [{ code: 501, name: 'شیراز', count: 2 }], usages: [{ code: 40, name: 'خانگی', count: 2 }],
      })),
      startTargetExport: vi.fn().mockReturnValue(of(job({}))),
      getTargetExport: vi.fn().mockReturnValue(of(job({ status: 'done', status_display: 'آماده', progress: 100,
        rows_written: 2, file_available: true }))),
      downloadTargetExport: vi.fn().mockReturnValue(of(new Blob(['x']))),
    };
    toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    TestBed.configureTestingModule({
      imports: [EnergyTargetsPage],
      providers: [
        provideRouter([]),
        { provide: EnergyApiService, useValue: api },
        { provide: ToastService, useValue: toast },
        { provide: PermissionService, useValue: { can: () => canExport } },
        { provide: FileOutputService, useValue: { saveBlob: (blob: Blob, name: string) => saveBlob(blob, name) } },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1. loads page 1 without filters, shows rows, status and the filter options', async () => {
    await render();
    expect(api['listTargets']).toHaveBeenCalledWith(1, 20,
      { contract: '', region: '', usage: '', area: '', search: '', registration: '' });
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('مشترک یک');
    expect(text).toContain('تحت پوشش');
    expect(text).toContain('ثبت‌نشده');
    expect(q('targets-region')?.textContent).toContain('شیراز');
  });

  it('2. a registration tab and a select filter reload from page 1 with the filter', async () => {
    await render();
    const cmp = fixture.componentInstance;
    cmp.page.set(3);
    cmp.onTab('covered');
    expect(lastFilters()?.[0]).toBe(1);
    expect(lastFilters()?.[2]).toMatchObject({ registration: 'covered' });
    cmp.filters.region = '501';
    cmp.reload();
    expect(lastFilters()?.[2]).toMatchObject({ region: '501', registration: 'covered' });
    cmp.clearFilters();
    expect(lastFilters()?.[2]).toMatchObject({ region: '', registration: '', search: '' });
  });

  it('3. search waits for typing to stop', async () => {
    vi.useFakeTimers();
    await render();
    const cmp = fixture.componentInstance;
    cmp.onSearchInput('51');
    cmp.onSearchInput('5100');
    expect(api['listTargets']).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(400);
    expect(api['listTargets']).toHaveBeenCalledTimes(2);
    expect(lastFilters()?.[2]).toMatchObject({ search: '5100' });
  });

  it('4. export starts a server job with the filters, polls it and downloads the ready file', async () => {
    vi.useFakeTimers();
    await render();
    const cmp = fixture.componentInstance;
    cmp.onTab('none');
    cmp.startExport();
    expect(api['startTargetExport']).toHaveBeenCalledWith(expect.objectContaining({ registration: 'none' }));
    fixture.detectChanges();
    expect(q('targets-export-job')?.textContent).toContain('در صف');
    vi.advanceTimersByTime(2000);
    fixture.detectChanges();
    expect(api['getTargetExport']).toHaveBeenCalledWith(7);
    expect(api['downloadTargetExport']).toHaveBeenCalledWith(7);
    expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'energy_targets_7.xlsx');
    expect(cmp.exporting()).toBe(false);
    expect(q('targets-export-download')).not.toBeNull();
  });

  it('5. a failed or refused export shows the reason', async () => {
    vi.useFakeTimers();
    await render();
    const cmp = fixture.componentInstance;
    api['startTargetExport'].mockReturnValueOnce(throwError(() => new HttpErrorResponse({
      status: 409, error: { detail: 'خروجی قبلی شما هنوز در حال ساخت است.', code: 'EXPORT_IN_PROGRESS' } })));
    cmp.startExport();
    expect(toast['error']).toHaveBeenCalledWith('خروجی قبلی شما هنوز در حال ساخت است.');
    api['getTargetExport'].mockReturnValue(of(job({ status: 'failed', status_display: 'ناموفق', error_message: 'خطا' })));
    cmp.startExport();
    vi.advanceTimersByTime(2000);
    expect(toast['error']).toHaveBeenCalledWith('خطا');
    expect(api['downloadTargetExport']).not.toHaveBeenCalled();
  });

  it('6. without the export permission there is no export button; a row opens its page', async () => {
    canExport = false;
    await render();
    expect(q('targets-export')).toBeNull();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fixture.componentInstance.open(row({ id: 9 }));
    expect(navigate).toHaveBeenCalledWith(['/app/energy/targets', 9]);
  });

  it('7. export polling stops on a 4xx answer and retries only on network or server errors', async () => {
    vi.useFakeTimers();
    await render();
    const cmp = fixture.componentInstance;
    api['getTargetExport'].mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 503 })))
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404, error: { detail: 'نیست' } })));
    cmp.startExport();
    vi.advanceTimersByTime(2000);
    expect(cmp.exporting()).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(cmp.exporting()).toBe(false);
    expect(toast['error']).toHaveBeenCalledWith('نیست');
    vi.advanceTimersByTime(10000);
    expect(api['getTargetExport']).toHaveBeenCalledTimes(2);
  });

  it('8. clearing filters also empties the search box', async () => {
    await render();
    const box = q('targets-search') as HTMLInputElement;
    box.value = '5100';
    fixture.componentInstance.clearFilters();
    expect(box.value).toBe('');
  });
});
