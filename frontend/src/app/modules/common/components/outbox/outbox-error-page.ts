import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { LoadingSkeletonComponent } from '../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { CommandCenterComponent } from '../../../../shared/components/command-center/command-center.component';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { formatOutboxTime, outboxRowTitle } from '../../../../shared/components/outbox/outbox-labels';
import { OfflineSyncService } from '../../../../core/services/offline-sync.service';
import { ActiveCompanyService } from '../../../../core/services/active-company.service';
import { StateService } from '../../../../core/services/state.service';
import { SyncErrorEntry } from '../../../../core/services/offline-db';
import { getModuleRegistry } from '../../../../core/modules/module-registry.service';

/** فیلدهایی که کاربر نمی‌بیند یا ویرایش نمی‌کند (شناسه‌ها و کلیدهای فنی) */
const HIDDEN_KEYS = new Set([
  'id', 'sync_id', 'base_updated_at', 'company', 'company_id', 'account', 'section', 'project',
]);

export function isTechnicalOutboxKey(key: string): boolean {
  return HIDDEN_KEYS.has(key) || key.endsWith('_id') || key.endsWith('_upload_id');
}

export interface OutboxField {
  key: string;
  label: string;
  type: 'string' | 'number';
  editable: boolean;
  original: string;
  /** مقدار سرور هنگام تداخل 409 (فقط خواندنی) */
  serverValue?: string;
  error?: string;
}

/**
 * ویرایش یک کار ردشده (طرح آفلاین‌محور، گام ۷): فیلدهای متنی و عددی بدنه ویرایش می‌شوند
 * و فقط فیلدهای تغییر‌کرده با retryError دوباره فرستاده می‌شوند؛ فایل‌های کار را سرویس نگه می‌دارد.
 */
@Component({
  selector: 'app-outbox-error-page',
  standalone: true,
  imports: [CommonModule, FormsModule, CommandCenterComponent, ActionButtonComponent, LoadingSkeletonComponent],
  templateUrl: './outbox-error-page.html',
})
export class OutboxErrorPageComponent implements OnInit {
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private sync = inject(OfflineSyncService);
  private cdr = inject(ChangeDetectorRef);
  private confirm = inject(ConfirmDialogService, { optional: true });
  private activeCompany = inject(ActiveCompanyService, { optional: true });
  private state = inject(StateService, { optional: true });
  private toast = inject(ToastService, { optional: true });

  loading = true;
  notFound = false;
  /** خواندن صندوق از دستگاه شکست خورد (با «نبود مورد» یکی نیست) */
  loadFailed = false;
  saving = false;
  entry: SyncErrorEntry | null = null;
  scope = '';
  id = 0;
  title = '';
  companyName = '';
  time = '';
  fields: OutboxField[] = [];
  values: Record<string, string> = {};
  hasConflict = false;

  async ngOnInit(): Promise<void> {
    this.scope = this.route.snapshot.paramMap.get('scope') || '';
    this.id = Number(this.route.snapshot.paramMap.get('id'));
    await this.load();
  }

  private labelsFa(): Record<string, string> {
    const out: Record<string, string> = {};
    try {
      for (const mod of getModuleRegistry().getAllModules()) {
        Object.assign(out, mod.extensions?.offlineSync?.outboxFieldLabelsFa || {});
      }
    } catch {
      // رجیستری در دسترس نیست: برچسب‌ها همان نام فیلد می‌مانند
    }
    return out;
  }

  async load(): Promise<void> {
    let found: SyncErrorEntry | undefined;
    this.loading = true;
    this.loadFailed = false;
    this.notFound = false;
    try {
      const all = await this.sync.getAllErrors((this.scope || 'all') as any);
      found = all.find((e) => e.id === this.id && (!this.scope || !e.appScope || e.appScope === this.scope));
    } catch {
      this.loading = false;
      this.loadFailed = true;
      this.cdr.markForCheck();
      return;
    }
    this.loading = false;
    if (!found) {
      this.notFound = true;
      this.cdr.markForCheck();
      return;
    }
    this.entry = found;
    this.title = outboxRowTitle(found, this.state?.appState);
    this.time = formatOutboxTime(found.failedAt);
    const c = this.activeCompany?.availableCompanies?.find((x) => String(x.id) === String(found!.companyId));
    this.companyName = c?.name || '';

    const labels = this.labelsFa();
    const body = found.body && typeof found.body === 'object' ? found.body : {};
    const resp = found.serverResponse && typeof found.serverResponse === 'object' ? found.serverResponse : {};
    const server = resp.server_record && typeof resp.server_record === 'object' ? resp.server_record : null;
    this.hasConflict = !!server;
    this.fields = [];
    for (const [key, v] of Object.entries(body)) {
      if (key.startsWith('_') || isTechnicalOutboxKey(key)) continue;
      if (typeof v !== 'string' && typeof v !== 'number') continue;
      const err = (resp as any)[key];
      this.fields.push({
        key,
        label: labels[key] || key,
        type: typeof v === 'number' ? 'number' : 'string',
        editable: true,
        original: String(v),
        serverValue: server && server[key] !== undefined && server[key] !== null ? String(server[key]) : undefined,
        error: Array.isArray(err) ? String(err[0] ?? '') : typeof err === 'string' ? err : undefined,
      });
      this.values[key] = String(v);
    }
    this.cdr.markForCheck();
  }

  /** فقط فیلدهای تغییر‌کرده؛ عددی‌ها دوباره عدد می‌شوند (null ⇒ مقدار نامعتبر) */
  changedFields(): Record<string, string | number> | null {
    const out: Record<string, string | number> = {};
    let ok = true;
    for (const f of this.fields) {
      const cur = this.values[f.key] ?? '';
      if (cur === f.original) continue;
      if (f.type === 'number') {
        const n = Number(cur);
        if (cur.trim() === '' || !Number.isFinite(n)) {
          f.error = 'عدد معتبر وارد کنید';
          ok = false;
          continue;
        }
        out[f.key] = n;
      } else {
        out[f.key] = cur;
      }
    }
    return ok ? out : null;
  }

  async onSend(): Promise<void> {
    if (!this.entry || this.saving) return;
    const changed = this.changedFields();
    if (!changed) {
      this.cdr.markForCheck();
      return;
    }
    this.saving = true;
    try {
      await this.sync.retryError(this.id, (this.entry.appScope || this.scope) as any, Object.keys(changed).length ? changed : undefined);
      await this.router.navigate(['/app/outbox']);
    } catch (e) {
      console.error('[Outbox] retry with edits failed:', e);
      this.toast?.error('ارسال انجام نشد؛ تغییرها روی دستگاه ماند');
    } finally {
      this.saving = false;
      this.cdr.markForCheck();
    }
  }

  async onDiscard(): Promise<void> {
    if (!this.entry || !this.confirm) return;
    const ok = await this.confirm.open({
      title: 'کنار گذاشتن این خطا',
      message: 'این درخواست رد شده است. با کنار گذاشتن، تغییر و فایل‌های آن برای همیشه از این دستگاه پاک می‌شود.',
      confirmText: 'کنار گذاشتن',
      cancelText: 'انصراف',
      type: 'danger',
    });
    if (ok !== true) return;
    try {
      await this.sync.deleteError(this.id, (this.entry.appScope || this.scope) as any);
      await this.router.navigate(['/app/outbox']);
    } catch (e) {
      console.error('[Outbox] deleteError failed:', e);
      this.toast?.error('کنار گذاشتن انجام نشد؛ مورد در صندوق ماند');
    }
  }

  goBack(): void {
    void this.router.navigate(['/app/outbox']);
  }
}
