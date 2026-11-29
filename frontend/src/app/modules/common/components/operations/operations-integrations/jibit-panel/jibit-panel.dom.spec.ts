// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { JibitPanelComponent } from './jibit-panel';
import {
  IntegrationsAdminService,
  JibitUsageResponse,
} from '../integrations-admin.service';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const SAMPLE_USAGE: JibitUsageResponse = {
  balances: [
    { type: 'WLT', currency: 'IRR', amount: 2500000 },
    { type: 'WAW', currency: 'IRR', amount: 10000000 },
  ],
  balance_labels: { WLT: 'کیف پول', WAW: 'WAW' },
  today: {
    paid: 4,
    cached: 9,
    by_company: [
      { company_id: 1, company_name: 'شرکت آلفا', paid: 4, cached: 9, price_rials: 24000 },
    ],
    by_kind: [
      { kind: 'iban', paid: 2, cached: 6, price_rials: 8000 },
      { kind: 'card', paid: 2, cached: 3, price_rials: 16000 },
    ],
  },
  jibit_daily: {
    services: [
      { service: 'IBAN_INQUIRY', persian_name: 'استعلام شبا', count: 2 },
      { service: 'CARD_TO_IBAN', persian_name: 'تبدیل کارت به شبا', count: 2 },
    ],
  },
  fake_mode: false,
};

describe('JibitPanelComponent DOM Spec', () => {
  let mockAdmin: { getUsage: ReturnType<typeof vi.fn> };

  async function createComponent(): Promise<ComponentFixture<JibitPanelComponent>> {
    const fixture = TestBed.createComponent(JibitPanelComponent);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    return fixture;
  }

  beforeEach(async () => {
    TestBed.resetTestingModule();
    mockAdmin = {
      getUsage: vi.fn().mockResolvedValue(SAMPLE_USAGE),
    };

    await TestBed.configureTestingModule({
      imports: [JibitPanelComponent],
      providers: [{ provide: IntegrationsAdminService, useValue: mockAdmin }],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders balances, today breakdown by company and kind, and jibit daily report', async () => {
    const fixture = await createComponent();
    const text = fixture.nativeElement.textContent || '';

    expect(mockAdmin.getUsage).toHaveBeenCalledWith('jibit');
    expect(text).toContain('مانده‌ها');
    expect(text).toContain('کیف پول');
    expect(text).toContain('WAW');
    expect(text).toContain('ریال');
    expect(text).toContain('مصرف امروز');
    expect(text).toContain('به تفکیک شرکت');
    expect(text).toContain('شرکت آلفا');
    expect(text).toContain('به تفکیک نوع');
    expect(text).toContain('شبا');
    expect(text).toContain('کارت');
    expect(text).toContain('گزارش روزانهٔ جیبیت');
    expect(text).toContain('تبدیل کارت به شبا');
    expect(fixture.nativeElement.querySelector('[data-testid="jibit-fake-note"]')).toBeNull();
  });

  it('renders fake mode note, balances_error, and jibit_daily.error when present', async () => {
    mockAdmin.getUsage.mockResolvedValue({
      ...SAMPLE_USAGE,
      balances: [],
      balances_error: 'خطا در دریافت مانده',
      jibit_daily: { services: [], error: 'گزارش روزانه در دسترس نیست' },
      fake_mode: true,
    });

    const fixture = await createComponent();
    expect(fixture.nativeElement.querySelector('[data-testid="jibit-fake-note"]')?.textContent).toContain('پاسخ آزمایشی');
    expect(fixture.nativeElement.querySelector('[data-testid="jibit-balances-error"]')?.textContent).toContain('خطا در دریافت مانده');
    expect(fixture.nativeElement.querySelector('[data-testid="jibit-daily-error"]')?.textContent).toContain('گزارش روزانه در دسترس نیست');
  });

  it('refreshes usage when clicking تازه کردن button', async () => {
    const fixture = await createComponent();
    expect(mockAdmin.getUsage).toHaveBeenCalledTimes(1);

    const refreshBtn = fixture.nativeElement.querySelector('[data-testid="jibit-refresh-btn"]') as HTMLButtonElement;
    expect(refreshBtn).not.toBeNull();
    expect(refreshBtn.textContent).toContain('تازه کردن');

    refreshBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(mockAdmin.getUsage).toHaveBeenCalledTimes(2);
  });
});
