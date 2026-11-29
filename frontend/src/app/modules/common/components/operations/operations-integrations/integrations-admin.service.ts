import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpContext, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../../../../environments/environment';
import { SKIP_GLOBAL_ERROR_TOAST } from '../../../../../core/error/error.interceptor';
import { SKIP_OFFLINE } from '../../../../../core/interceptors/offline.interceptor';

export interface ProviderTodaySummary {
  paid: number;
  cached: number;
}

export interface IntegrationProviderSummary {
  code: string;
  label_fa: string;
  description_fa: string;
  enabled: boolean;
  fake_mode: boolean;
  base: string;
  base_label: string;
  last_test_at: string | null;
  last_test_ok: boolean | null;
  last_test_message: string;
  today: ProviderTodaySummary;
}

export interface IntegrationProvidersResponse {
  results: IntegrationProviderSummary[];
}

export interface IntegrationSecretField {
  name: string;
  label_fa: string;
}

export interface IntegrationSettings {
  code: string;
  label_fa: string;
  description_fa: string;
  enabled: boolean;
  base: string;
  base_labels: Record<string, string>;
  default_bases: Record<string, string>;
  bases: Record<string, string>;
  fake_mode: boolean;
  daily_cap: number;
  user_daily_cap: number;
  secret_fields: IntegrationSecretField[];
  secrets: Record<string, boolean>;
  last_test_at: string | null;
  last_test_ok: boolean | null;
  last_test_message: string;
  updated_at: string | null;
  updated_by_name: string;
}

export interface IntegrationSettingsUpdate {
  enabled?: boolean;
  base?: string;
  bases?: Record<string, string>;
  fake_mode?: boolean;
  daily_cap?: number;
  user_daily_cap?: number;
  secrets?: Record<string, string | null>;
}

export interface IntegrationTestResult {
  ok: boolean;
  message: string;
  last_test_at: string | null;
  /** آزمایش با مقدارهای ذخیره‌نشدهٔ فرم بوده و چیزی ذخیره نشده */
  preview?: boolean;
}

export interface JibitBalanceItem {
  type: string;
  currency: string;
  amount: number;
}

export interface JibitCompanyUsage {
  company_id: number | null;
  company_name: string;
  paid: number;
  cached: number;
  price_rials: number;
}

export interface JibitKindUsage {
  kind: string;
  paid: number;
  cached: number;
  price_rials: number;
}

export interface JibitDailyServiceItem {
  service: string;
  persian_name: string;
  count: number;
}

export interface JibitUsageResponse {
  balances: JibitBalanceItem[];
  balances_error?: string;
  balance_labels: Record<string, string>;
  today: {
    paid: number;
    cached: number;
    by_company: JibitCompanyUsage[];
    by_kind: JibitKindUsage[];
  };
  jibit_daily: {
    services: JibitDailyServiceItem[];
    error?: string;
  };
  fake_mode: boolean;
}

export interface IntegrationCallsQuery {
  provider?: string;
  company?: number | string;
  user?: number | string;
  outcome?: string;
  kind?: string;
  origin?: string;
  date_from?: string;
  date_to?: string;
  search?: string;
  ordering?: string;
  page?: number;
  page_size?: number;
}

export interface IntegrationCallItem {
  id: number;
  provider: string;
  company_id: number | null;
  company_name: string;
  user_id: number | null;
  user_name: string;
  kind: string;
  value: string;
  outcome: string;
  error_code: string;
  charged: boolean;
  price_rials: number | null;
  track_id: string;
  duration_ms: number | null;
  origin: string;
  created_at: string;
}

export interface IntegrationCallsResponse {
  count: number;
  results: IntegrationCallItem[];
}

export interface IntegrationsAdminError {
  status: number;
  detail: string;
}

export const OUTCOME_LABELS: Record<string, string> = {
  success: 'موفق',
  cached: 'از حافظه',
  not_found: 'پیدا نشد',
  error: 'خطا',
  timeout: 'بی‌جواب',
  fake: 'آزمایشی',
  limit: 'سقف پر شد',
};

export const ORIGIN_LABELS: Record<string, string> = {
  form: 'فرم',
  batch: 'دستهٔ پرداخت',
  tool: 'ابزار شبا',
  admin: 'مدیر',
};

export const KIND_LABELS: Record<string, string> = {
  iban: 'شبا',
  card: 'کارت',
  iban_national: 'تطبیق کد ملی',
};

