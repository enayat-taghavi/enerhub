// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';

import { BehaviorSubject } from 'rxjs';
import { BankAccountFieldsComponent, BankAccountModel } from './bank-account-fields.component';
import { ToastService } from '../toast/toast.component';
import {
  BankInquiryResult,
  BankInquiryService,
  BankInquiryStatus,
  BankNationalCodeMatch
} from '../../../core/services/bank-inquiry.service';
import { NetworkStatusService } from '../../../core/services/network-status.service';
import { generateShebaFromAccount } from '../../../core/utils/sheba-utils';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const MELLAT = 'بانک ملت';
const TEJARAT = 'بانک تجارت';
const VALID_SHEBA = generateShebaFromAccount(MELLAT, '101111111001'); // IR..012..
const VALID_DIGITS = VALID_SHEBA.slice(2);
const SAMPLE_TEJARAT_CARD = '5859831247593543';
const SAMPLE_TEJARAT_SHEBA = 'IR090180000000145849405957';
const SAMPLE_MELLI_SHEBA = 'IR780170000000101111111001';

function makeLuhnCard(prefix15: string): string {
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    let n = Number(prefix15[i]);
    if (i % 2 === 0) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return prefix15 + String((10 - (sum % 10)) % 10);
}

describe('BankAccountFieldsComponent DOM Spec', () => {
  let fixture: ComponentFixture<BankAccountFieldsComponent>;
  let component: BankAccountFieldsComponent;
  let model: BankAccountModel;
  let toast: { show: ReturnType<typeof vi.fn> };

  function setup(m: BankAccountModel, extra: Partial<BankAccountFieldsComponent> = {}): void {
    model = m;
    fixture = TestBed.createComponent(BankAccountFieldsComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('model', model);
    for (const [k, v] of Object.entries(extra)) fixture.componentRef.setInput(k, v);
    fixture.detectChanges();
  }

  const shebaInput = () => fixture.nativeElement.querySelector(`#${component.uid}-sheba`) as HTMLInputElement;
  const accountInput = () => fixture.nativeElement.querySelector(`#${component.uid}-account`) as HTMLInputElement;
  const cardInput = () => fixture.nativeElement.querySelector(`#${component.uid}-card`) as HTMLInputElement | null;

  function type(el: HTMLInputElement, value: string): void {
    el.value = value;
    el.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    toast = { show: vi.fn() };
    TestBed.configureTestingModule({
      imports: [BankAccountFieldsComponent],
      providers: [{ provide: ToastService, useValue: toast }]
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('saveWarnings lists account/Sheba and card/Sheba bank mismatches without any inquiry', () => {
    setup({ bank_name: MELLAT, sheba_number: VALID_SHEBA, account_number: '999999', card_number: SAMPLE_TEJARAT_CARD },
      { showCard: true });
    expect(component.saveWarnings).toContain('شماره حساب با شبا نمی‌خواند');
    expect(component.saveWarnings).toContain('کارت و شبا مال دو بانک‌اند');
  });

  it('typing a valid Sheba with Persian digits and IR fills sheba, bank and account', () => {
    setup({});
    const changed = vi.fn();
    component.changed.subscribe(changed);
    const fa = ('IR ' + VALID_DIGITS).replace(/\d/g, d => String.fromCharCode(0x06f0 + Number(d)));
    type(shebaInput(), fa);

    expect(model.sheba_number).toBe(VALID_SHEBA);
    expect(model.bank_name).toBe(MELLAT);
    expect(model.account_number).toBe('101111111001');
    expect(shebaInput().value).toBe(component.validation!.formattedDigits);
    expect(fixture.nativeElement.textContent).toContain('شبا درست است');
    expect(changed).toHaveBeenCalled();
  });

  it('digits format stores 24 digits without IR', () => {
    setup({}, { shebaFormat: 'digits' });
    type(shebaInput(), VALID_SHEBA);
    expect(model.sheba_number).toBe(VALID_DIGITS);
  });

  it('wrong check digits show an error and do not touch the account number', () => {
    setup({ account_number: '555' });
    const bad = (VALID_DIGITS.startsWith('1') ? '2' : '1') + VALID_DIGITS.slice(1);
    type(shebaInput(), bad);
    expect(component.validation?.isValid).toBe(false);
    expect(model.account_number).toBe('555');
    expect(shebaInput().getAttribute('aria-invalid')).toBe('true');
  });

  it('account number + selected bank build the Sheba', () => {
    setup({ bank_name: MELLAT });
    type(accountInput(), '۱۰۱۱۱۱۱۱۱۰۰۱');
    expect(model.account_number).toBe('101111111001');
    expect(model.sheba_number).toBe(VALID_SHEBA);
    expect(component.validation?.isValid).toBe(true);
  });

  it('selecting a bank after the account builds the Sheba', () => {
    setup({ account_number: '101111111001' });
    component.onBankSelected(MELLAT);
    expect(model.sheba_number).toBe(VALID_SHEBA);
  });

  it('paste keeps all 24 digits even with spaces and IR', () => {
    setup({});
    const el = shebaInput();
    const event = new Event('paste', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => 'IR' + VALID_DIGITS.replace(/(\d{4})/g, '$1 ') } });
    el.dispatchEvent(event);
    fixture.detectChanges();
    expect(event.defaultPrevented).toBe(true);
    expect(model.sheba_number).toBe(VALID_SHEBA);
  });

  it('masked server value stays read-only and untouched', () => {
    setup({ sheba_number: 'IR12************1001', account_number: '****1001', bank_name: MELLAT });
    expect(shebaInput().disabled).toBe(true);
    expect(accountInput().disabled).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-copy-sheba]')).toBeNull();
    component.onBankSelected('بانک ملی ایران');
    expect(model.sheba_number).toBe('IR12************1001');
  });

  it('a new model from outside refreshes the display', () => {
    setup({});
    const next: BankAccountModel = { sheba_number: VALID_SHEBA };
    fixture.componentRef.setInput('model', next);
    fixture.detectChanges();
    expect(shebaInput().value).toBe(component.validation!.formattedDigits);
  });

  it('copy writes 24 digits without IR', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    setup({ sheba_number: VALID_SHEBA });
    (fixture.nativeElement.querySelector('[data-copy-sheba]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(VALID_DIGITS);
  });

  it('regenerate warns when no bank is chosen', () => {
    setup({ account_number: '101111111001' });
    component.regenerateSheba();
    expect(toast.show).toHaveBeenCalledWith('warning', expect.any(String));
  });

  it('disabled input disables all three fields', () => {
    setup({ sheba_number: VALID_SHEBA, account_number: '101111111001', bank_name: MELLAT }, { disabled: true });
    expect(shebaInput().disabled).toBe(true);
    expect(accountInput().disabled).toBe(true);
    expect(component.canRegenerate).toBe(false);
  });

  it('hides card input by default when showCard is not set', () => {
    setup({});
    expect(cardInput()).toBeNull();
  });

  it('shows card input when showCard is true, groups digits, accepts Persian digits, shows bank shortName and emits changed', () => {
    setup({}, { showCard: true });
    const changed = vi.fn();
    component.changed.subscribe(changed);
    const el = cardInput()!;
    expect(el).toBeTruthy();

    const fa = '۵۸۵۹-۸۳۱۲-۴۷۵۹-۳۵۴۳';
    type(el, fa);

    expect(model.card_number).toBe(SAMPLE_TEJARAT_CARD);
    expect(el.value).toBe('5859 8312 4759 3543');
    expect(changed).toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[data-card-bank]')?.textContent).toContain('تجارت');
    const copyBtn = fixture.nativeElement.querySelector('[data-copy-card]') as HTMLButtonElement;
    expect(copyBtn.getAttribute('aria-label')).toBe('کپی شماره کارت');
    expect(copyBtn.getAttribute('title')).toBe('کپی شماره کارت');
  });

  it('accepts pasted Arabic/Persian digits in card field and blocks default paste', () => {
    setup({}, { showCard: true });
    const el = cardInput()!;
    const event = new Event('paste', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => '٥٨٥٩ ٨٣١٢ ٤٧٥٩ ٣٥٤٣' } });
    el.dispatchEvent(event);
    fixture.detectChanges();
    expect(event.defaultPrevented).toBe(true);
    expect(model.card_number).toBe(SAMPLE_TEJARAT_CARD);
    expect(el.value).toBe('5859 8312 4759 3543');
  });

  it('shows Luhn block issue in error color for a new invalid card and exposes blockingIssues', () => {
    setup({}, { showCard: true });
    type(cardInput()!, '5859831247593544');

    expect(component.blockingIssues).toHaveLength(1);
    expect(component.blockingIssues[0].code).toBe('card_invalid');
    const issueEl = fixture.nativeElement.querySelector('[data-bank-issues] [role="status"]') as HTMLElement;
    expect(issueEl).toBeTruthy();
    expect(issueEl.textContent).toContain('شماره کارت اشتباه است');
    expect(issueEl.className).toContain('text-rose-600');
  });

  it('shows warn only (non-blocking amber) for an unchanged invalid card on load', () => {
    setup({ card_number: '5859831247593544' }, { showCard: true });

    expect(component.blockingIssues).toHaveLength(0);
    expect(component.issues).toEqual([
      { code: 'card_invalid', level: 'warn', message: 'شماره کارت اشتباه است' }
    ]);
    const issueEl = fixture.nativeElement.querySelector('[data-bank-issues] [role="status"]') as HTMLElement;
    expect(issueEl.className).toContain('text-amber-700');
  });

  it('shows warn issue when a valid Luhn card has an unknown BIN', () => {
    const unknownCard = makeLuhnCard('987654111111111');
    setup({}, { showCard: true });
    type(cardInput()!, unknownCard);

    expect(component.blockingIssues).toHaveLength(0);
    const issueEl = fixture.nativeElement.querySelector('[data-bank-issues] [role="status"]') as HTMLElement;
    expect(issueEl.textContent).toContain('بانک این کارت شناخته نشد');
    expect(issueEl.className).toContain('text-amber-700');
  });

  it('shows warn issue when valid card and valid Sheba belong to different banks', () => {
    setup({ card_number: SAMPLE_TEJARAT_CARD, sheba_number: SAMPLE_MELLI_SHEBA }, { showCard: true });

    expect(component.blockingIssues).toHaveLength(0);
    const statuses = Array.from(fixture.nativeElement.querySelectorAll('[data-bank-issues] [role="status"]')) as HTMLElement[];
    expect(statuses.some(el => el.textContent?.includes('کارت و شبا مال دو بانک\u200cاند') && el.className.includes('text-amber-700'))).toBe(true);
  });

  it('keeps masked card read-only with no copy button or issues', () => {
    setup({ card_number: '5859****3543', sheba_number: SAMPLE_TEJARAT_SHEBA, bank_name: TEJARAT }, { showCard: true });

    const el = cardInput()!;
    expect(el.disabled).toBe(true);
    expect(el.readOnly).toBe(true);
    expect(el.value).toBe('5859****3543');
    expect(fixture.nativeElement.querySelector('[data-copy-card]')).toBeNull();
    expect(component.issues).toEqual([]);
  });

  describe('Jibit bank inquiry integration', () => {
    let bankInquiryMock: {
      statusFor: ReturnType<typeof vi.fn>;
      loadStatus: ReturnType<typeof vi.fn>;
      lookup: ReturnType<typeof vi.fn>;
      matchNationalCode: ReturnType<typeof vi.fn>;
      acknowledge: ReturnType<typeof vi.fn>;
    };
    let statusResponse: BankInquiryStatus;

    const baseResult = (over: Partial<BankInquiryResult> = {}): BankInquiryResult => ({
      kind: 'iban',
      value: VALID_SHEBA,
      from_cache: false,
      checked_at: '2026-11-26T10:00:00Z',
      source: 'jibit',
      fake: false,
      bank_code: '012',
      bank_name: MELLAT,
      card_type: '',
      owners: ['علی رضایی'],
      owner_name: 'علی رضایی',
      account_number: '101111111001',
      iban: VALID_SHEBA,
      status: 'ACTIVE',
      status_fa: 'فعال',
      compare: 'match',
      ...over,
    });

    async function flushAsync(): Promise<void> {
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();
    }

    function configureWithInquiry(st: Partial<BankInquiryStatus> = {}): void {
      statusResponse = {
        enabled: true,
        fake_mode: false,
        can_use: true,
        can_refresh: true,
        ...st,
      };
      bankInquiryMock = {
        statusFor: vi.fn().mockReturnValue({ enabled: false, fake_mode: false, can_use: false, can_refresh: false }),
        loadStatus: vi.fn().mockResolvedValue(statusResponse),
        lookup: vi.fn().mockResolvedValue(baseResult()),
        matchNationalCode: vi.fn().mockResolvedValue({
          matched: true,
          from_cache: false,
          checked_at: '2026-11-26T10:00:00Z',
          fake: false,
        } satisfies BankNationalCodeMatch),
        acknowledge: vi.fn().mockResolvedValue(undefined),
      };
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        imports: [BankAccountFieldsComponent],
        providers: [
          { provide: ToastService, useValue: toast },
          { provide: BankInquiryService, useValue: bankInquiryMock },
        ],
      });
    }

    const shebaInqBtn = () => fixture.nativeElement.querySelector('[data-inquiry-sheba]') as HTMLButtonElement | null;
    const cardInqBtn = () => fixture.nativeElement.querySelector('[data-inquiry-card]') as HTMLButtonElement | null;
    const inqStatuses = () => Array.from(fixture.nativeElement.querySelectorAll('[data-bank-inquiry] [role="status"]')) as HTMLElement[];

    it('hides inquiry buttons when companyId is null', async () => {
      configureWithInquiry();
      setup({ sheba_number: VALID_SHEBA, card_number: SAMPLE_TEJARAT_CARD }, { showCard: true, companyId: null });
      await flushAsync();

      expect(bankInquiryMock.loadStatus).not.toHaveBeenCalled();
      expect(shebaInqBtn()).toBeNull();
      expect(cardInqBtn()).toBeNull();
    });

    it('hides inquiry buttons when status.enabled is false', async () => {
      configureWithInquiry({ enabled: false, can_use: true });
      setup({ sheba_number: VALID_SHEBA, card_number: SAMPLE_TEJARAT_CARD }, { showCard: true, companyId: 1 });
      await flushAsync();

      expect(bankInquiryMock.loadStatus).toHaveBeenCalledWith(1);
      expect(shebaInqBtn()).toBeNull();
      expect(cardInqBtn()).toBeNull();
    });

    it('hides inquiry buttons when status.can_use is false', async () => {
      configureWithInquiry({ enabled: true, can_use: false });
      setup({ sheba_number: VALID_SHEBA, card_number: SAMPLE_TEJARAT_CARD }, { showCard: true, companyId: 2 });
      await flushAsync();

      expect(shebaInqBtn()).toBeNull();
      expect(cardInqBtn()).toBeNull();
    });

    it('shows disabled inquiry buttons with offline title when offline', async () => {
      const net = NetworkStatusService.getInstance();
      vi.spyOn(net, 'isOnline', 'get').mockReturnValue(false);
      (net as any).state$ = new BehaviorSubject('offline');

      configureWithInquiry({ enabled: true, can_use: true });
      setup({ sheba_number: VALID_SHEBA, card_number: SAMPLE_TEJARAT_CARD }, { showCard: true, companyId: 3 });
      await flushAsync();

      expect(shebaInqBtn()).toBeTruthy();
      expect(shebaInqBtn()!.disabled).toBe(true);
      expect(shebaInqBtn()!.getAttribute('title')).toBe('استعلام فقط با اینترنت');
      expect(shebaInqBtn()!.getAttribute('aria-label')).toBe('استعلام فقط با اینترنت');
      expect(shebaInqBtn()!.className).toContain('w-10');
      expect(shebaInqBtn()!.className).toContain('h-10');

      expect(cardInqBtn()).toBeTruthy();
      expect(cardInqBtn()!.disabled).toBe(true);
      expect(cardInqBtn()!.getAttribute('title')).toBe('استعلام فقط با اینترنت');
      expect(cardInqBtn()!.getAttribute('aria-label')).toBe('استعلام فقط با اینترنت');
    });

    it('shows spinner and disables button while lookup request is in flight', async () => {
      configureWithInquiry();
      let resolveLookup!: (r: BankInquiryResult) => void;
      bankInquiryMock.lookup.mockReturnValue(new Promise<BankInquiryResult>(r => { resolveLookup = r; }));

      setup({ sheba_number: VALID_SHEBA }, { companyId: 4, expectedName: 'علی رضایی' });
      await flushAsync();

      shebaInqBtn()!.click();
      fixture.detectChanges();

      expect(shebaInqBtn()!.disabled).toBe(true);
      const iconSvg = shebaInqBtn()!.querySelector('svg');
      expect(iconSvg?.className.baseVal || iconSvg?.getAttribute('class')).toContain('animate-spin');

      resolveLookup(baseResult());
      await flushAsync();
      expect(shebaInqBtn()!.disabled).toBe(false);
    });

    it('renders match line in success tone and keeps inquiryWarnings empty', async () => {
      configureWithInquiry();
      bankInquiryMock.lookup.mockResolvedValue(baseResult({ compare: 'match', owner_name: 'علی رضایی' }));

      setup({ sheba_number: VALID_SHEBA }, { companyId: 5, expectedName: 'علی رضایی' });
      await flushAsync();

      shebaInqBtn()!.click();
      await flushAsync();

      expect(bankInquiryMock.lookup).toHaveBeenCalledWith({
        kind: 'iban',
        value: VALID_SHEBA,
        companyId: 5,
        origin: 'form',
        refresh: false,
        expectedName: 'علی رضایی',
      });
      const lines = inqStatuses();
      expect(lines).toHaveLength(1);
      expect(lines[0].textContent).toContain('تأییدشده با بانک — علی رضایی');
      expect(lines[0].className).toContain('text-emerald-700');
      expect(component.inquiryWarnings).toEqual([]);
    });

    it('renders mismatch line and includes it in inquiryWarnings', async () => {
      configureWithInquiry();
      bankInquiryMock.lookup.mockResolvedValue(baseResult({ compare: 'mismatch', owner_name: 'بهرام بهرامی' }));

      setup({ sheba_number: VALID_SHEBA }, { companyId: 5, expectedName: 'علی رضایی' });
      await flushAsync();

      shebaInqBtn()!.click();
      await flushAsync();

      const line = inqStatuses()[0];
      expect(line.textContent).toContain('نام صاحب حساب «بهرام بهرامی» با نام شخص نمیخواند');
      expect(line.className).toContain('text-amber-700');
      expect(component.inquiryWarnings).toEqual(['نام صاحب حساب «بهرام بهرامی» با نام شخص نمیخواند']);
    });

    it('renders fake line and never shows تأییدشده با بانک for fake result', async () => {
      configureWithInquiry();
      bankInquiryMock.lookup.mockResolvedValue(baseResult({ fake: true, compare: 'match', owner_name: 'نام آزمایشی' }));

      setup({ sheba_number: VALID_SHEBA }, { companyId: 6, expectedName: 'نام آزمایشی' });
      await flushAsync();

      shebaInqBtn()!.click();
      await flushAsync();

      const text = inqStatuses()[0].textContent || '';
      expect(text).toContain('پاسخ آزمایشی — نام آزمایشی');
      expect(text).not.toContain('تأییدشده با بانک');
    });

    it('renders blocked warning line with status_fa title and records warning', async () => {
      configureWithInquiry();
      bankInquiryMock.lookup.mockResolvedValue(baseResult({
        status: 'BLOCK_WITH_DEPOSIT',
        status_fa: 'مسدود با واریز',
        compare: 'match',
      }));

      setup({ sheba_number: VALID_SHEBA }, { companyId: 6 });
      await flushAsync();

      shebaInqBtn()!.click();
      await flushAsync();

      const line = inqStatuses()[0];
      expect(line.textContent).toContain('حساب مسدود است');
      expect(line.getAttribute('title')).toContain('مسدود با واریز');
      expect(component.inquiryWarnings).toEqual(['حساب مسدود است']);
    });

    it('fills Sheba/account only on گذاشتن شبا / گذاشتن حساب click and emits changed', async () => {
      configureWithInquiry();
      bankInquiryMock.lookup.mockResolvedValue(baseResult({
        kind: 'card',
        value: SAMPLE_TEJARAT_CARD,
        iban: SAMPLE_TEJARAT_SHEBA,
        account_number: '145849405957',
        bank_name: TEJARAT,
        compare: 'unknown',
        owner_name: 'رضا کریمی',
      }));

      setup({ card_number: SAMPLE_TEJARAT_CARD }, { showCard: true, companyId: 7 });
      await flushAsync();
      const changed = vi.fn();
      component.changed.subscribe(changed);

      cardInqBtn()!.click();
      await flushAsync();

      expect(model.sheba_number).toBeUndefined();
      expect(model.account_number).toBeUndefined();

      const putIbanBtn = fixture.nativeElement.querySelector('[data-inquiry-put-iban]') as HTMLButtonElement;
      const putAccBtn = fixture.nativeElement.querySelector('[data-inquiry-put-account]') as HTMLButtonElement;
      expect(putIbanBtn?.textContent).toContain('گذاشتن شبا');
      expect(putAccBtn?.textContent).toContain('گذاشتن حساب');

      putIbanBtn.click();
      fixture.detectChanges();
      expect(model.sheba_number).toBe(SAMPLE_TEJARAT_SHEBA);
      expect(changed).toHaveBeenCalledTimes(1);

      putAccBtn.click();
      fixture.detectChanges();
      expect(model.account_number).toBe('145849405957');
      expect(changed).toHaveBeenCalledTimes(2);
    });

    it('warns when card result iban differs from valid Sheba in box', async () => {
      configureWithInquiry();
      bankInquiryMock.lookup.mockResolvedValue(baseResult({
        kind: 'card',
        value: SAMPLE_TEJARAT_CARD,
        iban: SAMPLE_TEJARAT_SHEBA,
        compare: 'match',
        owner_name: 'علی رضایی',
      }));

      setup({ card_number: SAMPLE_TEJARAT_CARD, sheba_number: SAMPLE_MELLI_SHEBA }, { showCard: true, companyId: 7 });
      await flushAsync();

      cardInqBtn()!.click();
      await flushAsync();

      expect(inqStatuses()[0].textContent).toContain('شبای این کارت با شبای واردشده یکی نیست');
      expect(component.inquiryWarnings).toContain('شبای این کارت با شبای واردشده یکی نیست');
    });

    it('emits the bank owner name after a Sheba inquiry and clears it when the Sheba changes', async () => {
      configureWithInquiry();
      bankInquiryMock.lookup.mockResolvedValue(baseResult({ compare: 'match', owner_name: 'علی رضایی' }));
      setup({ sheba_number: VALID_SHEBA }, { companyId: 8, expectedName: 'علی رضایی' });
      const owners: string[] = [];
      component.inquiryOwnerChange.subscribe((v: string) => owners.push(v));
      await flushAsync();

      shebaInqBtn()!.click();
      await flushAsync();
      expect(component.inquiryOwnerName).toBe('علی رضایی');
      expect(owners[owners.length - 1]).toBe('علی رضایی');

      type(shebaInput(), SAMPLE_MELLI_SHEBA);
      expect(component.inquiryOwnerName).toBe('');
      expect(owners[owners.length - 1]).toBe('');
    });

    it('uses the card owner only when the card result reaches the Sheba in the box', async () => {
      configureWithInquiry();
      bankInquiryMock.lookup.mockResolvedValue(baseResult({
        kind: 'card', value: SAMPLE_TEJARAT_CARD, iban: SAMPLE_TEJARAT_SHEBA, owner_name: 'حسن کریمی',
      }));
      setup({ card_number: SAMPLE_TEJARAT_CARD, sheba_number: SAMPLE_MELLI_SHEBA }, { showCard: true, companyId: 7 });
      await flushAsync();
      cardInqBtn()!.click();
      await flushAsync();
      expect(component.inquiryOwnerName).toBe('');
      expect(component.saveWarnings).toContain('شبای این کارت با شبای واردشده یکی نیست');
    });

    it('clears the Sheba inquiry result after editing the Sheba input', async () => {
      configureWithInquiry();
      bankInquiryMock.lookup.mockResolvedValue(baseResult({ compare: 'mismatch', owner_name: 'شخص دیگر' }));

      setup({ sheba_number: VALID_SHEBA }, { companyId: 8, expectedName: 'علی رضایی' });
      await flushAsync();

      shebaInqBtn()!.click();
      await flushAsync();
      expect(inqStatuses()).toHaveLength(1);
      expect(component.inquiryWarnings).toHaveLength(1);

      type(shebaInput(), SAMPLE_MELLI_SHEBA);
      expect(inqStatuses()).toHaveLength(0);
      expect(component.inquiryWarnings).toEqual([]);
    });

    it('shows استعلام دوباره only when from_cache and status.can_refresh are true and appends Shamsi cache date', async () => {
      configureWithInquiry({ can_refresh: false });
      bankInquiryMock.lookup.mockResolvedValue(baseResult({
        from_cache: true,
        checked_at: '2026-11-26T10:00:00Z',
        compare: 'match',
      }));

      setup({ sheba_number: VALID_SHEBA }, { companyId: 9 });
      await flushAsync();
      shebaInqBtn()!.click();
      await flushAsync();

      expect(inqStatuses()[0].textContent).toContain('استعلام قبلی —');
      expect(fixture.nativeElement.querySelector('[data-inquiry-refresh]')).toBeNull();

      configureWithInquiry({ can_refresh: true });
      bankInquiryMock.lookup.mockResolvedValue(baseResult({
        from_cache: true,
        checked_at: '2026-11-26T10:00:00Z',
        compare: 'match',
      }));
      setup({ sheba_number: VALID_SHEBA }, { companyId: 10 });
      await flushAsync();
      shebaInqBtn()!.click();
      await flushAsync();

      const refreshBtn = fixture.nativeElement.querySelector('[data-inquiry-refresh]') as HTMLButtonElement;
      expect(refreshBtn).toBeTruthy();
      expect(refreshBtn.textContent).toContain('استعلام دوباره');

      refreshBtn.click();
      await flushAsync();
      expect(bankInquiryMock.lookup).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true }));
    });

    it('handles تطبیق کد ملی match and mismatch warnings', async () => {
      configureWithInquiry({ can_refresh: true });
      setup({ sheba_number: VALID_SHEBA }, {
        companyId: 11,
        expectedNationalCode: '0012345678',
        expectedBirthDate: '1370/01/01',
      });
      await flushAsync();

      const matchBtn = fixture.nativeElement.querySelector('[data-inquiry-match-nc]') as HTMLButtonElement;
      expect(matchBtn).toBeTruthy();
      expect(matchBtn.textContent).toContain('تطبیق کد ملی');

      bankInquiryMock.matchNationalCode.mockResolvedValueOnce({
        matched: false,
        from_cache: false,
        checked_at: '2026-11-26T10:00:00Z',
        fake: false,
      });
      matchBtn.click();
      await flushAsync();

      expect(inqStatuses()[0].textContent).toContain('کد ملی با شبا نمیخواند');
      expect(component.inquiryWarnings).toEqual(['کد ملی با شبا نمیخواند']);
    });
  });
});
