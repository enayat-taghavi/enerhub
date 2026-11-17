import { Injectable, inject } from '@angular/core';
import { HttpContext, HttpErrorResponse } from '@angular/common/http';
import { Observable } from 'rxjs';
import { ApiService } from '../../../core/api/api.service';
import { Paginated } from '../../../core/models/api-response.model';
import { SKIP_OFFLINE } from '../../../core/interceptors/offline.interceptor';
import { SKIP_GLOBAL_ERROR_TOAST } from '../../../core/error/error.interceptor';
import { isServerUnreachable } from '../../../core/services/server-reachability';

export type EnrollmentStatus = 'pending' | 'verified' | 'expired' | 'voided';

export interface EnrollmentRequest {
  id: number;
  keyno: string;
  province: string;
  name: string;
  city_name: string;
  address: string;
  usage_type: string;
  mobile: string;
  status: EnrollmentStatus;
  status_display: string;
  channel: 'staff' | 'subscriber';
  requested_at: string;
  expires_at: string | null;
  verified_at: string | null;
  remaining_attempts: number;
  resend_count: number;
  last_sent_at: string;
  next_resend_at: string | null;
  last_error_code: string;
  created_by_name: string;
}

export interface ResendResult {
  request: EnrollmentRequest;
  remaining_resends: number;
  next_resend_after: number;
}

export interface KarvarAccountState {
  configured: boolean;
  backend: 'simulator' | 'real' | string;
  username?: string;
  is_active?: boolean;
  has_password?: boolean;
  last_check_at?: string | null;
  last_check_ok?: boolean | null;
  last_error_code?: string;
  last_synced_at?: string | null;
  updated_at?: string;
}

export interface EnrollmentListQuery {
  page: number;
  page_size: number;
  status?: EnrollmentStatus | '';
  search?: string;
}

export type TargetContract = 'residential' | 'greenhouse';
export type ImportStatus = 'pending' | 'running' | 'done' | 'failed';

/** یک بار ورود فایل فهرست مشترکین هدف (api/energy/targets/imports/) */
export interface TargetImportBatch {
  id: number;
  contract: TargetContract;
  contract_display: string;
  file_name: string;
  file_size: number;
  status: ImportStatus;
  status_display: string;
  progress: number;
  attempts: number;
  rows_total: number;
  rows_ok: number;
  rows_error: number;
  warnings_count: number;
  targets_created: number;
  targets_updated: number;
  targets_unchanged: number;
  consumption_created: number;
  consumption_updated: number;
  consumption_unchanged: number;
  unknown_columns: string[];
  error_message: string;
  created_by_name: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  /** فقط در پاسخ بارگذاری: شماره‌ی دسته‌ی پیشینِ همین فایل */
  same_file_batch?: number | null;
}

export interface ImportRowIssue {
  row: number;
  keyno: string;
  level: 'error' | 'warning';
  message: string;
}

export interface TargetImportDetail extends TargetImportBatch {
  errors: ImportRowIssue[];
}

export interface TargetImportPage extends Paginated<TargetImportBatch> {
  active: TargetImportBatch | null;
}

/** وضعیت ثبت مشترک هدف: تحت پوشش (ثبت تأییدشده)، درخواست در جریان، ثبت‌نشده */
export type TargetRegistration = 'covered' | 'pending' | 'none';

/** ردیف فهرست مشترکین هدف (بدون موبایل و نشانی) */
export interface TargetRow {
  id: number;
  keyno: string;
  name: string;
  contract: TargetContract;
  contract_display: string;
  region_code: number | null;
  region_name: string;
  usage_code: number | null;
  usage_type: string;
  area_kind: '' | 'urban' | 'rural';
  area_kind_display: string;
  last_reading: string | null;
  registration: TargetRegistration;
}

export interface TargetConsumption {
  year: number;
  month: number;
  /** مترمکعب، رشته‌ی اعشاری سرور */
  volume_m3: string;
}

export interface TargetRequestSummary {
  id: number;
  status: EnrollmentStatus;
  status_display: string;
  channel: 'staff' | 'subscriber';
  requested_at: string;
  verified_at: string | null;
}

export interface TargetDetail extends TargetRow {
  mobile: string;
  village: string;
  read_frequency: string;
  address: string;
  unit_count: number | null;
  meter_capacity: number | null;
  max_hourly: string | null;
  activity_type: string;
  floor_area: number | null;
  support_org: string;
  gas_status: number | null;
  bill_id: string;
  zone: number | null;
  consumption_start: string | null;
  created_at: string;
  updated_at: string;
  consumptions: TargetConsumption[];
  requests: TargetRequestSummary[];
}

