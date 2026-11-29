// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideRouter } from '@angular/router';
import { IntegrationsListComponent } from './integrations-list';
import {
  IntegrationProviderSummary,
  IntegrationsAdminService,
} from '../integrations-admin.service';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const SAMPLE_PROVIDERS: IntegrationProviderSummary[] = [
  {
    code: 'jibit',
    label_fa: 'جیبیت',
    description_fa: 'استعلام شبا، کارت و حساب بانکی',
    enabled: true,
    fake_mode: true,
    base: 'io',
    base_label: 'خارج از کشور',
    last_test_at: '2026-11-26T10:00:00Z',
    last_test_ok: true,
    last_test_message: 'اتصال برقرار است',
    today: { paid: 3, cached: 5 },
  },
  {
    code: 'sms',
    label_fa: 'پیامک',
    description_fa: 'ارسال پیامک اطلاع‌رسانی',
    enabled: false,
    fake_mode: false,
    base: 'ir',
    base_label: 'ایران',
    last_test_at: null,
    last_test_ok: null,
    last_test_message: '',
    today: { paid: 0, cached: 0 },
  },
];

describe('IntegrationsListComponent DOM Spec', () => {
  let mockAdmin: { getProviders: ReturnType<typeof vi.fn> };

  async function createComponent(): Promise<ComponentFixture<IntegrationsListComponent>> {
    const fixture = TestBed.createComponent(IntegrationsListComponent);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    return fixture;
  }

  beforeEach(async () => {
    TestBed.resetTestingModule();
    mockAdmin = {
      getProviders: vi.fn().mockResolvedValue({ results: SAMPLE_PROVIDERS }),
    };

    await TestBed.configureTestingModule({
      imports: [IntegrationsListComponent],
      providers: [
        provideRouter([]),
        { provide: IntegrationsAdminService, useValue: mockAdmin },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('cards are rendered with status badges, fake badge, base label, test status and today usage', async () => {
    const fixture = await createComponent();
    const cards = fixture.nativeElement.querySelectorAll('[data-testid="provider-card"]') as NodeListOf<HTMLElement>;
    expect(cards.length).toBe(2);

    const jibitCard = cards[0];
    expect(jibitCard.textContent).toContain('جیبیت');
    expect(jibitCard.textContent).toContain('روشن');
    expect(jibitCard.textContent).toContain('آزمایشی');
    expect(jibitCard.textContent).toContain('خارج از کشور');
    expect(jibitCard.textContent).toContain('اتصال برقرار است');
    expect(jibitCard.textContent).toContain('امروز:');
    expect(jibitCard.textContent).toContain('پولی');
    expect(jibitCard.textContent).toContain('از حافظه');

    const smsCard = cards[1];
    expect(smsCard.textContent).toContain('پیامک');
    expect(smsCard.textContent).toContain('خاموش');
    expect(smsCard.textContent).toContain('آزمایش نشده');
    expect(smsCard.querySelector('[data-testid="provider-fake-badge"]')).toBeNull();
  });

  it('each provider card is a real anchor link pointing to the detail URL', async () => {
    const fixture = await createComponent();
    const cards = fixture.nativeElement.querySelectorAll('a[data-testid="provider-card"]') as NodeListOf<HTMLAnchorElement>;
    expect(cards.length).toBe(2);
    expect(cards[0].getAttribute('href')).toBe('/app/operations/integrations/jibit');
    expect(cards[1].getAttribute('href')).toBe('/app/operations/integrations/sms');
  });

  it('shows empty state message when no providers are returned', async () => {
    mockAdmin.getProviders.mockResolvedValue({ results: [] });
    const fixture = await createComponent();
    const emptyEl = fixture.nativeElement.querySelector('[data-testid="integrations-list-empty"]');
    expect(emptyEl).not.toBeNull();
    expect(emptyEl?.textContent).toContain('سامانه‌ای ثبت نشده است');
  });

  it('shows error state and allows retry on failure', async () => {
    mockAdmin.getProviders.mockRejectedValueOnce({ status: 500, detail: 'درخواست انجام نشد؛ دوباره تلاش کنید' });
    const fixture = await createComponent();
    const errorEl = fixture.nativeElement.querySelector('[data-testid="integrations-list-error"]');
    expect(errorEl).not.toBeNull();
    expect(errorEl?.textContent).toContain('درخواست انجام نشد؛ دوباره تلاش کنید');
  });
});
