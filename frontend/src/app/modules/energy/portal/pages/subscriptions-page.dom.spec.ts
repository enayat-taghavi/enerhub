// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { PortalSubscriptionsPage } from './subscriptions-page';
import { PortalApiService, PortalRequest } from '../../api/portal-api.service';

const row = (o: Partial<PortalRequest> = {}): PortalRequest => ({
  id: 9, mine: true, keyno: '7123456789', name: '', city_name: '', status: 'pending', status_display: 'در انتظار تأیید',
  requested_at: new Date().toISOString(), expires_at: null, verified_at: null, remaining_attempts: 5, resends_left: 4,
  resend_in: 0, ...o,
});

describe('PortalSubscriptionsPage (my subscriptions)', () => {
  let fixture: ComponentFixture<PortalSubscriptionsPage>;
  let api: Record<string, ReturnType<typeof vi.fn>>;

  const q = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const all = (id: string) => Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${id}"]`)) as HTMLElement[];
  const render = async () => {
    fixture = TestBed.createComponent(PortalSubscriptionsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    api = { subscriptions: vi.fn() };
    TestBed.configureTestingModule({
      imports: [PortalSubscriptionsPage],
      providers: [provideRouter([]), { provide: PortalApiService, useValue: api }],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('1. own requests open their status page; staff-registered rows have no link', async () => {
    api['subscriptions'].mockReturnValue(of({ results: [
      row(),
      row({ id: null, mine: false, keyno: '7000000001', status: 'verified', status_display: 'تأییدشده', name: 'مشترک', city_name: 'شیراز', verified_at: new Date().toISOString() }),
    ] }));
    await render();
    const items = all('subs-item');
    expect(items.length).toBe(2);
    const link = items[0].querySelector('[data-testid="subs-open"]') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/requests/9');
    expect(link.textContent).toContain('وارد کردن کد');
    expect(items[1].querySelector('[data-testid="subs-open"]')).toBeNull();
    expect(items[1].textContent).toContain('کارشناس');
    expect(items[1].textContent).toContain('شیراز');
    expect(q('add-subscription')).not.toBeNull();
  });

  it('2. no subscriptions: guidance and the add button', async () => {
    api['subscriptions'].mockReturnValue(of({ results: [] }));
    await render();
    expect(q('subs-empty')?.textContent).toContain('قبض');
    expect(q('add-first')).not.toBeNull();
    expect(q('add-subscription')).toBeNull();
  });

  it('3. server unreachable: message and retry', async () => {
    api['subscriptions'].mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 530, error: '<html>' })))
      .mockReturnValueOnce(of({ results: [row()] }));
    await render();
    expect(q('subs-error')?.textContent).toContain('سرور در دسترس نیست');
    q('subs-retry')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api['subscriptions']).toHaveBeenCalledTimes(2);
    expect(all('subs-item').length).toBe(1);
  });
});
