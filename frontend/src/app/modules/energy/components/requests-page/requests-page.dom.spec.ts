// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { EnergyRequestsPage } from './requests-page';
import { EnergyApiService, EnrollmentRequest } from '../../api/energy-api.service';
import { PermissionService } from '../../../../core/services/permission.service';
import { ToastService } from '../../../../shared/components/toast/toast.component';

const row = (o: Partial<EnrollmentRequest>): EnrollmentRequest => ({
  id: 1, keyno: '7123456789', province: 'فارس', name: 'مشترک یک', city_name: 'شیراز', address: '', usage_type: '',
  mobile: '', status: 'pending', status_display: 'در انتظار تأیید', channel: 'staff', requested_at: new Date().toISOString(),
  expires_at: null, verified_at: null, remaining_attempts: 5, resend_count: 0, last_sent_at: new Date().toISOString(),
  next_resend_at: null, last_error_code: '', created_by_name: 'کارمند', ...o,
});

describe('EnergyRequestsPage (enrolment requests list)', () => {
  let fixture: ComponentFixture<EnergyRequestsPage>;
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let toast: Record<string, ReturnType<typeof vi.fn>>;
  let canRegister: boolean;

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const render = async () => {
    fixture = TestBed.createComponent(EnergyRequestsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    canRegister = true;
    api = {
      listEnrollments: vi.fn().mockReturnValue(of({
        count: 2, next: null, previous: null,
        results: [row({ id: 1 }), row({ id: 2, status: 'verified', status_display: 'تأییدشده', name: 'مشترک دو' })],
      })),
      syncStatuses: vi.fn().mockReturnValue(of({ changed: 1 })),
    };
    toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    TestBed.configureTestingModule({
      imports: [EnergyRequestsPage],
      providers: [
        provideRouter([]),
        { provide: EnergyApiService, useValue: api },
        { provide: ToastService, useValue: toast },
        { provide: PermissionService, useValue: { can: () => canRegister } },
      ],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('1. the first load asks page 1 of all statuses and shows the rows', async () => {
    await render();
    expect(api['listEnrollments']).toHaveBeenCalledWith({ page: 1, page_size: 20, status: '', search: '' });
    expect(fixture.nativeElement.textContent).toContain('مشترک یک');
    expect(fixture.nativeElement.textContent).toContain('مشترک دو');
  });

  it('2. a status tab and a search reload from page 1 with the filter', async () => {
    await render();
    const page = fixture.componentInstance;
    page.onPage({ page: 3, pageSize: 20 });
    page.onTab('pending');
    expect(api['listEnrollments']).toHaveBeenLastCalledWith({ page: 1, page_size: 20, status: 'pending', search: '' });
    page.onSearch('  ۷۱۲ ');
    expect(api['listEnrollments']).toHaveBeenLastCalledWith({ page: 1, page_size: 20, status: 'pending', search: '۷۱۲' });
  });

  it('2b. typing in the page search reloads once after a pause, with the warehouse table search hidden', async () => {
    vi.useFakeTimers();
    try {
      await render();
      const input = q('requests-search') as HTMLInputElement;
      for (const v of ['7', '71', '712']) {
        input.value = v;
        input.dispatchEvent(new Event('input'));
      }
      expect(api['listEnrollments']).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(400);
      expect(api['listEnrollments']).toHaveBeenCalledTimes(2);
      expect(api['listEnrollments']).toHaveBeenLastCalledWith({ page: 1, page_size: 20, status: '', search: '712' });
      expect(fixture.nativeElement.textContent).not.toContain('PO');
    } finally {
      vi.useRealTimers();
    }
  });

  it('3. updating from Karvar reports the change count and reloads the list', async () => {
    await render();
    (q('requests-sync') as HTMLButtonElement).click();
    expect(api['syncStatuses']).toHaveBeenCalled();
    expect(toast['success']).toHaveBeenCalled();
    expect(api['listEnrollments']).toHaveBeenCalledTimes(2);
  });

  it('4. continuing a pending row opens the enrolment page for that request', async () => {
    await render();
    const nav = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fixture.componentInstance.openEnroll(row({ id: 9 }));
    expect(nav).toHaveBeenCalledWith(['/app/energy/enroll'], { queryParams: { request: 9 } });
  });

  it('5. without the register permission there is no sync or new-enrolment action', async () => {
    canRegister = false;
    await render();
    expect(q('requests-sync')).toBeNull();
    expect(q('requests-new')).toBeNull();
    expect(q('requests-refresh')).not.toBeNull();
  });

  it('6. a failed load keeps the error for the table and marks offline', async () => {
    api['listEnrollments'].mockReturnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    await render();
    expect(fixture.componentInstance.offline()).toBe(true);
    expect(fixture.componentInstance.error()).toContain('سرور در دسترس نیست');
  });
});