const OUTCOME_BADGE_CLASSES: Record<string, string> = {
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  cached: 'bg-sky-50 text-sky-700 border-sky-200',
  not_found: 'bg-amber-50 text-amber-800 border-amber-200',
  error: 'bg-rose-50 text-rose-700 border-rose-200',
  timeout: 'bg-rose-50 text-rose-700 border-rose-200',
  fake: 'bg-purple-50 text-purple-700 border-purple-200',
  limit: 'bg-amber-50 text-amber-800 border-amber-200',
};

export function outcomeLabel(code: string | null | undefined): string {
  if (!code) return '—';
  return OUTCOME_LABELS[code] ?? code;
}

export function originLabel(code: string | null | undefined): string {
  if (!code) return '—';
  return ORIGIN_LABELS[code] ?? code;
}

export function kindLabel(code: string | null | undefined): string {
  if (!code) return '—';
  return KIND_LABELS[code] ?? code;
}

export function outcomeBadgeClass(code: string | null | undefined): string {
  return (code && OUTCOME_BADGE_CLASSES[code]) || 'bg-slate-100 text-slate-700 border-slate-200';
}

const FAILED_MESSAGE = 'درخواست انجام نشد؛ دوباره تلاش کنید';

export function toIntegrationsAdminError(err: unknown): IntegrationsAdminError {
  if (err instanceof HttpErrorResponse) {
    const body = err.error && typeof err.error === 'object' ? err.error : {};
    const detail = typeof body.detail === 'string' && body.detail.trim()
      ? body.detail.trim()
      : FAILED_MESSAGE;
    return { status: err.status, detail };
  }
  return { status: 0, detail: FAILED_MESSAGE };
}

/**
 * سرویس مدیریت سامانه‌های خارجی در مرکز عملیات (آنلاین، بدون صف آفلاین).
 */
@Injectable({ providedIn: 'root' })
export class IntegrationsAdminService {
  private readonly http = inject(HttpClient);
  private readonly base = `${environment.apiUrl}/integrations/admin`;
  private readonly ctx = () => new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true);

  async getProviders(): Promise<IntegrationProvidersResponse> {
    try {
      return await firstValueFrom(
        this.http.get<IntegrationProvidersResponse>(`${this.base}/providers/`, { context: this.ctx() })
      );
    } catch (err) {
      throw toIntegrationsAdminError(err);
    }
  }

  async getSettings(code: string): Promise<IntegrationSettings> {
    try {
      return await firstValueFrom(
        this.http.get<IntegrationSettings>(`${this.base}/${encodeURIComponent(code)}/settings/`, {
          context: this.ctx(),
        })
      );
    } catch (err) {
      throw toIntegrationsAdminError(err);
    }
  }

  async updateSettings(code: string, payload: IntegrationSettingsUpdate): Promise<IntegrationSettings> {
    try {
      return await firstValueFrom(
        this.http.post<IntegrationSettings>(
          `${this.base}/${encodeURIComponent(code)}/settings/`,
          payload,
          { context: this.ctx() }
        )
      );
    } catch (err) {
      throw toIntegrationsAdminError(err);
    }
  }

  /** با changes خالی تنظیمات ذخیره‌شده آزمایش می‌شود؛ وگرنه مقدارهای فرم، بدون ذخیره. */
  async testConnection(code: string, changes: IntegrationSettingsUpdate = {}): Promise<IntegrationTestResult> {
    try {
      return await firstValueFrom(
        this.http.post<IntegrationTestResult>(
          `${this.base}/${encodeURIComponent(code)}/test-connection/`,
          changes,
          { context: this.ctx() }
        )
      );
    } catch (err) {
      throw toIntegrationsAdminError(err);
    }
  }

  async getUsage(code: string): Promise<JibitUsageResponse> {
    try {
      return await firstValueFrom(
        this.http.get<JibitUsageResponse>(`${this.base}/${encodeURIComponent(code)}/usage/`, {
          context: this.ctx(),
        })
      );
    } catch (err) {
      throw toIntegrationsAdminError(err);
    }
  }

  async getCalls(query: IntegrationCallsQuery = {}): Promise<IntegrationCallsResponse> {
    let params = new HttpParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        params = params.set(key, String(value).trim());
      }
    }
    try {
      return await firstValueFrom(
        this.http.get<IntegrationCallsResponse>(`${this.base}/calls/`, {
          params,
          context: this.ctx(),
        })
      );
    } catch (err) {
      throw toIntegrationsAdminError(err);
    }
  }
}
