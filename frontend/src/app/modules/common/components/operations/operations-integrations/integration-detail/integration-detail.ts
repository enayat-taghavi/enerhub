import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  OnDestroy,
  OnInit,
  QueryList,
  ViewChildren,
  computed,
  inject,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { ActiveCompanyService } from '../../../../../../core/services/active-company.service';
import { NetworkStatusService } from '../../../../../../core/services/network-status.service';
import { normalizeDigits, toGregorianDay } from '../../../../../../core/utils/date-utils';
import { ActionButtonComponent } from '../../../../../../shared/components/action-button/action-button.component';
import { CommandCenterComponent } from '../../../../../../shared/components/command-center/command-center.component';
import { ConfirmDialogService } from '../../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import {
  DataTableComponent,
  PageEvent,
  SortState,
  TableColumnDirective,
} from '../../../../../../shared/components/data-table/data-table.component';
import { DateInputComponent } from '../../../../../../shared/components/date-input/date-input.component';
import { LoadingSkeletonComponent } from '../../../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { ToastService } from '../../../../../../shared/components/toast/toast.component';
import { ToggleSwitchComponent } from '../../../../../../shared/components/toggle-switch/toggle-switch.component';
import { SvgIconDirective } from '../../../../../../shared/icons/svg-icon.directive';
import { FaNumberPipe } from '../../../../../../shared/pipes/fa-number.pipe';
import { PersianDatePipe } from '../../../../../../shared/pipes/persian-date.pipe';
import {
  IntegrationCallItem,
  IntegrationSecretField,
  IntegrationSettings,
  IntegrationSettingsUpdate,
  IntegrationsAdminError,
  IntegrationsAdminService,
  KIND_LABELS,
  ORIGIN_LABELS,
  OUTCOME_LABELS,
  kindLabel,
  originLabel,
  outcomeBadgeClass,
  outcomeLabel,
} from '../integrations-admin.service';
import { JibitPanelComponent } from '../jibit-panel/jibit-panel';

const CAP_MIN = 0;
const CAP_MAX = 100000;
const CAP_ERROR_MSG = 'سقف روزانه باید عددی از ۰ تا ۱۰۰۰۰۰ باشد';
const SINGLE_VALUE_FILTER_KEYS = ['company', 'outcome', 'kind', 'origin'] as const;

