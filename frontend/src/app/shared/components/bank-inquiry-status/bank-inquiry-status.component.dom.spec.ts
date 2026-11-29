import { TestBed } from '@angular/core/testing';
import { BankInquiryStatusComponent } from './bank-inquiry-status.component';
import { BankInquiryResult, BankInquiryService } from '../../../core/services/bank-inquiry.service';
import { ConfirmDialogService } from '../confirm-dialog/confirm-dialog.component';

const SHEBA = 'IR820540102680020817909002';

function result(extra: Partial<BankInquiryResult> = {}): BankInquiryResult {
  return {
    kind: 'iban', value: SHEBA, from_cache: true, checked_at: null, source: 'jibit', fake: false,
    bank_code: '054', bank_name: 'پارسیان', card_type: '', owners: ['علی رضایی'], owner_name: 'علی رضایی',
    account_number: '', iban: SHEBA, status: 'ACTIVE', status_fa: 'فعال', compare: 'match', ...extra
  };
}

describe('BankInquiryStatusComponent', () => {
  let stub: { loadStatus: any; cached: any; lookup: any };

  async function render(sheba: string | null) {
    TestBed.configureTestingModule({
      imports: [BankInquiryStatusComponent],
      providers: [{ provide: BankInquiryService, useValue: stub }]
    });
    const fixture = TestBed.createComponent(BankInquiryStatusComponent);
    const warnings: string[][] = [];
    fixture.componentInstance.warningsChange.subscribe(w => warnings.push(w));
    fixture.componentRef.setInput('companyId', 7);
    fixture.componentRef.setInput('sheba', sheba);
    fixture.componentRef.setInput('expectedName', 'علی رضایی');
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(r => setTimeout(r));
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement, warnings };
  }

  beforeEach(() => {
    stub = {
      loadStatus: vi.fn().mockResolvedValue({ enabled: true, fake_mode: false, can_use: true, can_refresh: true }),
      cached: vi.fn().mockResolvedValue(null),
      lookup: vi.fn().mockResolvedValue(result({ from_cache: false }))
    };
  });

  it('shows «استعلام نشده» and runs a lookup on click', async () => {
    const { fixture, el } = await render(SHEBA);
    expect(el.textContent).toContain('استعلام نشده');
    const btn = el.querySelector('[data-bank-inquiry-run]') as HTMLButtonElement;
    expect(btn.textContent).toContain('استعلام');
    btn.click();
    await new Promise(r => setTimeout(r));
    fixture.detectChanges();
    expect(stub.lookup).toHaveBeenCalledWith(expect.objectContaining({ kind: 'iban', value: SHEBA, refresh: false, companyId: 7 }));
    expect(el.textContent).toContain('تأییدشده با بانک');
  });

  it('shows a cached mismatch and emits its warning', async () => {
    stub.cached.mockResolvedValue(result({ compare: 'mismatch', owner_name: 'حسن کریمی' }));
    const { el, warnings } = await render(SHEBA);
    expect(el.textContent).toContain('حسن کریمی');
    expect(warnings.at(-1)?.length).toBe(1);
    // با جواب، دکمهٔ پیدا نیست؛ استعلام دوباره فقط از «⋮» و با تأیید
    expect(el.querySelector('[data-bank-inquiry-run]')).toBeNull();
    expect(el.querySelector('[data-bank-inquiry-refresh]')).toBeNull();
  });

  it('re-inquiry sits behind the more menu and needs confirmation', async () => {
    stub.cached.mockResolvedValue(result());
    const { fixture, el } = await render(SHEBA);
    const confirm = TestBed.inject(ConfirmDialogService);
    const open = vi.spyOn(confirm, 'open').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const openMenu = () => {
      (el.querySelector('[data-bank-inquiry-more]') as HTMLButtonElement).click();
      fixture.detectChanges();
    };
    openMenu();
    (el.querySelector('[data-bank-inquiry-refresh]') as HTMLButtonElement).click();
    await new Promise(r => setTimeout(r));
    expect(open).toHaveBeenCalledTimes(1);
    expect(stub.lookup).not.toHaveBeenCalled();
    fixture.detectChanges();
    openMenu();
    (el.querySelector('[data-bank-inquiry-refresh]') as HTMLButtonElement).click();
    await new Promise(r => setTimeout(r));
    expect(stub.lookup).toHaveBeenCalledWith(expect.objectContaining({ refresh: true }));
  });

  it('a dormant account is always a warning, even with a matching name', async () => {
    stub.cached.mockResolvedValue(result({ status: 'IDLE', status_fa: 'راکد' }));
    const { el, warnings } = await render(SHEBA);
    expect(el.textContent).toContain('حساب راکد است');
    expect(warnings.at(-1)).toEqual(['حساب راکد است']);
  });

  it('stays hidden for a masked sheba or when inquiry is off', async () => {
    const masked = await render('IR82************7909002');
    expect(masked.el.querySelector('[data-bank-inquiry-status]')).toBeNull();
    expect(stub.loadStatus).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    stub.loadStatus.mockResolvedValue({ enabled: false, fake_mode: false, can_use: false, can_refresh: false });
    const off = await render(SHEBA);
    expect(off.el.querySelector('[data-bank-inquiry-status]')).toBeNull();
    expect(stub.cached).not.toHaveBeenCalled();
  });
});
