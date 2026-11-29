import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DoCheck, EventEmitter, Input, OnChanges, OnDestroy, OnInit, Output, SimpleChanges, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import { SearchSelectComponent, SearchSelectOption } from '../search-select/search-select.component';
import { ToastService } from '../toast/toast.component';
import {
  BankInquiryKind,
  BankInquiryResult,
  BankInquiryService,
  BankInquiryStatus,
  BankNationalCodeMatch,
  summarizeInquiryResult
} from '../../../core/services/bank-inquiry.service';
import { NetworkStatusService } from '../../../core/services/network-status.service';
import {
  BankFieldIssue,
  BankFieldsValue,
  IRANIAN_BANKS,
  IranianBankInfo,
  ShebaValidationResult,
  bankFieldIssues,
  cleanCardInput,
  cleanShebaInput,
  extractShebaDigits,
  formatCardDisplay,
  formatShebaDigitsDisplay,
  generateShebaFromAccount,
  getBankFromCard,
  luhnValid,
  shebaCopyText,
  shebaPasteText,
  validateAccountNumber,
  validateSheba
} from '../../../core/utils/sheba-utils';
import { faDigits, normalizeDigits, toShamsiDay } from '../../../core/utils/date-utils';

export interface BankInquiryLine {
  key: string;
  kind: BankInquiryKind | 'national_code';
  tone: 'success' | 'warn' | 'error' | 'neutral' | 'fake';
  icon: 'check' | 'alert-triangle' | 'info';
  text: string;
  title: string;
  canPutIban?: boolean;
  canPutAccount?: boolean;
  canRefresh?: boolean;
}

const EMPTY_INQUIRY_STATUS: BankInquiryStatus = {
  enabled: false,
  fake_mode: false,
  can_use: false,
  can_refresh: false
};

/** چهار فیلد بانکی هر فرم؛ کامپوننت همین شیء را مستقیم به‌روز می‌کند. */
export interface BankAccountModel {
  sheba_number?: string | null;
  account_number?: string | null;
  bank_name?: string | null;
  card_number?: string | null;
}

export const BANK_OPTIONS: SearchSelectOption[] = IRANIAN_BANKS.map(b => ({
  value: b.name,
  label: b.name,
  hint: b.code,
  keywords: `${b.shortName} ${b.code}`
}));

const MAX_ACCOUNT_DIGITS = 18;
const COPIED_FEEDBACK_MS = 2000;
/** ناسازگاری‌های بی استعلام که پیش از ذخیره تأیید می‌خواهند (کارت نادرستِ تازه خودش جلوی ذخیره را می‌گیرد) */
const SAVE_WARNING_CODES: readonly BankFieldIssue['code'][] = ['card_invalid', 'card_sheba_bank', 'chosen_bank', 'account_sheba'];

let nextId = 0;

function isMasked(value?: string | null): boolean {
  return !!value && value.includes('*');
}

/**
 * ورودی مشترک شبا، بانک و شماره حساب (استاندارد بانکی AGENTS.md §7):
 * - شبا: پیشوند ثابت IR، نمایش چهاررقمی، حذف هر چیز غیررقمی، چک Mod 97، کپی ۲۴ رقم بی IR.
 * - شبای درست بانک و شماره حساب را پر می‌کند؛ حساب + بانک شبا را می‌سازد (و دکمهٔ ساخت دوباره).
 * - مقدار پوشیدهٔ سرور (دارای *) فقط‌خواندنی است و دست نمی‌خورد.
 * صفحه فقط شیء مدل، حالت فقط‌خواندنی و تفاوت‌هایش را می‌دهد و با (changed) باخبر می‌شود.
 */
