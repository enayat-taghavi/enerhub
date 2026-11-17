// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { EnergyCoveragePage } from './coverage-page';
import { Coverage, EnergyApiService } from '../../api/energy-api.service';

const coverage = (o: Partial<Coverage>): Coverage => ({
  until: null,
  total: { targets: 6, covered: 3, percent: 50 },
  contracts: [
    { contract: 'residential', label: 'طرح بهینه‌سازی ۱۵۰ هزار مشترک', targets: 4, covered: 2, percent: 50 },
    { contract: 'greenhouse', label: 'گلخانه و صنایع کوچک', targets: 2, covered: 1, percent: 50 },
  ],
  regions: [{ code: 501, name: 'ناحیه یک', targets: 3, covered: 3, percent: 100 },
    { code: 502, name: '', targets: 3, covered: 0, percent: 0 }],
  usages: [{ code: 40, name: 'خانگی', targets: 6, covered: 3, percent: 50 }],
  registered_outside: 1,
  ...o,
});

describe('EnergyCoveragePage (contract indicator 1)', () => {
  let fixture: ComponentFixture<EnergyCoveragePage>;
  let api: Record<string, ReturnType<typeof vi.fn>>;

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const render = async () => {
    fixture = TestBed.createComponent(EnergyCoveragePage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    api = { coverage: vi.fn().mockReturnValue(of(coverage({}))) };
    TestBed.configureTestingModule({
      imports: [EnergyCoveragePage],
      providers: [provideRouter([]), { provide: EnergyApiService, useValue: api }],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('1. shows the company, per-contract and outside-list figures', async () => {
    await render();
    expect(api['coverage']).toHaveBeenCalledWith(null);
    expect(q('coverage-total')?.textContent).toContain('۵۰٪');
    expect(q('coverage-kpis')?.textContent).toContain('گلخانه و صنایع کوچک');
    expect(q('coverage-outside')?.textContent).toContain('۱');
    expect(q('coverage-regions')?.querySelectorAll('tbody tr').length).toBe(2);
    expect(q('coverage-regions')?.textContent).toContain('کد ۵۰۲');
    expect(q('coverage-usages')?.textContent).toContain('خانگی');
  });

  it('2. the until date reloads the indicator for that date; clearing goes back to today', async () => {
    await render();
    fixture.componentInstance.onUntil('2026-03-20');
    expect(api['coverage']).toHaveBeenLastCalledWith('2026-03-20');
    fixture.componentInstance.onUntil(null);
    expect(api['coverage']).toHaveBeenLastCalledWith(null);
  });

  it('3. an empty target list explains what to do', async () => {
    api['coverage'].mockReturnValue(of(coverage({ total: { targets: 0, covered: 0, percent: null }, regions: [], usages: [] })));
    await render();
    expect(q('coverage-empty')?.textContent).toContain('ورود فهرست هدف');
    expect(q('coverage-kpis')).toBeNull();
  });

  it('4. the same date does not reload, and a failed reload keeps the last figures', async () => {
    await render();
    const cmp = fixture.componentInstance;
    cmp.onUntil(null);
    expect(api['coverage']).toHaveBeenCalledTimes(1);
    api['coverage'].mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500 })));
    cmp.onUntil('2026-03-20');
    fixture.detectChanges();
    expect(q('coverage-total')?.textContent).toContain('۵۰٪');
    expect(q('coverage-stale')).not.toBeNull();
  });
});
