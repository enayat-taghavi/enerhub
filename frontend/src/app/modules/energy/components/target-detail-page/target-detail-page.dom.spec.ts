// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { EnergyTargetDetailPage, consumptionYears } from './target-detail-page';
import { EnergyApiService, TargetDetail } from '../../api/energy-api.service';

const detail = (o: Partial<TargetDetail>): TargetDetail => ({
  id: 4, keyno: '5100000004', name: 'مشترک چهار', contract: 'residential', contract_display: 'طرح ۱۵۰ هزار مشترک',
  region_code: 501, region_name: 'شیراز', usage_code: 40, usage_type: 'خانگی', area_kind: 'urban',
  area_kind_display: 'شهری', last_reading: '2026-05-18', registration: 'pending', mobile: '09171234567',
  village: '', read_frequency: 'C', address: 'شیراز کوچه یک', unit_count: 2, meter_capacity: 10, max_hourly: '4.500',
  activity_type: 'خانگی', floor_area: 200, support_org: '', gas_status: 1, bill_id: '1000001', zone: 1,
  consumption_start: '2015-10-07', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  consumptions: [
    { year: 1405, month: 2, volume_m3: '20.500' }, { year: 1404, month: 12, volume_m3: '0.000' },
    { year: 1405, month: 1, volume_m3: '10.000' },
  ],
  requests: [{ id: 3, status: 'pending', status_display: 'در انتظار تأیید', channel: 'staff',
    requested_at: new Date().toISOString(), verified_at: null }],
  ...o,
});

describe('EnergyTargetDetailPage (target subscriber page)', () => {
  let fixture: ComponentFixture<EnergyTargetDetailPage>;
  let api: Record<string, ReturnType<typeof vi.fn>>;

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const render = async (id = '4') => {
    TestBed.overrideProvider(ActivatedRoute, { useValue: { snapshot: { paramMap: convertToParamMap({ id }) } } });
    fixture = TestBed.createComponent(EnergyTargetDetailPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    api = { getTarget: vi.fn().mockReturnValue(of(detail({}))) };
    TestBed.configureTestingModule({
      imports: [EnergyTargetDetailPage],
      providers: [provideRouter([]), { provide: EnergyApiService, useValue: api }],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('1. consumption rows become a year × month grid with unread months empty', () => {
    const years = consumptionYears(detail({}).consumptions);
    expect(years.map(y => y.year)).toEqual([1404, 1405]);
    expect(years[1].months.slice(0, 3)).toEqual([10, 20.5, null]);
    expect(years[1].total).toBe(30.5);
    expect(years[0].months[11]).toBe(0);
  });

  it('2. shows the subscriber, the consumption table and the requests', async () => {
    await render();
    expect(api['getTarget']).toHaveBeenCalledWith(4);
    expect(q('target-info')?.textContent).toContain('09171234567');
    expect(q('target-info')?.textContent).toContain('درخواست در جریان');
    const table = q('target-consumption-table');
    expect(table?.querySelectorAll('tbody tr').length).toBe(2);
    expect(table?.textContent).toContain('۲۰٫۵');
    expect(q('target-chart')?.getAttribute('aria-hidden')).toBe('true');
    expect(q('target-requests')?.textContent).toContain('در انتظار تأیید');
  });

  it('3. a subscriber of another company (404) or a bad address shows a clear message', async () => {
    api['getTarget'].mockReturnValue(throwError(() => new HttpErrorResponse({ status: 404, error: { detail: 'x' } })));
    await render();
    expect(q('target-error')?.textContent).toContain('در فهرست هدف شرکت شما نیست');
  });

  it('4. a non-numeric id does not call the server', async () => {
    await render('abc');
    expect(api['getTarget']).not.toHaveBeenCalled();
    expect(q('target-error')?.textContent).toContain('نشانی این صفحه درست نیست');
  });

  it('5. a failed refresh keeps the loaded subscriber with a stale notice', async () => {
    await render();
    api['getTarget'].mockReturnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    fixture.componentInstance.load();
    fixture.detectChanges();
    expect(q('target-info')).not.toBeNull();
    expect(q('target-stale')).not.toBeNull();
    expect(q('target-error')).toBeNull();
  });
});