/** فیلترهای فهرست و خروجی (همه اختیاری؛ رشته‌ی خالی یعنی بدون فیلتر) */
export interface TargetFilters {
  search?: string;
  contract?: TargetContract | '';
  region?: string;
  usage?: string;
  area?: 'urban' | 'rural' | '';
  registration?: TargetRegistration | '';
}

export interface TargetOption {
  code: number;
  name: string;
  count: number;
}

export interface TargetOptions {
  regions: TargetOption[];
  usages: TargetOption[];
}

export interface CoverageRow {
  /** null: ردیف «نامشخص» (مشترک بی‌ناحیه یا بی‌نوع مصرف) */
  code: number | null;
  name: string;
  targets: number;
  covered: number;
  percent: number | null;
}

/** شاخص ۱ پیوست ۳ قرارداد (api/energy/targets/coverage/) */
export interface Coverage {
  until: string | null;
  total: { targets: number; covered: number; percent: number | null };
  contracts: { contract: TargetContract; label: string; targets: number; covered: number; percent: number | null }[];
  regions: CoverageRow[];
  usages: CoverageRow[];
  registered_outside: number;
}

export type ExportStatus = 'pending' | 'running' | 'done' | 'failed';

/** خروجی اکسل فهرست هدف در پس‌زمینه (فقط برای سازنده‌اش) */
export interface TargetExportJob {
  id: number;
  status: ExportStatus;
  status_display: string;
  progress: number;
  total_rows: number;
  rows_written: number;
  file_size: number;
  error_message: string;
  created_at: string;
  finished_at: string | null;
  file_available: boolean;
}

/** فقط فیلترهای پرشده، برای پارامتر درخواست */
export function targetFilterParams(filters: TargetFilters): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(filters)) {
    const text = String(value ?? '').trim();
    if (text) out[key] = text;
  }
  return out;
}

/** خطای خوانده‌شده از پاسخ سرور: `{error, message, remaining_attempts?, retry_after?, request?}` یا خطای اعتبارسنجی DRF */
export interface EnergyError {
  /** کد خطای کاروران یا ما (مثلاً `WRONG_OTP`)؛ برای خطای شبکه `OFFLINE` */
  code: string;
  message: string;
  remainingAttempts?: number;
  retryAfter?: number;
  request?: EnrollmentRequest;
  /** پیام هر فیلد (خطای اعتبارسنجی) */
  fields: Record<string, string>;
}

/**
 * همه‌ی کارهای این ماژول برخط‌اند: ثبت، تأیید و ارسال دوباره پیامک واقعی به مشترک می‌فرستند و نباید در صف آفلاین
 * بمانند تا ساعت‌ها بعد اجرا شوند؛ داده‌ی مشترکین هم در کش آفلاین دستگاه نگه داشته نمی‌شود.
 */
const ONLINE_ONLY = () => new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true);

/** کلاینت مشترک API ماژول انرژی (پنل کارکنان؛ پرتال مشترکین هم از همین استفاده می‌کند) */
@Injectable({ providedIn: 'root' })
export class EnergyApiService {
  private api = inject(ApiService);

  listEnrollments(query: EnrollmentListQuery): Observable<Paginated<EnrollmentRequest>> {
    const params: Record<string, unknown> = { page: query.page, page_size: query.page_size };
    if (query.status) params['status'] = query.status;
    if (query.search) params['search'] = query.search;
    return this.api.get<Paginated<EnrollmentRequest>>('energy/enrollments', params, { context: ONLINE_ONLY() });
  }

  getEnrollment(id: number): Observable<EnrollmentRequest> {
    return this.api.get<EnrollmentRequest>(`energy/enrollments/${id}`, undefined, { context: ONLINE_ONLY() });
  }

  submit(keyno: string, mobile?: string): Observable<EnrollmentRequest> {
    const body: Record<string, string> = { keyno };
    if (mobile) body['mobile'] = mobile;
    return this.api.post<EnrollmentRequest>('energy/enrollments', body, { context: ONLINE_ONLY() });
  }

  verify(id: number, otp: string): Observable<EnrollmentRequest> {
    return this.api.post<EnrollmentRequest>(`energy/enrollments/${id}/verify`, { otp }, { context: ONLINE_ONLY() });
  }

  resend(id: number): Observable<ResendResult> {
    return this.api.post<ResendResult>(`energy/enrollments/${id}/resend`, {}, { context: ONLINE_ONLY() });
  }

  syncStatuses(): Observable<{ changed: number; skipped?: boolean }> {
    return this.api.post<{ changed: number; skipped?: boolean }>('energy/enrollments/sync', {}, { context: ONLINE_ONLY() });
  }

  getAccount(): Observable<KarvarAccountState> {
    return this.api.get<KarvarAccountState>('energy/karvar-account', undefined, { context: ONLINE_ONLY() });
  }