@Component({
  selector: 'app-bank-account-fields',
  standalone: true,
  imports: [CommonModule, FormsModule, SvgIconDirective, SearchSelectComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  templateUrl: './bank-account-fields.component.html'
})
export class BankAccountFieldsComponent implements OnInit, OnChanges, DoCheck, OnDestroy {
  private cdr = inject(ChangeDetectorRef);
  private toast = inject(ToastService);
  private networkStatus = NetworkStatusService.getInstance();
  private bankInquiry: BankInquiryService | null = (() => {
    try { return inject(BankInquiryService, { optional: true }); } catch { return null; }
  })();

  @Input({ required: true }) model!: BankAccountModel;
  @Input() disabled = false;
  /** شکل ذخیرهٔ شبا در مدل: «IR» + ۲۴ رقم یا فقط ۲۴ رقم */
  @Input() shebaFormat: 'ir' | 'digits' = 'ir';
  @Input() showBank = true;
  @Input() showAccount = true;
  @Input() showCard = false;
  @Input() shebaRequired = false;
  @Input() bankRequired = false;
  /** فهرست بانک رو به بالا باز شود (فرم‌های پایین صفحه) */
  @Input() bankOpenUp = false;
  @Input() companyId: number | null = null;
  @Input() expectedName: string | null = null;
  @Input() expectedNationalCode: string | null = null;
  @Input() expectedBirthDate: string | null = null;
  /** هر تغییر کاربر در یکی از فیلدها */
  @Output() changed = new EventEmitter<void>();
  @Output() inquiryWarningsChange = new EventEmitter<string[]>();
  /** نام صاحب حساب از جواب استعلام (خالی = جوابی نیست)؛ با هر تغییر جواب‌ها */
  @Output() inquiryOwnerChange = new EventEmitter<string>();

  readonly bankOptions = BANK_OPTIONS;
  readonly maskedHint = 'برای دیدن کامل مجوز لازم است';
  readonly offlineInquiryTitle = 'استعلام فقط با اینترنت';
  readonly uid = `bank-fields-${++nextId}`;

  inquiryButtonTitle(defaultTitle: string): string {
    return this.isOnline ? defaultTitle : this.offlineInquiryTitle;
  }

  validation: ShebaValidationResult | null = null;
  shebaDisplay = '';
  cardDisplay = '';
  cardBank: IranianBankInfo | null = null;
  copied: 'sheba' | 'account' | 'card' | null = null;

  inquiryStatus: BankInquiryStatus = { ...EMPTY_INQUIRY_STATUS };
  inquiryResults: Partial<Record<BankInquiryKind, BankInquiryResult>> = {};
  inquiryErrors: Partial<Record<BankInquiryKind, string>> = {};
  inquiryLoading: Partial<Record<BankInquiryKind, boolean>> = {};
  nationalMatchResult: BankNationalCodeMatch | null = null;
  nationalMatchError: string | null = null;
  nationalMatchLoading = false;

  private lastModel: BankAccountModel | null = null;
  private lastSheba: string | null | undefined = undefined;
  private lastCard: string | null | undefined = undefined;
  private initialModel: BankFieldsValue = {};
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;
  private netSub: Subscription | null = null;
  private statusSeq = 0;
  private lookupSeq: Record<BankInquiryKind, number> = { iban: 0, card: 0 };
  private nationalMatchSeq = 0;

  get isOnline(): boolean { return this.networkStatus.isOnline; }
  get showInquiryButtons(): boolean {
    return !!this.companyId && !this.disabled && !!this.inquiryStatus.enabled && !!this.inquiryStatus.can_use;
  }
  get validUnmaskedSheba(): string {
    if (!this.model?.sheba_number || this.shebaMasked) return '';
    const digits = extractShebaDigits(this.model.sheba_number);
    return digits && validateSheba(digits).isValid ? `IR${digits}` : '';
  }
  get validUnmaskedCard(): string {
    if (!this.model?.card_number || this.cardMasked) return '';
    const digits = cleanCardInput(this.model.card_number);
    return luhnValid(digits) ? digits : '';
  }
  get canShowNationalMatch(): boolean {
    const nc = (this.expectedNationalCode || '').trim();
    const bd = (this.expectedBirthDate || '').trim();
    return this.showInquiryButtons && !!this.inquiryStatus.can_refresh && !!this.validUnmaskedSheba && !!nc && !nc.includes('*') && !!bd;
  }
  get inquiryLines(): BankInquiryLine[] {
    const lines: BankInquiryLine[] = [];
    for (const kind of ['iban', 'card'] as const) {
      const res = this.inquiryResults[kind];
      if (res) {
        lines.push(this.buildLookupLine(kind, res));
      } else if (this.inquiryErrors[kind]) {
        const msg = this.inquiryErrors[kind]!;
        lines.push({
          key: `${kind}-error`,
          kind,
          tone: 'error',
          icon: 'alert-triangle',
          text: msg,
          title: msg
        });
      }
    }
    if (this.nationalMatchResult) {
      lines.push(this.buildNationalMatchLine(this.nationalMatchResult));
    } else if (this.nationalMatchError) {
      lines.push({
        key: 'national-error',
        kind: 'national_code',
        tone: 'error',
        icon: 'alert-triangle',
        text: this.nationalMatchError,
        title: this.nationalMatchError
      });
    }
    return lines;
  }
  get inquiryWarnings(): string[] {
    const warnings: string[] = [];
    for (const kind of ['iban', 'card'] as const) {
      const res = this.inquiryResults[kind];
      if (!res) continue;
      for (const w of this.extractResultWarnings(kind, res)) {
        if (!warnings.includes(w)) warnings.push(w);
      }
    }
    if (this.nationalMatchResult && !this.nationalMatchResult.matched) {
      const w = 'کد ملی با شبا نمیخواند';
      if (!warnings.includes(w)) warnings.push(w);
    }
    return warnings;
  }

  /**
   * نام صاحب حساب از بانک: جواب استعلام شبا، وگرنه جواب کارتی که به همین شبا می‌رسد
   * (همان قاعدهٔ سرور، counterparty_services.apply_bank_checks).
   */
  get inquiryOwnerName(): string {
    const iban = (this.inquiryResults.iban?.owner_name || '').trim();
    if (iban) return iban;
    const card = this.inquiryResults.card;
    const sheba = this.validUnmaskedSheba;
    return card && sheba && cleanShebaInput(card.iban || '') === sheba ? (card.owner_name || '').trim() : '';
  }

  /** هشدارهای پیش از ذخیره: ناسازگاری شبا، حساب، کارت و بانک (بی استعلام) و هشدارهای استعلام */
  get saveWarnings(): string[] {
    const list = this.issues
      .filter(i => i.level === 'warn' && SAVE_WARNING_CODES.includes(i.code))
      .map(i => i.message);
    for (const w of this.inquiryWarnings) {
      if (!list.includes(w)) list.push(w);
    }
    return list;
  }

  get shebaMasked(): boolean { return isMasked(this.model?.sheba_number); }
  get accountMasked(): boolean { return isMasked(this.model?.account_number); }
  get cardMasked(): boolean { return isMasked(this.model?.card_number); }
  get hasShebaInput(): boolean { return !!this.shebaDisplay && !this.shebaMasked; }
  get hasCardInput(): boolean { return !!this.cardDisplay && !this.cardMasked; }
  get canCopySheba(): boolean { return !!shebaCopyText(this.model?.sheba_number); }
  get canCopyAccount(): boolean { return !!this.model?.account_number && !this.accountMasked; }
  get canCopyCard(): boolean { return !!cleanCardInput(this.model?.card_number || '') && !this.cardMasked; }
  get canRegenerate(): boolean {
    return !this.disabled && !this.shebaMasked && !!this.model?.account_number && !this.accountMasked && !!this.model?.bank_name;
  }
  get issues(): BankFieldIssue[] {
    if (!this.model) return [];
    return bankFieldIssues(this.model, this.initialModel);
  }
  get blockingIssues(): BankFieldIssue[] {
    return this.issues.filter(i => i.level === 'block');
  }
  get cardBlocking(): boolean {
    return this.blockingIssues.some(i => i.code === 'card_invalid');
  }

  /** مدل از بیرون عوض شد (بارگذاری پرونده، پاک کردن فرم) → نمایش و چک از نو */
  ngOnInit(): void {
    this.netSub = this.networkStatus.state$.subscribe(() => this.cdr.markForCheck());
    if (this.companyId) {
      this.refreshInquiryStatus();
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if ('companyId' in changes) {
      this.refreshInquiryStatus();
    }
    if ('expectedNationalCode' in changes || 'expectedBirthDate' in changes) {
      this.nationalMatchSeq++;
      this.nationalMatchResult = null;
      this.nationalMatchError = null;
      this.nationalMatchLoading = false;
      this.emitInquiryWarnings();
    }
  }

  ngDoCheck(): void {
    if (!this.model) return;
    const isNewModel = this.model !== this.lastModel;
    const shebaChanged = !isNewModel && this.model.sheba_number !== this.lastSheba;
    const cardChanged = !isNewModel && this.model.card_number !== this.lastCard;
    if (isNewModel || shebaChanged || cardChanged) {
      if (isNewModel) {
        this.clearAllInquiries();
      } else {
        if (shebaChanged) this.clearShebaInquiry();
        if (cardChanged) this.clearCardInquiry();
      }
      this.refreshFromModel();
      this.cdr.markForCheck();
    }
  }

  ngOnDestroy(): void {
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
    this.netSub?.unsubscribe();
  }

  onShebaInput(event: Event): void {
    const el = event.target as HTMLInputElement;
    const raw = el.value || '';
    const digitsBeforeCaret = extractShebaDigits(raw.slice(0, el.selectionStart ?? raw.length)).length;
    this.applyShebaDigits(extractShebaDigits(raw));
    el.value = this.shebaDisplay;
    const caret = this.caretAfterDigits(this.shebaDisplay, digitsBeforeCaret);
    try { el.setSelectionRange(caret, caret); } catch { /* نوع ورودی انتخاب ندارد */ }
  }

  onShebaPaste(event: ClipboardEvent): void {
    const text = shebaPasteText(event);
    if (text === null || this.shebaMasked) return;
    this.applyShebaDigits(extractShebaDigits(text));
    const el = event.target as HTMLInputElement | null;
    if (el) el.value = this.shebaDisplay;
  }

  onCardInput(event: Event): void {
    const el = event.target as HTMLInputElement;
    if (el.readOnly || this.cardMasked) return;
    const raw = el.value || '';
    const digitsBeforeCaret = cleanCardInput(raw.slice(0, el.selectionStart ?? raw.length)).length;
    this.applyCardDigits(cleanCardInput(raw));
    el.value = this.cardDisplay;
    const caret = this.caretAfterDigits(this.cardDisplay, digitsBeforeCaret);
    try { el.setSelectionRange(caret, caret); } catch { /* نوع ورودی انتخاب ندارد */ }
  }

  onCardPaste(event: ClipboardEvent): void {
    const el = event.target as HTMLInputElement | null;
    if (el?.readOnly || el?.disabled || this.cardMasked) return;
    event.preventDefault();
    const text = event.clipboardData?.getData('text') ?? '';
    this.applyCardDigits(cleanCardInput(text));
    if (el) el.value = this.cardDisplay;
  }

  onAccountInput(event: Event): void {
    const el = event.target as HTMLInputElement;
    this.applyAccount(el.value || '');
    el.value = this.model.account_number || '';
  }

  onAccountPaste(event: ClipboardEvent): void {
    const el = event.target as HTMLInputElement | null;
    if (el?.readOnly || this.accountMasked) return;
    event.preventDefault();
    this.applyAccount(event.clipboardData?.getData('text') ?? '');
    if (el) el.value = this.model.account_number || '';
  }

  onBankSelected(name: string): void {
    this.model.bank_name = name;
    this.syncShebaFromAccount();
    this.emitChanged();
  }

  regenerateSheba(): void {
    if (!this.model.bank_name) {
      this.toast.show('warning', 'اول بانک را انتخاب کنید.');
      return;
    }
    const acc = validateAccountNumber(this.model.account_number);
    if (!acc.isValid) {
      this.toast.show('warning', acc.errorMessage || 'شماره حساب درست نیست.');
      return;
    }
    if (this.syncShebaFromAccount()) {
      this.toast.show('success', `شبا از روی حساب ${this.model.bank_name} ساخته شد.`);
      this.emitChanged();
    } else {
      this.toast.show('error', 'از این شماره حساب شبا ساخته نمی‌شود.');
    }
  }

  copySheba(): void {
    this.copy('sheba', shebaCopyText(this.model.sheba_number), 'شبا (۲۴ رقم بی IR) کپی شد.');
  }

  copyAccount(): void {
    if (!this.canCopyAccount) return;
    this.copy('account', this.model.account_number || '', 'شماره حساب کپی شد.');
  }

  copyCard(): void {
    if (!this.canCopyCard) return;
    this.copy('card', cleanCardInput(this.model.card_number || ''), 'شماره کارت کپی شد.');
  }

  /** کپی دستی (Ctrl+C) از کادر کارت فقط ۱۶ رقم بی فاصله را بدهد */
  onCardCopyEvent(event: ClipboardEvent): void {
    if (this.cardMasked) return;
    const text = cleanCardInput(this.model?.card_number || '');
    if (!text || !event.clipboardData) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', text);
  }

  /** کپی دستی (Ctrl+C) از کادر شبا هم فقط ۲۴ رقم را بدهد */
  onShebaCopyEvent(event: ClipboardEvent): void {
    const text = shebaCopyText(this.model.sheba_number);
    if (!text || !event.clipboardData) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', text);
  }

  canLookup(kind: BankInquiryKind): boolean {
    if (!this.showInquiryButtons || !this.isOnline || this.inquiryLoading[kind]) return false;
    return kind === 'iban' ? !!this.validUnmaskedSheba : (this.showCard && !!this.validUnmaskedCard);
  }

  async lookup(kind: BankInquiryKind, refresh = false): Promise<void> {
    const cid = this.companyId;
    if (!cid || !this.bankInquiry || !this.showInquiryButtons || !this.isOnline || this.inquiryLoading[kind]) return;
    if (refresh && !this.inquiryStatus.can_refresh) return;
    const value = kind === 'iban' ? this.validUnmaskedSheba : this.validUnmaskedCard;
    if (!value) return;

    const seq = ++this.lookupSeq[kind];
    this.inquiryLoading[kind] = true;
    delete this.inquiryErrors[kind];
    this.cdr.markForCheck();

    try {
      const res = await this.bankInquiry.lookup({
        kind,
        value,
        companyId: cid,
        origin: 'form',
        refresh,
        expectedName: this.expectedName
      });
      if (seq !== this.lookupSeq[kind]) return;
      this.inquiryResults[kind] = res;
      delete this.inquiryErrors[kind];
      if (kind === 'iban') {
        this.nationalMatchResult = null;
        this.nationalMatchError = null;
      }
    } catch (err: any) {
      if (seq !== this.lookupSeq[kind]) return;
      delete this.inquiryResults[kind];
      this.inquiryErrors[kind] = err?.detail || 'استعلام انجام نشد؛ دوباره تلاش کنید';
    } finally {
      if (seq === this.lookupSeq[kind]) {
        this.inquiryLoading[kind] = false;
        this.emitInquiryWarnings();
        this.cdr.markForCheck();
      }
    }
  }

  async matchNationalCode(): Promise<void> {
    const cid = this.companyId;
    const nc = (this.expectedNationalCode || '').trim();
    const bd = (this.expectedBirthDate || '').trim();
    if (!cid || !this.bankInquiry || !this.canShowNationalMatch || !this.isOnline || this.nationalMatchLoading) return;

    const seq = ++this.nationalMatchSeq;
    this.nationalMatchLoading = true;
    this.nationalMatchError = null;
    this.cdr.markForCheck();

    try {
      const res = await this.bankInquiry.matchNationalCode({
        iban: this.validUnmaskedSheba,
        nationalCode: normalizeDigits(nc),
        birthDate: normalizeDigits(bd),
        companyId: cid
      });
      if (seq !== this.nationalMatchSeq) return;
      this.nationalMatchResult = res;
      this.nationalMatchError = null;
    } catch (err: any) {
      if (seq !== this.nationalMatchSeq) return;
      this.nationalMatchResult = null;
      this.nationalMatchError = err?.detail || 'استعلام انجام نشد؛ دوباره تلاش کنید';
    } finally {
      if (seq === this.nationalMatchSeq) {
        this.nationalMatchLoading = false;
        this.emitInquiryWarnings();
        this.cdr.markForCheck();
      }
    }
  }

  applyResultIban(): void {
    const res = this.inquiryResults.card;
    if (!res?.iban || this.disabled || this.shebaMasked || this.model?.sheba_number?.trim()) return;
    const digits = extractShebaDigits(res.iban);
    if (!digits) return;
    const v = validateSheba(digits);
    this.validation = v;
    this.shebaDisplay = v.formattedDigits || formatShebaDigitsDisplay(digits);
    this.model.sheba_number = this.storeForm(digits);
    if (v.bank && !this.model.bank_name) this.model.bank_name = v.bank.name;
    this.lastSheba = this.model.sheba_number;
    this.emitInquiryWarnings();
    this.emitChanged();
  }

  applyResultAccount(kind: BankInquiryKind): void {
    const res = this.inquiryResults[kind];
    if (!res?.account_number || this.disabled || !this.showAccount || this.accountMasked || this.model?.account_number?.trim()) return;
    const clean = normalizeDigits(res.account_number).replace(/\D/g, '').substring(0, MAX_ACCOUNT_DIGITS);
    if (!clean) return;
    this.model.account_number = clean;
    this.emitChanged();
  }

  applyLineAccount(line: BankInquiryLine): void {
    if (line.kind === 'iban' || line.kind === 'card') {
      this.applyResultAccount(line.kind);
    }
  }

  refreshLine(line: BankInquiryLine): void {
    if (line.kind === 'iban' || line.kind === 'card') {
      void this.lookup(line.kind, true);
    }
  }

  private applyShebaDigits(digits: string): void {
    this.clearShebaInquiry();
    if (!digits) {
      this.model.sheba_number = '';
      this.validation = null;
      this.shebaDisplay = '';
    } else {
      const res = validateSheba(digits);
      this.validation = res;
      this.shebaDisplay = res.formattedDigits || digits;
      this.model.sheba_number = this.storeForm(digits);
      if (res.bank) this.model.bank_name = res.bank.name;
      if (res.isValid && res.accountNumber && !this.accountMasked) this.model.account_number = res.accountNumber;
    }
    this.lastSheba = this.model.sheba_number;
    this.emitChanged();
  }

  private applyAccount(raw: string): void {
    if (this.accountMasked) return;
    this.model.account_number = normalizeDigits(raw).replace(/\D/g, '').substring(0, MAX_ACCOUNT_DIGITS);
    this.syncShebaFromAccount();
    this.emitChanged();
  }

  private applyCardDigits(digits: string): void {
    if (this.disabled || this.cardMasked) return;
    this.clearCardInquiry();
    const clean = cleanCardInput(digits);
    this.model.card_number = clean;
    this.cardDisplay = formatCardDisplay(clean);
    this.cardBank = clean.length >= 6 ? getBankFromCard(clean) : null;
    this.lastCard = this.model.card_number;
    this.emitChanged();
  }

  /** حساب درست + بانک → شبا؛ true یعنی شبا ساخته و در مدل گذاشته شد */
  private syncShebaFromAccount(): boolean {
    if (this.shebaMasked || !this.model.bank_name) return false;
    if (!validateAccountNumber(this.model.account_number).isValid) return false;
    const generated = generateShebaFromAccount(this.model.bank_name, this.model.account_number);
    if (!generated) return false;
    const digits = extractShebaDigits(generated);
    const nextValue = this.storeForm(digits);
    if (nextValue !== this.model.sheba_number) {
      this.clearShebaInquiry();
    }
    this.model.sheba_number = nextValue;
    this.validation = validateSheba(digits);
    this.shebaDisplay = this.validation.formattedDigits || digits;
    this.lastSheba = this.model.sheba_number;
    return true;
  }

  private refreshFromModel(): void {
    const isNewModel = this.model !== this.lastModel;
    this.lastModel = this.model;
    this.lastSheba = this.model.sheba_number;
    this.lastCard = this.model.card_number;

    if (isNewModel) {
      this.initialModel = {
        card_number: this.model.card_number ?? null,
        sheba_number: this.model.sheba_number ?? null,
        bank_name: this.model.bank_name ?? null,
        account_number: this.model.account_number ?? null
      };
    }

    const raw = this.model.sheba_number || '';
    if (isMasked(raw)) {
      this.validation = null;
      this.shebaDisplay = raw.replace(/^IR/i, '');
    } else {
      const digits = extractShebaDigits(raw);
      this.validation = digits ? validateSheba(digits) : null;
      this.shebaDisplay = digits ? (this.validation?.formattedDigits || formatShebaDigitsDisplay(digits)) : '';
    }

    const rawCard = this.model.card_number || '';
    if (isMasked(rawCard)) {
      this.cardDisplay = rawCard;
      this.cardBank = null;
    } else {
      const cardDigits = cleanCardInput(rawCard);
      this.cardDisplay = cardDigits ? formatCardDisplay(cardDigits) : '';
      this.cardBank = cardDigits.length >= 6 ? getBankFromCard(cardDigits) : null;
    }
  }

  private storeForm(digits: string): string {
    return this.shebaFormat === 'digits' ? digits : `IR${digits}`;
  }

  private caretAfterDigits(display: string, digitCount: number): number {
    let seen = 0;
    for (let i = 0; i < display.length; i++) {
      if (seen >= digitCount) return i;
      if (/\d/.test(display[i])) seen++;
    }
    return display.length;
  }

  private copy(kind: 'sheba' | 'account' | 'card', text: string, okMessage: string): void {
    if (!text) return;
    const done = () => {
      this.copied = kind;
      this.toast.show('success', okMessage);
      if (this.copiedTimer) clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => { this.copied = null; this.cdr.markForCheck(); }, COPIED_FEEDBACK_MS);
      this.cdr.markForCheck();
    };
    if (!navigator?.clipboard?.writeText) {
      this.toast.show('warning', 'مرورگر اجازهٔ کپی نداد.');
      return;
    }
    navigator.clipboard.writeText(text).then(done).catch(() => this.toast.show('warning', 'مرورگر اجازهٔ کپی نداد.'));
  }

  private refreshInquiryStatus(): void {
    const cid = this.companyId;
    const seq = ++this.statusSeq;
    if (!cid || !this.bankInquiry) {
      this.inquiryStatus = { ...EMPTY_INQUIRY_STATUS };
      this.cdr.markForCheck();
      return;
    }
    this.inquiryStatus = this.bankInquiry.statusFor(cid) ?? { ...EMPTY_INQUIRY_STATUS };
    void this.bankInquiry.loadStatus(cid).then(st => {
      if (seq !== this.statusSeq || cid !== this.companyId) return;
      this.inquiryStatus = st ?? { ...EMPTY_INQUIRY_STATUS };
      this.cdr.markForCheck();
    }).catch(() => {
      if (seq !== this.statusSeq) return;
      this.inquiryStatus = { ...EMPTY_INQUIRY_STATUS };
      this.cdr.markForCheck();
    });
  }

  private clearShebaInquiry(): void {
    this.lookupSeq.iban++;
    this.nationalMatchSeq++;
    const hadAny = !!(this.inquiryResults.iban || this.inquiryErrors.iban || this.nationalMatchResult || this.nationalMatchError);
    delete this.inquiryResults.iban;
    delete this.inquiryErrors.iban;
    this.inquiryLoading.iban = false;
    this.nationalMatchResult = null;
    this.nationalMatchError = null;
    this.nationalMatchLoading = false;
    if (hadAny) this.emitInquiryWarnings();
  }

  private clearCardInquiry(): void {
    this.lookupSeq.card++;
    const hadAny = !!(this.inquiryResults.card || this.inquiryErrors.card);
    delete this.inquiryResults.card;
    delete this.inquiryErrors.card;
    this.inquiryLoading.card = false;
    if (hadAny) this.emitInquiryWarnings();
  }

  private clearAllInquiries(): void {
    this.clearShebaInquiry();
    this.clearCardInquiry();
  }

  private emitInquiryWarnings(): void {
    this.inquiryWarningsChange.emit(this.saveWarnings);
    this.emitInquiryOwner();
  }

  private lastInquiryOwner = '';
  private emitInquiryOwner(): void {
    const owner = this.inquiryOwnerName;
    if (owner === this.lastInquiryOwner) return;
    this.lastInquiryOwner = owner;
    this.inquiryOwnerChange.emit(owner);
  }

  private hasCardShebaMismatch(kind: BankInquiryKind, res: BankInquiryResult): boolean {
    if (kind !== 'card') return false;
    const boxSheba = this.validUnmaskedSheba;
    const resultSheba = cleanShebaInput(res.iban || '');
    return !!boxSheba && !!resultSheba && boxSheba !== resultSheba;
  }

  private extractResultWarnings(kind: BankInquiryKind, res: BankInquiryResult): string[] {
    return summarizeInquiryResult(res, { cardShebaMismatch: this.hasCardShebaMismatch(kind, res) }).warnings;
  }

  private formatCacheSuffix(checkedAt: string | null): string {
    const day = checkedAt ? toShamsiDay(checkedAt) : '';
    return day ? ` · استعلام قبلی — ${faDigits(day)}` : ' · استعلام قبلی';
  }

  private buildLookupLine(kind: BankInquiryKind, res: BankInquiryResult): BankInquiryLine {
    const { tone, icon, text, title } = summarizeInquiryResult(res, { cardShebaMismatch: this.hasCardShebaMismatch(kind, res) });
    return {
      key: `${kind}-result`,
      kind,
      tone,
      icon,
      text,
      title,
      canPutIban: kind === 'card' && !this.disabled && !this.shebaMasked && !this.model?.sheba_number?.trim() && !!cleanShebaInput(res.iban || ''),
      canPutAccount: !this.disabled && this.showAccount && !this.accountMasked && !this.model?.account_number?.trim() && !!normalizeDigits(res.account_number || '').replace(/\D/g, ''),
      canRefresh: this.showInquiryButtons && !!res.from_cache && !!this.inquiryStatus.can_refresh
    };
  }

  private buildNationalMatchLine(res: BankNationalCodeMatch): BankInquiryLine {
    const base = res.matched ? 'کد ملی با شبا میخواند' : 'کد ملی با شبا نمیخواند';
    const text = base + (res.from_cache ? this.formatCacheSuffix(res.checked_at) : '');
    return {
      key: 'national-result',
      kind: 'national_code',
      tone: res.matched ? 'success' : 'warn',
      icon: res.matched ? 'check' : 'alert-triangle',
      text,
      title: text
    };
  }

  private emitChanged(): void {
    this.cdr.markForCheck();
    this.changed.emit();
    // شبای تازه نام کارت استعلام‌شده را روشن یا خاموش می‌کند
    this.emitInquiryOwner();
  }
}
