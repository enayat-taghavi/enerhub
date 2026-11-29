import { Injectable, inject, signal } from '@angular/core';
import { HttpClient, HttpContext, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';
import { SKIP_OFFLINE } from '../interceptors/offline.interceptor';
import { isServerUnreachable } from './server-reachability';
import { MISMATCH_CARD_IBAN, ownerNameMismatchText } from '../utils/bank-table.generated';
import { faDigits, toShamsiDay } from '../utils/date-utils';

/**
 * استعلام بانکی هسته (سامانه‌های خارجی، جیبیت) — طرح Documents/Bank_Inquiry_Jibit بخش ۵.۶ و ۵.۸.
 * هیچ درخواستی وارد صف آفلاین نمی‌شود (SKIP_OFFLINE): استعلام یا همان لحظه با اینترنت انجام می‌شود یا اصلاً.
 * اسم هیچ ماژولی این‌جا نیست؛ فرم‌ها نام موردانتظار و شرکت را می‌دهند.
 */
export type BankInquiryKind = 'iban' | 'card';
export type BankInquiryOrigin = 'form' | 'batch' | 'tool';
export type BankNameCompare = 'match' | 'near' | 'mismatch' | 'unknown';

export interface BankInquiryStatus {
  enabled: boolean;
  fake_mode: boolean;
  can_use: boolean;
  can_refresh: boolean;
}

export interface BankInquiryResult {
  kind: BankInquiryKind;
  value: string;
  from_cache: boolean;
  /** ISO؛ «استعلام قبلی — تاریخ» از همین ساخته می‌شود */
  checked_at: string | null;
  source: 'jibit' | 'derived' | 'fake' | string;
  fake: boolean;
  bank_code: string | null;
  bank_name: string;
  card_type: string;
  owners: string[];
  owner_name: string;
  account_number: string;
  iban: string;
  /** ACTIVE | BLOCK_WITH_DEPOSIT | BLOCK_WITHOUT_DEPOSIT | IDLE | UNKNOWN */
  status: string;
  status_fa: string;
  compare: BankNameCompare | null;
}

export interface BankNationalCodeMatch {
  matched: boolean;
  from_cache: boolean;
  checked_at: string | null;
  fake: boolean;
}

/** خطای قابل نمایش؛ detail همیشه فارسی است */
export interface BankInquiryError {
  status: number;
  detail: string;
  code?: string;
  category?: string;
}

const OFFLINE_MESSAGE = 'استعلام فقط با اینترنت';
const FAILED_MESSAGE = 'استعلام انجام نشد؛ دوباره تلاش کنید';
const NO_STATUS: BankInquiryStatus = { enabled: false, fake_mode: false, can_use: false, can_refresh: false };

/** وضعیت‌هایی که «حساب مسدود است» نشان می‌دهند */
export const BANK_BLOCKED_STATUSES: readonly string[] = ['BLOCK_WITH_DEPOSIT', 'BLOCK_WITHOUT_DEPOSIT'];
/** حساب راکد: همیشه هشدار */
export const BANK_IDLE_STATUS = 'IDLE';
const BANK_IDLE_TEXT = 'حساب راکد است';

export type BankInquiryTone = 'success' | 'warn' | 'error' | 'neutral' | 'fake';

export interface BankInquirySummary {
  tone: BankInquiryTone;
  icon: 'check' | 'alert-triangle' | 'info';
  text: string;
  title: string;
  /** هشدارهای همین جواب (مسدود، نام ناجور، کارت با شبای دیگر)؛ خالی = بی هشدار */
  warnings: string[];
}

/**
 * یک متن و رنگ برای جواب استعلام (فرم حساب بانکی و صفحهٔ پرداخت).
 * cardShebaMismatch: جواب کارت به شبای دیگری جز شبای حساب می‌رسد.
 */
export function summarizeInquiryResult(res: BankInquiryResult, opts: { cardShebaMismatch?: boolean } = {}): BankInquirySummary {
  const owner = (res.owner_name || '').trim();
  const isBlocked = BANK_BLOCKED_STATUSES.includes(res.status);
  const compareWarning = res.compare === 'near'
    ? `نام صاحب حساب «${owner}» به نام شخص نزدیک است`
    : res.compare === 'mismatch' ? ownerNameMismatchText(owner) : '';

  const parts: string[] = [];
  const warnings: string[] = [];
  let tone: BankInquiryTone = 'neutral';
  let icon: BankInquirySummary['icon'] = 'info';
  // حساب راکد همیشه هشدار است، حتی با نام جور (تصمیم کاربر ۶ آذر ۱۴۰۵)
  const isIdle = res.status === BANK_IDLE_STATUS;
  if (isBlocked) warnings.push('حساب مسدود است');
  if (isIdle) warnings.push(BANK_IDLE_TEXT);
  if (compareWarning) warnings.push(compareWarning);

  if (isBlocked) {
    parts.push('حساب مسدود است');
    tone = 'warn';
    icon = 'alert-triangle';
    if (compareWarning) parts.push(compareWarning);
  } else if (isIdle) {
    parts.push(owner ? `${BANK_IDLE_TEXT} — ${owner}` : BANK_IDLE_TEXT);
    tone = 'warn';
    icon = 'alert-triangle';
    if (compareWarning) parts.push(compareWarning);
  } else if (res.fake) {
    parts.push(`پاسخ آزمایشی — ${owner}`);
    tone = 'fake';
    if (compareWarning) {
      parts.push(compareWarning);
      tone = 'warn';
      icon = 'alert-triangle';
    }
  } else if (res.compare === 'match') {
    parts.push(`تأییدشده با بانک — ${owner}`);
    tone = 'success';
    icon = 'check';
  } else if (compareWarning) {
    parts.push(compareWarning);
    tone = 'warn';
    icon = 'alert-triangle';
  } else {
    parts.push(`صاحب حساب: ${owner}`);
  }

  if (opts.cardShebaMismatch) {
    parts.push(MISMATCH_CARD_IBAN);
    warnings.push(MISMATCH_CARD_IBAN);
    tone = 'warn';
    icon = 'alert-triangle';
  }

  let suffix = '';
  if (res.from_cache) {
    const day = res.checked_at ? toShamsiDay(res.checked_at) : '';
    suffix = day ? ` · استعلام قبلی — ${faDigits(day)}` : ' · استعلام قبلی';
  }
  const text = parts.join(' · ') + suffix;
  const title = isBlocked && res.status_fa
    ? (parts.length > 1 || suffix ? `${res.status_fa} — ${text}` : res.status_fa)
    : text;
  return { tone, icon, text, title, warnings };
}

export function toBankInquiryError(err: unknown): BankInquiryError {
  if (err instanceof HttpErrorResponse) {
    const body = (err.error && typeof err.error === 'object') ? err.error : {};
    const detail = typeof body.detail === 'string' && body.detail ? body.detail
      : (isServerUnreachable(err.status) ? OFFLINE_MESSAGE : FAILED_MESSAGE);
    return { status: err.status, detail, code: body.code, category: body.category };
  }
  return { status: 0, detail: FAILED_MESSAGE };
}

@Injectable({ providedIn: 'root' })
export class BankInquiryService {
  private readonly http = inject(HttpClient);
  private readonly base = `${environment.apiUrl}/integrations/jibit`;
  private readonly ctx = () => new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true);

  /** وضعیت هر شرکت (کلید = شناسهٔ شرکت)؛ خطا = همه خاموش، بی پاک‌کردن مقدار قبلی موفق */
  private readonly statusByCompany = signal<Record<number, BankInquiryStatus>>({});
  private readonly pending = new Map<number, Promise<BankInquiryStatus>>();

  /** مقدار همگام آخرین وضعیت شناخته‌شده (برای نمایش یا پنهان کردن دکمه‌ها) */
  statusFor(companyId: number | null | undefined): BankInquiryStatus {
    if (!companyId) return NO_STATUS;
    return this.statusByCompany()[companyId] ?? NO_STATUS;
  }

  /** وضعیت را از سرور می‌گیرد (هر شرکت یک بار در هر بار باز شدن برنامه، مگر force) */
  async loadStatus(companyId: number | null | undefined, force = false): Promise<BankInquiryStatus> {
    if (!companyId) return NO_STATUS;
    const known = this.statusByCompany()[companyId];
    if (known && !force) return known;
    const inflight = this.pending.get(companyId);
    if (inflight) return inflight;
    const run = firstValueFrom(this.http.get<BankInquiryStatus>(`${this.base}/status/`, {
      params: { company_id: String(companyId) }, context: this.ctx(),
    })).then(st => {
      this.statusByCompany.update(m => ({ ...m, [companyId]: st }));
      return st;
    }).catch(() => known ?? NO_STATUS).finally(() => this.pending.delete(companyId));
    this.pending.set(companyId, run);
    return run;
  }

  /** استعلام شبا یا کارت؛ refresh=true فقط با اجازهٔ «استعلام دوباره» (پولی). خطا: BankInquiryError */
  async lookup(input: {
    kind: BankInquiryKind; value: string; companyId: number; origin?: BankInquiryOrigin;
    refresh?: boolean; expectedName?: string | null;
  }): Promise<BankInquiryResult> {
    try {
      return await firstValueFrom(this.http.post<BankInquiryResult>(`${this.base}/lookup/`, {
        kind: input.kind, value: input.value, company_id: input.companyId, origin: input.origin ?? 'form',
        refresh: !!input.refresh, expected_name: input.expectedName?.trim() || null,
      }, { context: this.ctx() }));
    } catch (err) {
      throw toBankInquiryError(err);
    }
  }

  /** فقط جواب ذخیره‌شدهٔ استعلام (رایگان، بی تماس با بانک)؛ null = تا حالا استعلام نشده. خطا: BankInquiryError */
  async cached(input: {
    kind: BankInquiryKind; value: string; companyId: number; expectedName?: string | null;
  }): Promise<BankInquiryResult | null> {
    try {
      const body = await firstValueFrom(this.http.post<{ result: BankInquiryResult | null }>(`${this.base}/cached/`, {
        kind: input.kind, value: input.value, company_id: input.companyId,
        expected_name: input.expectedName?.trim() || null,
      }, { context: this.ctx() }));
      return body?.result ?? null;
    } catch (err) {
      throw toBankInquiryError(err);
    }
  }

  async matchNationalCode(input: {
    iban: string; nationalCode: string; birthDate: string; companyId: number;
  }): Promise<BankNationalCodeMatch> {
    try {
      return await firstValueFrom(this.http.post<BankNationalCodeMatch>(`${this.base}/match-national-code/`, {
        iban: input.iban, national_code: input.nationalCode, birth_date: input.birthDate, company_id: input.companyId,
      }, { context: this.ctx() }));
    } catch (err) {
      throw toBankInquiryError(err);
    }
  }

  /** «ثبت با وجود هشدار» پس از ذخیره؛ entityType همان نوع موجودیت سرور است (مثلاً personnel_profile) */
  async acknowledge(input: {
    entityType: string; entityId: number | string; warnings: string[]; companyId?: number | null; note?: string;
  }): Promise<void> {
    try {
      await firstValueFrom(this.http.post(`${this.base}/acknowledge/`, {
        entity_type: input.entityType, entity_id: input.entityId, warnings: input.warnings.slice(0, 10),
        company_id: input.companyId ?? null, note: input.note ?? '',
      }, { context: this.ctx() }));
    } catch (err) {
      throw toBankInquiryError(err);
    }
  }
}
