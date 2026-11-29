// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Observable, of } from 'rxjs';
import { IntegrationDetailComponent } from './integration-detail';
import {
  IntegrationCallsResponse,
  IntegrationSettings,
  IntegrationsAdminService,
  JibitUsageResponse,
} from '../integrations-admin.service';
import { ConfirmDialogService } from '../../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../../../shared/components/toast/toast.component';
import { ActiveCompanyService } from '../../../../../../core/services/active-company.service';
import { NetworkStatusService } from '../../../../../../core/services/network-status.service';
import { clearAllTableViewStates } from '../../../../../../core/utils/table-view-memory';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function makeSettings(overrides: Partial<IntegrationSettings> = {}): IntegrationSettings {
  return {
    code: 'jibit',
    label_fa: 'جیبیت',
    description_fa: 'استعلام شبا، کارت و حساب بانکی',
    enabled: false,
    base: 'ir',
    base_labels: { ir: 'ایران', io: 'خارج از کشور' },
    default_bases: { ir: 'https://napi.jibit.ir/ide', io: 'https://napi.jibit.io/ide' },
    bases: {},
    fake_mode: false,
    daily_cap: 200,
    user_daily_cap: 50,
    secret_fields: [
      { name: 'api_key', label_fa: 'کلید API' },
      { name: 'secret_key', label_fa: 'کلید محرمانه' },
    ],
    secrets: { api_key: true, secret_key: false },
    last_test_at: null,
    last_test_ok: null,
    last_test_message: '',
    updated_at: '2026-11-26T09:30:00Z',
    updated_by_name: 'مدیر کل',
    ...overrides,
  };
}

const SAMPLE_USAGE: JibitUsageResponse = {
  balances: [{ type: 'WLT', currency: 'IRR', amount: 500000 }],
  balance_labels: { WLT: 'کیف پول', WAW: 'WAW' },
  today: { paid: 1, cached: 2, by_company: [], by_kind: [] },
  jibit_daily: { services: [] },
  fake_mode: false,
};

const SAMPLE_CALLS: IntegrationCallsResponse = {
  count: 1,
  results: [
    {
      id: 11,
      provider: 'jibit',
      company_id: 1,
      company_name: 'شرکت یک',
      user_id: 2,
      user_name: 'علی رضایی',
      kind: 'iban',
      value: 'IR12************1001',
      outcome: 'success',
      error_code: '',
      charged: true,
      price_rials: 4000,
      track_id: 'trk-abc-999',
      duration_ms: 320,
      origin: 'form',
      created_at: '2026-11-26T10:15:00Z',
    },
  ],
};