@Component({
  selector: 'app-integration-detail',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ActionButtonComponent,
    CommandCenterComponent,
    DataTableComponent,
    TableColumnDirective,
    DateInputComponent,
    LoadingSkeletonComponent,
    ToggleSwitchComponent,
    SvgIconDirective,
    FaNumberPipe,
    PersianDatePipe,
    JibitPanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './integration-detail.html',
})
export class IntegrationDetailComponent implements OnInit, OnDestroy {
  private readonly admin = inject(IntegrationsAdminService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly activeCompanyService = inject(ActiveCompanyService, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  private readonly network = NetworkStatusService.getInstance();

  @ViewChildren('secretInput') secretInputEls?: QueryList<ElementRef<HTMLInputElement>>;

  readonly code = signal<string>('');
  readonly settings = signal<IntegrationSettings | null>(null);
  readonly isLoading = signal<boolean>(true);
  readonly loadError = signal<string | null>(null);

  readonly formEnabled = signal<boolean>(false);
  readonly formFakeMode = signal<boolean>(false);
  readonly formBase = signal<string>('');
  readonly formBases = signal<Record<string, string>>({});
  readonly formDailyCap = signal<string>('0');
  readonly formUserDailyCap = signal<string>('0');

  // مقادیر محرمانه هرگز در سیگنال، قالب، حافظهٔ مرورگر یا لاگ قرار نمی‌گیرند
  private secretDrafts: Record<string, string> = {};
  private readonly secretHasTyped = signal<boolean>(false);

  readonly isSaving = signal<boolean>(false);
  readonly saveSuccess = signal<string | null>(null);
  readonly saveError = signal<string | null>(null);
  readonly capErrors = signal<{ daily_cap?: string; user_daily_cap?: string }>({});

  readonly isTesting = signal<boolean>(false);
  readonly testFeedback = signal<{ ok: boolean; message: string; last_test_at: string | null } | null>(null);
  readonly clearingSecret = signal<string | null>(null);
  readonly resettingBase = signal<string | null>(null);

  readonly calls = signal<IntegrationCallItem[]>([]);
  readonly callsTotal = signal<number>(0);
  readonly callsPage = signal<number>(1);
  readonly callsPageSize = 20;
  readonly callsSort = signal<SortState>({ key: 'created_at', direction: 'desc' });
  readonly callsFilters = signal<Record<string, string>>({});
  readonly callsLoading = signal<boolean>(false);
  readonly callsError = signal<string | null>(null);
  readonly copiedTrackId = signal<string | null>(null);

  readonly companyOptions = signal<{ label: string; value: string }[]>([]);
  readonly outcomeOptions = Object.entries(OUTCOME_LABELS).map(([value, label]) => ({ value, label }));
  readonly kindOptions = Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label }));
  readonly originOptions = Object.entries(ORIGIN_LABELS).map(([value, label]) => ({ value, label }));

  readonly baseKeys = computed<string[]>(() => {
    const s = this.settings();
    if (!s) return [];
    const keys = Object.keys(s.base_labels || {});
    if (keys.length > 0) return keys;
    return Object.keys(s.default_bases || {});
  });

  readonly filterDateFrom = computed<string | null>(() => {
    const raw = this.callsFilters()['date_from'];
    return raw ? toGregorianDay(raw) || null : null;
  });

  readonly filterDateTo = computed<string | null>(() => {
    const raw = this.callsFilters()['date_to'];
    return raw ? toGregorianDay(raw) || null : null;
  });

  readonly getOutcomeLabel = outcomeLabel;
  readonly getOriginLabel = originLabel;
  readonly getKindLabel = kindLabel;
  readonly getOutcomeBadgeClass = outcomeBadgeClass;

  private routeSub?: Subscription;
  private companiesSub?: Subscription;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private copyTimer: ReturnType<typeof setTimeout> | null = null;
  private networkOnline = signal<boolean>(this.network.isOnline);

  readonly online = this.networkOnline.asReadonly();

  ngOnInit(): void {
    const netSub = this.network.state$.subscribe(() => {
      this.networkOnline.set(this.network.isOnline);
    });
    this.destroyRef.onDestroy(() => netSub.unsubscribe());

    if (this.activeCompanyService) {
      this.syncCompanyOptionsFromList(this.activeCompanyService.availableCompanies || []);
      if (this.activeCompanyService.availableCompanies$) {
        this.companiesSub = this.activeCompanyService.availableCompanies$.subscribe((list) => {
          this.syncCompanyOptionsFromList(list || []);
        });
      }
      if (!(this.activeCompanyService.availableCompanies || []).length && typeof this.activeCompanyService.loadAvailableCompanies === 'function') {
        this.activeCompanyService.loadAvailableCompanies().subscribe();
      }
    }

    if (this.route.paramMap) {
      this.routeSub = this.route.paramMap.subscribe((params) => {
        const nextCode = params.get('code') || '';
        if (nextCode && nextCode !== this.code()) {
          this.code.set(nextCode);
          void this.loadAll();
        }
      });
    } else {
      const initialCode = this.route.snapshot?.paramMap?.get('code') || '';
      if (initialCode) {
        this.code.set(initialCode);
        void this.loadAll();
      }
    }
  }

  ngOnDestroy(): void {
    this.routeSub?.unsubscribe();
    this.companiesSub?.unsubscribe();
    if (this.searchTimer) clearTimeout(this.searchTimer);
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.secretDrafts = {};
  }

  async loadAll(): Promise<void> {
    await Promise.all([this.loadSettings(), this.loadCalls()]);
  }

  async loadSettings(): Promise<void> {
    const providerCode = this.code();
    if (!providerCode) return;
    this.isLoading.set(true);
    this.loadError.set(null);
    try {
      const res = await this.admin.getSettings(providerCode);
      this.settings.set(res);
      this.syncFormFromSettings(res);
      this.clearSecretInputs();
    } catch (err) {
      this.loadError.set((err as IntegrationsAdminError)?.detail || 'درخواست انجام نشد؛ دوباره تلاش کنید');
    } finally {
      this.isLoading.set(false);
    }
  }

  private syncFormFromSettings(s: IntegrationSettings): void {
    this.formEnabled.set(!!s.enabled);
    this.formFakeMode.set(!!s.fake_mode);
    this.formBase.set(s.base || '');
    const keys = Object.keys(s.base_labels || {});
    const fallbackKeys = keys.length > 0 ? keys : Object.keys(s.default_bases || {});
    const basesMap: Record<string, string> = {};
    for (const k of fallbackKeys) {
      basesMap[k] = s.bases?.[k] || s.default_bases?.[k] || '';
    }
    this.formBases.set(basesMap);
    this.formDailyCap.set(String(s.daily_cap ?? 0));
    this.formUserDailyCap.set(String(s.user_daily_cap ?? 0));
    this.capErrors.set({});
  }

  onBaseUrlInput(key: string, value: string): void {
    this.formBases.update((curr) => ({ ...curr, [key]: value }));
    this.saveSuccess.set(null);
    this.saveError.set(null);
  }

  onSecretInput(name: string, event: Event): void {
    const val = (event.target as HTMLInputElement)?.value ?? '';
    if (val) {
      this.secretDrafts[name] = val;
    } else {
      delete this.secretDrafts[name];
    }
    this.recomputeSecretHasTyped();
    this.saveSuccess.set(null);
    this.saveError.set(null);
  }

  private recomputeSecretHasTyped(): void {
    this.secretHasTyped.set(
      Object.values(this.secretDrafts).some((v) => v.trim().length > 0)
    );
  }

  private clearSecretInputs(): void {
    this.secretDrafts = {};
    this.secretHasTyped.set(false);
    this.secretInputEls?.forEach((el) => {
      if (el.nativeElement) {
        el.nativeElement.value = '';
      }
    });
  }

  private parseCap(raw: string): number | null {
    const cleaned = normalizeDigits(String(raw ?? '')).trim();
    if (!/^\d+$/.test(cleaned)) return null;
    const n = Number(cleaned);
    if (!Number.isInteger(n) || n < CAP_MIN || n > CAP_MAX) return null;
    return n;
  }

  private buildChangedPayload(): { payload: IntegrationSettingsUpdate; valid: boolean } {
    const s = this.settings();
    if (!s) return { payload: {}, valid: false };

    const errs: { daily_cap?: string; user_daily_cap?: string } = {};
    const dailyCap = this.parseCap(this.formDailyCap());
    const userDailyCap = this.parseCap(this.formUserDailyCap());
    if (dailyCap === null) errs.daily_cap = CAP_ERROR_MSG;
    if (userDailyCap === null) errs.user_daily_cap = CAP_ERROR_MSG;
    this.capErrors.set(errs);
    if (errs.daily_cap || errs.user_daily_cap || dailyCap === null || userDailyCap === null) {
      return { payload: {}, valid: false };
    }

    const payload: IntegrationSettingsUpdate = this.connectionChanges();
    if (this.formEnabled() !== s.enabled) {
      payload.enabled = this.formEnabled();
    }
    if (dailyCap !== s.daily_cap) {
      payload.daily_cap = dailyCap;
    }
    if (userDailyCap !== s.user_daily_cap) {
      payload.user_daily_cap = userDailyCap;
    }

    return { payload, valid: true };
  }

  /** تغییرهای ذخیره‌نشدهٔ اتصال (حالت آزمایشی، آدرس، کلیدها)؛ برای ذخیره و برای آزمایش پیش از ذخیره. */
  private connectionChanges(): IntegrationSettingsUpdate {
    const s = this.settings();
    if (!s) return {};
    const payload: IntegrationSettingsUpdate = {};
    if (this.formFakeMode() !== s.fake_mode) {
      payload.fake_mode = this.formFakeMode();
    }
    if (this.formBase() !== s.base) {
      payload.base = this.formBase();
    }

    const basesChanges: Record<string, string> = {};
    for (const k of this.baseKeys()) {
      const savedVal = (s.bases?.[k] || s.default_bases?.[k] || '').trim();
      const currVal = (this.formBases()[k] ?? '').trim();
      if (currVal !== savedVal) {
        const defVal = (s.default_bases?.[k] || '').trim();
        basesChanges[k] = currVal === '' || currVal === defVal ? '' : currVal;
      }
    }
    if (Object.keys(basesChanges).length > 0) {
      payload.bases = basesChanges;
    }

    const secretsChanges: Record<string, string> = {};
    for (const field of s.secret_fields || []) {
      const raw = (this.secretDrafts[field.name] ?? '').trim();
      if (raw.length > 0) {
        secretsChanges[field.name] = raw;
      }
    }
    if (Object.keys(secretsChanges).length > 0) {
      payload.secrets = secretsChanges;
    }
    return payload;
  }

  hasPendingChanges(): boolean {
    const s = this.settings();
    if (!s) return false;
    if (this.secretHasTyped()) return true;
    if (this.formEnabled() !== s.enabled) return true;
    if (this.formFakeMode() !== s.fake_mode) return true;
    if (this.formBase() !== s.base) return true;
    if (String(s.daily_cap ?? 0) !== normalizeDigits(this.formDailyCap()).trim()) return true;
    if (String(s.user_daily_cap ?? 0) !== normalizeDigits(this.formUserDailyCap()).trim()) return true;
    for (const k of this.baseKeys()) {
      const savedVal = (s.bases?.[k] || s.default_bases?.[k] || '').trim();
      const currVal = (this.formBases()[k] ?? '').trim();
      if (currVal !== savedVal) return true;
    }
    return false;
  }

  async save(): Promise<void> {
    if (this.isSaving()) return;
    const s = this.settings();
    if (!s) return;

    this.saveSuccess.set(null);
    this.saveError.set(null);

    const { payload, valid } = this.buildChangedPayload();
    if (!valid) return;
    if (Object.keys(payload).length === 0) return;

    this.isSaving.set(true);
    try {
      const connectionChanged = Object.keys(this.connectionChanges()).length > 0;
      if (connectionChanged) {
        const test = await this.testConnection();
        if (!test?.ok) {
          const confirmed = await this.confirmDialog.open({
            title: 'اتصال برقرار نشد',
            message: `${test?.message || 'آزمایش اتصال انجام نشد'}. با این حال ذخیره شود؟`,
            type: 'warning',
            confirmText: 'ذخیره',
            cancelText: 'انصراف',
          });
          if (confirmed !== true) return;
        }
      }
      const updated = await this.admin.updateSettings(s.code, payload);
      this.settings.set(updated);
      this.syncFormFromSettings(updated);
      this.clearSecretInputs();
      this.saveSuccess.set('تنظیمات ذخیره شد');
      this.toast.success('تنظیمات ذخیره شد');
      // نتیجهٔ آزمایشِ همین مقدارها، حالا برای تنظیمات ذخیره‌شده ثبت شود
      if (connectionChanged) void this.testConnection();
    } catch (err) {
      const detail = (err as IntegrationsAdminError)?.detail || 'درخواست انجام نشد؛ دوباره تلاش کنید';
      this.saveError.set(detail);
      this.toast.error(detail);
    } finally {
      this.isSaving.set(false);
    }
  }

  async resetBase(key: string): Promise<void> {
    const s = this.settings();
    if (!s || this.resettingBase()) return;
    this.saveSuccess.set(null);
    this.saveError.set(null);
    this.resettingBase.set(key);
    try {
      const updated = await this.admin.updateSettings(s.code, { bases: { [key]: '' } });
      this.settings.set(updated);
      const nextUrl = updated.bases?.[key] || updated.default_bases?.[key] || '';
      this.formBases.update((curr) => ({ ...curr, [key]: nextUrl }));
      this.saveSuccess.set('تنظیمات ذخیره شد');
      this.toast.success('تنظیمات ذخیره شد');
    } catch (err) {
      const detail = (err as IntegrationsAdminError)?.detail || 'درخواست انجام نشد؛ دوباره تلاش کنید';
      this.saveError.set(detail);
      this.toast.error(detail);
    } finally {
      this.resettingBase.set(null);
    }
  }

  async clearSecret(field: IntegrationSecretField): Promise<void> {
    const s = this.settings();
    if (!s || this.clearingSecret()) return;
    const confirmed = await this.confirmDialog.open({
      title: 'پاک کردن کلید',
      message: 'کلید ذخیره‌شده پاک شود؟',
      type: 'danger',
      confirmText: 'پاک کردن',
      cancelText: 'انصراف',
    });
    if (confirmed !== true) return;

    this.saveSuccess.set(null);
    this.saveError.set(null);
    this.clearingSecret.set(field.name);
    try {
      const updated = await this.admin.updateSettings(s.code, {
        secrets: { [field.name]: null },
      });
      this.settings.set(updated);
      delete this.secretDrafts[field.name];
      this.recomputeSecretHasTyped();
      this.secretInputEls?.forEach((el) => {
        if (el.nativeElement?.dataset['secretInput'] === field.name) {
          el.nativeElement.value = '';
        }
      });
      this.saveSuccess.set('تنظیمات ذخیره شد');
      this.toast.success('تنظیمات ذخیره شد');
    } catch (err) {
      const detail = (err as IntegrationsAdminError)?.detail || 'درخواست انجام نشد؛ دوباره تلاش کنید';
      this.saveError.set(detail);
      this.toast.error(detail);
    } finally {
      this.clearingSecret.set(null);
    }
  }

  /** با مقدارهای فعلی فرم آزمایش می‌کند (اگر تغییر نکرده‌اند، تنظیمات ذخیره‌شده را). */
  async testConnection(): Promise<{ ok: boolean; message: string } | null> {
    const providerCode = this.code();
    if (!providerCode || this.isTesting()) return null;
    this.isTesting.set(true);
    try {
      const res = await this.admin.testConnection(providerCode, this.connectionChanges());
      if (res.preview) {
        this.testFeedback.set({ ok: res.ok, message: `${res.message} (با مقدارهای ذخیره‌نشده)`, last_test_at: null });
      } else {
        this.testFeedback.set(res);
        this.settings.update((curr) =>
          curr
            ? {
                ...curr,
                last_test_ok: res.ok,
                last_test_message: res.message,
                last_test_at: res.last_test_at,
              }
            : curr
        );
      }
      return { ok: res.ok, message: res.message };
    } catch (err) {
      const detail = (err as IntegrationsAdminError)?.detail || 'درخواست انجام نشد؛ دوباره تلاش کنید';
      this.testFeedback.set({ ok: false, message: detail, last_test_at: null });
      return { ok: false, message: detail };
    } finally {
      this.isTesting.set(false);
    }
  }

  async loadCalls(): Promise<void> {
    const providerCode = this.code();
    if (!providerCode) return;
    this.callsLoading.set(true);
    this.callsError.set(null);

    const f = this.callsFilters();
    const s = this.callsSort();
    const ordering = s.key ? (s.direction === 'desc' ? `-${s.key}` : s.key) : '-created_at';
    const dateFrom = f['date_from'] ? toGregorianDay(f['date_from']) : '';
    const dateTo = f['date_to'] ? toGregorianDay(f['date_to']) : '';

    try {
      const res = await this.admin.getCalls({
        provider: providerCode,
        company: f['company'] || undefined,
        outcome: f['outcome'] || undefined,
        kind: f['kind'] || undefined,
        origin: f['origin'] || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        search: f['track_id']?.trim() || undefined,
        ordering,
        page: this.callsPage(),
        page_size: this.callsPageSize,
      });
      this.calls.set(res?.results ?? []);
      this.callsTotal.set(res?.count ?? 0);
      this.mergeCompaniesFromCalls(res?.results ?? []);
    } catch (err) {
      this.callsError.set((err as IntegrationsAdminError)?.detail || 'درخواست انجام نشد؛ دوباره تلاش کنید');
    } finally {
      this.callsLoading.set(false);
    }
  }

  onCallsSort(sort: SortState): void {
    this.callsSort.set(sort);
    this.callsPage.set(1);
    void this.loadCalls();
  }

  onCallsFilters(nextRaw: Record<string, string>): void {
    const prev = this.callsFilters();
    const next: Record<string, string> = { ...nextRaw };
    for (const key of SINGLE_VALUE_FILTER_KEYS) {
      const raw = (next[key] || '').trim();
      if (raw.includes(',')) {
        const prevVal = (prev[key] || '').trim();
        const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
        const picked = parts.find((p) => p !== prevVal) ?? parts[parts.length - 1] ?? '';
        if (picked) next[key] = picked;
        else delete next[key];
      }
    }
    this.callsFilters.set(next);
    this.callsPage.set(1);
    void this.loadCalls();
  }

  onCallsFiltersCleared(): void {
    this.callsFilters.set({});
    this.callsSort.set({ key: 'created_at', direction: 'desc' });
    this.callsPage.set(1);
    void this.loadCalls();
  }

  onCallsPage(ev: PageEvent): void {
    this.callsPage.set(ev.page);
    void this.loadCalls();
  }

  setSingleFilter(key: string, value: string): void {
    const next = { ...this.callsFilters() };
    const clean = (value || '').trim();
    if (clean) {
      next[key] = clean;
    } else {
      delete next[key];
    }
    this.callsFilters.set(next);
    this.callsPage.set(1);
    void this.loadCalls();
  }

  onTrackIdInput(value: string): void {
    const next = { ...this.callsFilters() };
    const clean = (value || '').trim();
    if (clean) {
      next['track_id'] = value;
    } else {
      delete next['track_id'];
    }
    this.callsFilters.set(next);
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.callsPage.set(1);
      void this.loadCalls();
    }, 300);
  }

  copyTrackId(trackId: string): void {
    if (!trackId) return;
    const markCopied = () => {
      this.copiedTrackId.set(trackId);
      this.toast.success('شناسهٔ پیگیری کپی شد');
      if (this.copyTimer) clearTimeout(this.copyTimer);
      this.copyTimer = setTimeout(() => {
        this.copiedTrackId.set(null);
      }, 2000);
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(trackId).then(markCopied).catch(() => {
        this.toast.warning('مرورگر اجازهٔ کپی نداد');
      });
    } else {
      this.toast.warning('مرورگر اجازهٔ کپی نداد');
    }
  }

  goBack(): void {
    void this.router.navigate(['/app/operations/integrations']);
  }

  private syncCompanyOptionsFromList(companies: { id: number; name: string }[]): void {
    if (!companies.length) return;
    const map = new Map<string, string>();
    for (const opt of this.companyOptions()) {
      map.set(opt.value, opt.label);
    }
    for (const c of companies) {
      if (c?.id != null && c.name) {
        map.set(String(c.id), c.name);
      }
    }
    this.companyOptions.set(
      Array.from(map.entries()).map(([value, label]) => ({ value, label }))
    );
  }

  private mergeCompaniesFromCalls(rows: IntegrationCallItem[]): void {
    const map = new Map<string, string>();
    for (const opt of this.companyOptions()) {
      map.set(opt.value, opt.label);
    }
    let changed = false;
    for (const r of rows) {
      if (r.company_id != null && r.company_name && !map.has(String(r.company_id))) {
        map.set(String(r.company_id), r.company_name);
        changed = true;
      }
    }
    if (changed) {
      this.companyOptions.set(
        Array.from(map.entries()).map(([value, label]) => ({ value, label }))
      );
    }
  }
}