  saveAccount(body: { username: string; password?: string; is_active: boolean }): Observable<KarvarAccountState> {
    return this.api.put<KarvarAccountState>('energy/karvar-account', body, { context: ONLINE_ONLY() });
  }

  /** سابقه‌ی دسته‌ها؛ active دسته‌ی در جریان شرکت است، جدا از صفحه‌بندی */
  listTargetImports(page: number, pageSize: number): Observable<TargetImportPage> {
    return this.api.get<TargetImportPage>('energy/targets/imports', { page, page_size: pageSize },
      { context: ONLINE_ONLY() });
  }

  getTargetImport(id: number): Observable<TargetImportDetail> {
    return this.api.get<TargetImportDetail>(`energy/targets/imports/${id}`, undefined, { context: ONLINE_ONLY() });
  }

  /** بارگذاری فایل اکسل فهرست هدف؛ پردازش در پس‌زمینه‌ی سرور است (پاسخ ۲۰۲ با دسته‌ی در صف) */
  uploadTargets(contract: TargetContract, file: File): Observable<TargetImportBatch> {
    const form = new FormData();
    form.append('contract', contract);
    form.append('file', file, file.name);
    return this.api.post<TargetImportBatch>('energy/targets/imports', form, { context: ONLINE_ONLY() });
  }

  testAccount(): Observable<KarvarAccountState> {
    return this.api.post<KarvarAccountState>('energy/karvar-account/test', {}, { context: ONLINE_ONLY() });
  }

  // ---------------------------------------------------------------- مشترکین هدف و پوشش

  listTargets(page: number, pageSize: number, filters: TargetFilters): Observable<Paginated<TargetRow>> {
    return this.api.get<Paginated<TargetRow>>('energy/targets',
      { page, page_size: pageSize, ...targetFilterParams(filters) }, { context: ONLINE_ONLY() });
  }

  targetOptions(): Observable<TargetOptions> {
    return this.api.get<TargetOptions>('energy/targets/options', undefined, { context: ONLINE_ONLY() });
  }

  getTarget(id: number): Observable<TargetDetail> {
    return this.api.get<TargetDetail>(`energy/targets/${id}`, undefined, { context: ONLINE_ONLY() });
  }

  /** until: تاریخ میلادی YYYY-MM-DD برای گزارش شش‌ماهه */
  coverage(until?: string | null): Observable<Coverage> {
    return this.api.get<Coverage>('energy/targets/coverage', until ? { until } : undefined, { context: ONLINE_ONLY() });
  }

  startTargetExport(filters: TargetFilters): Observable<TargetExportJob> {
    return this.api.post<TargetExportJob>('energy/targets/exports', targetFilterParams(filters),
      { context: ONLINE_ONLY() });
  }

  getTargetExport(id: number): Observable<TargetExportJob> {
    return this.api.get<TargetExportJob>(`energy/targets/exports/${id}`, undefined, { context: ONLINE_ONLY() });
  }

  downloadTargetExport(id: number): Observable<Blob> {
    return this.api.download(`energy/targets/exports/${id}/download`, undefined, { context: ONLINE_ONLY() });
  }
}

const OFFLINE_MESSAGE = 'سرور در دسترس نیست؛ پس از برقراری اتصال دوباره تلاش کنید.';

function firstText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length) return firstText(value[0]);
  return '';
}

/** خواندن یکسان خطای پاسخ سرور برای همه‌ی صفحه‌های ماژول */
export function readEnergyError(err: unknown, fallback = 'انجام کار ناموفق بود؛ دوباره تلاش کنید.'): EnergyError {
  const http = err instanceof HttpErrorResponse ? err : null;
  if (!http) return { code: 'UNKNOWN', message: fallback, fields: {} };
  if (isServerUnreachable(http.status)) return { code: 'OFFLINE', message: OFFLINE_MESSAGE, fields: {} };
  const body = (http.error && typeof http.error === 'object') ? http.error as Record<string, unknown> : {};
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(body)) {
    if (['error', 'message', 'detail', 'code', 'remaining_attempts', 'retry_after', 'request'].includes(key)) continue;
    const text = firstText(value);
    if (text) fields[key] = text;
  }
  const message = firstText(body['message']) || firstText(body['detail']) || Object.values(fields)[0] || fallback;
  return {
    code: firstText(body['error']) || firstText(body['code']) || `HTTP_${http.status}`,
    message,
    remainingAttempts: typeof body['remaining_attempts'] === 'number' ? body['remaining_attempts'] as number : undefined,
    retryAfter: typeof body['retry_after'] === 'number' ? body['retry_after'] as number : undefined,
    request: body['request'] && typeof body['request'] === 'object' ? body['request'] as EnrollmentRequest : undefined,
    fields,
  };
}