describe('IntegrationDetailComponent DOM Spec', () => {
  let mockAdmin: {
    getSettings: ReturnType<typeof vi.fn>;
    updateSettings: ReturnType<typeof vi.fn>;
    testConnection: ReturnType<typeof vi.fn>;
    getUsage: ReturnType<typeof vi.fn>;
    getCalls: ReturnType<typeof vi.fn>;
  };
  let mockConfirm: { open: ReturnType<typeof vi.fn> };
  let mockToast: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn>; warning: ReturnType<typeof vi.fn> };
  let mockActiveCompany: {
    availableCompanies: { id: number; name: string }[];
    availableCompanies$: Observable<{ id: number; name: string }[]>;
    loadAvailableCompanies: ReturnType<typeof vi.fn>;
  };

  async function flush(fixture: ComponentFixture<IntegrationDetailComponent>): Promise<void> {
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
    }
    fixture.detectChanges();
  }

  async function mountWithCode(code: string): Promise<ComponentFixture<IntegrationDetailComponent>> {
    await TestBed.configureTestingModule({
      imports: [IntegrationDetailComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ code })) } },
        { provide: IntegrationsAdminService, useValue: mockAdmin },
        { provide: ConfirmDialogService, useValue: mockConfirm },
        { provide: ToastService, useValue: mockToast },
        { provide: ActiveCompanyService, useValue: mockActiveCompany },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(IntegrationDetailComponent);
    fixture.detectChanges();
    await flush(fixture);
    return fixture;
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    clearAllTableViewStates();
    mockAdmin = {
      getSettings: vi.fn().mockImplementation(async (code: string) =>
        makeSettings({ code, label_fa: code === 'jibit' ? 'جیبیت' : 'سامانه دیگر' })
      ),
      updateSettings: vi.fn().mockImplementation(async (code: string, payload: any) =>
        makeSettings({
          code,
          enabled: payload.enabled ?? false,
          fake_mode: payload.fake_mode ?? false,
          daily_cap: payload.daily_cap ?? 200,
          user_daily_cap: payload.user_daily_cap ?? 50,
          secrets: {
            api_key: payload.secrets?.api_key === null ? false : true,
            secret_key: Boolean(payload.secrets?.secret_key),
          },
        })
      ),
      testConnection: vi.fn().mockResolvedValue({
        ok: true,
        message: 'اتصال برقرار است',
        last_test_at: '2026-11-26T10:20:00Z',
      }),
      getUsage: vi.fn().mockResolvedValue(SAMPLE_USAGE),
      getCalls: vi.fn().mockResolvedValue(SAMPLE_CALLS),
    };
    mockConfirm = { open: vi.fn().mockResolvedValue(true) };
    mockToast = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
    mockActiveCompany = {
      availableCompanies: [{ id: 1, name: 'شرکت یک' }],
      availableCompanies$: of([{ id: 1, name: 'شرکت یک' }]),
      loadAvailableCompanies: vi.fn().mockReturnValue(of({ companies: [{ id: 1, name: 'شرکت یک' }] })),
    };
  });

  afterEach(() => {
    clearAllTableViewStates();
    vi.restoreAllMocks();
  });

  it('1. secrets are never rendered; input is emptied after save and typed value is not in DOM', async () => {
    const fixture = await mountWithCode('jibit');
    const apiInput = fixture.nativeElement.querySelector('[data-secret-input="api_key"]') as HTMLInputElement;
    const secretInput = fixture.nativeElement.querySelector('[data-secret-input="secret_key"]') as HTMLInputElement;

    expect(apiInput.value).toBe('');
    expect(secretInput.value).toBe('');
    expect(apiInput.getAttribute('autocomplete')).toBe('new-password');
    expect(fixture.nativeElement.querySelector('[data-secret-state="api_key"]')?.textContent).toContain('ذخیره شده');
    expect(fixture.nativeElement.querySelector('[data-secret-state="secret_key"]')?.textContent).toContain('ثبت نشده');

    const typedSecret = 'MY-TOP-SECRET-KEY-98765';
    secretInput.value = typedSecret;
    secretInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(fixture.nativeElement.innerHTML).not.toContain(typedSecret);

    const saveBtn = fixture.nativeElement.querySelector('[data-testid="btn-save-settings"]') as HTMLButtonElement;
    saveBtn.click();
    await flush(fixture);

    expect(mockAdmin.updateSettings).toHaveBeenCalledWith('jibit', {
      secrets: { secret_key: typedSecret },
    });
    expect(secretInput.value).toBe('');
    expect(apiInput.value).toBe('');
    expect(fixture.nativeElement.innerHTML).not.toContain(typedSecret);
    expect(fixture.nativeElement.textContent).not.toContain(typedSecret);
    expect(fixture.nativeElement.querySelector('[data-testid="save-success"]')?.textContent).toContain('تنظیمات ذخیره شد');
  });

  it('2. save sends only changed fields', async () => {
    const fixture = await mountWithCode('jibit');

    const toggleBtn = fixture.nativeElement.querySelector('[data-testid="toggle-enabled"] button[role="switch"]') as HTMLButtonElement;
    toggleBtn.click();

    const dailyCapInput = fixture.nativeElement.querySelector('[data-testid="input-daily-cap"]') as HTMLInputElement;
    dailyCapInput.value = '350';
    dailyCapInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const saveBtn = fixture.nativeElement.querySelector('[data-testid="btn-save-settings"]') as HTMLButtonElement;
    saveBtn.click();
    await flush(fixture);

    expect(mockAdmin.updateSettings).toHaveBeenCalledTimes(1);
    expect(mockAdmin.updateSettings).toHaveBeenCalledWith('jibit', {
      enabled: true,
      daily_cap: 350,
    });
  });

  it('3. empty or whitespace-only secret input is not sent', async () => {
    const fixture = await mountWithCode('jibit');

    const apiInput = fixture.nativeElement.querySelector('[data-secret-input="api_key"]') as HTMLInputElement;
    apiInput.value = '   ';
    apiInput.dispatchEvent(new Event('input'));

    const fakeSwitch = fixture.nativeElement.querySelector('[data-testid="toggle-fake-mode"] button[role="switch"]') as HTMLButtonElement;
    fakeSwitch.click();
    fixture.detectChanges();

    const saveBtn = fixture.nativeElement.querySelector('[data-testid="btn-save-settings"]') as HTMLButtonElement;
    saveBtn.click();
    await flush(fixture);

    expect(mockAdmin.updateSettings).toHaveBeenCalledTimes(1);
    expect(mockAdmin.updateSettings).toHaveBeenCalledWith('jibit', { fake_mode: true });
  });

  it('4. clear secret button (پاک کردن) asks confirmation and sends null only when confirmed', async () => {
    const fixture = await mountWithCode('jibit');
    const clearBtn = fixture.nativeElement.querySelector('[data-clear-secret="api_key"]') as HTMLButtonElement;
    expect(clearBtn).not.toBeNull();
    expect(clearBtn.textContent).toContain('پاک کردن');

    mockConfirm.open.mockResolvedValueOnce(false);
    clearBtn.click();
    await flush(fixture);
    expect(mockAdmin.updateSettings).not.toHaveBeenCalled();

    mockConfirm.open.mockResolvedValueOnce(true);
    clearBtn.click();
    await flush(fixture);
    expect(mockConfirm.open).toHaveBeenCalledWith(expect.objectContaining({
      title: 'پاک کردن کلید',
      message: 'کلید ذخیره‌شده پاک شود؟',
    }));
    expect(mockAdmin.updateSettings).toHaveBeenCalledWith('jibit', {
      secrets: { api_key: null },
    });
  });

  it('5. reset base button (آدرس پیش‌فرض) sends an empty string for that key', async () => {
    mockAdmin.getSettings.mockResolvedValueOnce(
      makeSettings({ bases: { ir: 'https://custom.jibit.ir/ide' } })
    );
    const fixture = await mountWithCode('jibit');

    const irInput = fixture.nativeElement.querySelector('[data-base-input="ir"]') as HTMLInputElement;
    expect(irInput.value).toBe('https://custom.jibit.ir/ide');

    const resetBtn = fixture.nativeElement.querySelector('[data-reset-base="ir"]') as HTMLButtonElement;
    expect(resetBtn.textContent).toContain('آدرس پیش‌فرض');
    resetBtn.click();
    await flush(fixture);

    expect(mockAdmin.updateSettings).toHaveBeenCalledWith('jibit', { bases: { ir: '' } });
  });

  it('6. 400 error from save displays server detail message', async () => {
    mockAdmin.updateSettings.mockRejectedValueOnce({ status: 400, detail: 'آدرس جیبیت مجاز نیست' });
    const fixture = await mountWithCode('jibit');

    const baseInput = fixture.nativeElement.querySelector('[data-base-input="ir"]') as HTMLInputElement;
    baseInput.value = 'https://evil.example.com';
    baseInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const saveBtn = fixture.nativeElement.querySelector('[data-testid="btn-save-settings"]') as HTMLButtonElement;
    saveBtn.click();
    await flush(fixture);

    const errEl = fixture.nativeElement.querySelector('[data-testid="save-error"]');
    expect(errEl).not.toBeNull();
    expect(errEl?.textContent).toContain('آدرس جیبیت مجاز نیست');
  });

  it('7. test connection calls endpoint and shows message', async () => {
    const fixture = await mountWithCode('jibit');

    const testBtn = fixture.nativeElement.querySelector('[data-testid="btn-test-connection"]') as HTMLButtonElement;
    expect(testBtn.textContent).toContain('آزمایش اتصال');
    testBtn.click();
    await flush(fixture);

    expect(mockAdmin.testConnection).toHaveBeenCalledWith('jibit', {});
    const resultEl = fixture.nativeElement.querySelector('[data-testid="test-connection-result"]');
    expect(resultEl?.textContent).toContain('اتصال برقرار است');
  });

  it('8. jibit panel is rendered only when code === jibit', async () => {
    const jibitFixture = await mountWithCode('jibit');
    expect(jibitFixture.nativeElement.querySelector('app-jibit-panel')).not.toBeNull();
    expect(mockAdmin.getUsage).toHaveBeenCalledWith('jibit');

    TestBed.resetTestingModule();
    mockAdmin.getUsage.mockClear();

    const otherFixture = await mountWithCode('sms');
    expect(otherFixture.nativeElement.querySelector('app-jibit-panel')).toBeNull();
    expect(mockAdmin.getUsage).not.toHaveBeenCalled();
  });

  it('9. calls history renders server rows and dispatches server-side filter changes', async () => {
    const fixture = await mountWithCode('jibit');
    const text = fixture.nativeElement.textContent || '';

    expect(mockAdmin.getCalls).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'jibit',
      ordering: '-created_at',
      page: 1,
      page_size: 20,
    }));
    expect(text).toContain('سابقهٔ تماس‌ها');
    expect(text).toContain('IR12************1001');
    expect(text).toContain('موفق');
    expect(text).toContain('پولی');
    expect(text).toContain('trk-abc-999');

    const outcomeSelect = fixture.nativeElement.querySelector('[data-testid="filter-outcome-select"]') as HTMLSelectElement;
    outcomeSelect.value = 'timeout';
    outcomeSelect.dispatchEvent(new Event('change'));
    await flush(fixture);

    expect(mockAdmin.getCalls).toHaveBeenLastCalledWith(expect.objectContaining({
      provider: 'jibit',
      outcome: 'timeout',
      page: 1,
    }));
  });

  it('10. offline shows offline note and disables save and test buttons', async () => {
    const onlineFixture = await mountWithCode('jibit');
    expect(onlineFixture.nativeElement.querySelector('[data-testid="integration-offline-note"]')).toBeNull();
    const onlineTestBtn = onlineFixture.nativeElement.querySelector('[data-testid="btn-test-connection"]') as HTMLButtonElement;
    expect(onlineTestBtn.disabled).toBe(false);
    expect(onlineTestBtn.getAttribute('title')).toBeNull();

    TestBed.resetTestingModule();
    vi.spyOn(NetworkStatusService.getInstance(), 'isOnline', 'get').mockReturnValue(false);
    const fixture = await mountWithCode('jibit');

    const toggleBtn = fixture.nativeElement.querySelector('[data-testid="toggle-enabled"] button[role="switch"]') as HTMLButtonElement;
    toggleBtn.click();
    fixture.detectChanges();

    const noteEl = fixture.nativeElement.querySelector('[data-testid="integration-offline-note"]') as HTMLElement;
    expect(noteEl).not.toBeNull();
    expect(noteEl.textContent).toContain('بدون اینترنت؛ ذخیره و آزمایش اتصال فقط با اینترنت انجام می‌شود');

    const saveBtn = fixture.nativeElement.querySelector('[data-testid="btn-save-settings"]') as HTMLButtonElement;
    const testBtn = fixture.nativeElement.querySelector('[data-testid="btn-test-connection"]') as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(testBtn.disabled).toBe(true);
    expect(saveBtn.getAttribute('title')).toBe('بدون اینترنت');
    expect(testBtn.getAttribute('title')).toBe('بدون اینترنت');

    saveBtn.click();
    testBtn.click();
    await flush(fixture);
    expect(mockAdmin.updateSettings).not.toHaveBeenCalled();
    expect(mockAdmin.testConnection).not.toHaveBeenCalled();
  });
});
