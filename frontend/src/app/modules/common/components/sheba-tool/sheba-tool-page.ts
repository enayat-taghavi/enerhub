import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { CommandCenterComponent } from '../../../../shared/components/command-center/command-center.component';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { BankAccountFieldsComponent, BankAccountModel } from '../../../../shared/components/bank-account-fields/bank-account-fields.component';
import { FileUploadComponent } from '../../../../shared/components/file-upload/file-upload.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { ApiService } from '../../../../core/api/api.service';
import { ActiveCompanyService } from '../../../../core/services/active-company.service';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';
import { isServerUnreachable } from '../../../../core/services/server-reachability';
import { FileOutputService } from '../../../../core/platform/file-output';
import { faNumber } from '../../../../core/utils/fa-number';

export const SHEBA_TOOL_TEMPLATE_ENDPOINT = 'sheba-tool/template';
export const SHEBA_TOOL_CONVERT_ENDPOINT = 'sheba-tool/convert';

/** پیام فارسی خطای پاسخ فایل (بدنهٔ خطا هم Blob است) */
async function blobErrorMessage(e: unknown, fallback: string): Promise<string> {
  const err = e as HttpErrorResponse;
  if (err && isServerUnreachable(err.status)) return 'به سرور دسترسی نیست؛ اتصال را بررسی کنید و دوباره بفرستید.';
  try {
    if (err?.error instanceof Blob) {
      const body = JSON.parse(await err.error.text());
      return body?.detail || fallback;
    }
    return (err?.error as { detail?: string })?.detail || fallback;
  } catch {
    return fallback;
  }
}

/**
 * «ساخت شبا» (منوی کاربر، برای همهٔ کاربران): تبدیل حساب ↔ شبا.
 * ورود دستی همان کادر مشترک بانک/حساب/شبای فرم‌هاست؛ اکسل گروهی با همان کد سرور (sheba_utils) تبدیل می‌شود.
 * هیچ چیز ذخیره نمی‌شود.
 */
@Component({
  selector: 'app-sheba-tool-page',
  standalone: true,
  imports: [CommandCenterComponent, ActionButtonComponent, BankAccountFieldsComponent, FileUploadComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './sheba-tool-page.html',
})
export class ShebaToolPageComponent {
  private api = inject(ApiService);
  private router = inject(Router);
  private cdr = inject(ChangeDetectorRef);
  private toast = inject(ToastService);
  private fileOutput = inject(FileOutputService);
  private navHistory = inject(NavigationHistoryService, { optional: true });
  private activeCompany = inject(ActiveCompanyService, { optional: true });

  get activeCompanyId(): number | null {
    return this.activeCompany?.activeCompanyId ?? null;
  }

  manual: BankAccountModel = { sheba_number: '', account_number: '', bank_name: '' };
  downloadingTemplate = false;
  converting = false;
  selectedFile: File | null = null;
  /** خلاصهٔ آخرین تبدیل: «۸ از ۱۰ ردیف تبدیل شد» */
  summary = '';
  summaryHasErrors = false;

  clearManual(): void {
    this.manual = { sheba_number: '', account_number: '', bank_name: '' };
    this.cdr.markForCheck();
  }

  async downloadTemplate(): Promise<void> {
    if (this.downloadingTemplate) return;
    this.downloadingTemplate = true;
    this.cdr.markForCheck();
    try {
      const blob = await firstValueFrom(this.api.download(SHEBA_TOOL_TEMPLATE_ENDPOINT));
      await this.fileOutput.saveBlob(blob, 'نمونه-حساب-و-شبا.xlsx');
    } catch (e) {
      this.toast.error(await blobErrorMessage(e, 'نمونهٔ اکسل دریافت نشد.'));
    } finally {
      this.downloadingTemplate = false;
      this.cdr.markForCheck();
    }
  }

  async onFile(file: File): Promise<void> {
    this.selectedFile = file;
    this.summary = '';
    if (this.converting || !file) return;
    this.converting = true;
    this.cdr.markForCheck();
    const form = new FormData();
    form.append('file', file);
    try {
      const res = await firstValueFrom(this.api.downloadPostWithHeaders(SHEBA_TOOL_CONVERT_ENDPOINT, form));
      const total = Number(res.headers.get('X-Rows-Total') || 0);
      const ok = Number(res.headers.get('X-Rows-Ok') || 0);
      if (res.body) await this.fileOutput.saveBlob(res.body, 'نتیجه-حساب-و-شبا.xlsx');
      this.summaryHasErrors = ok < total;
      this.summary = this.summaryHasErrors
        ? `${faNumber(ok)} از ${faNumber(total)} ردیف تبدیل شد؛ ردیف‌های قرمز فایل نتیجه را ببینید.`
        : `هر ${faNumber(total)} ردیف تبدیل شد.`;
    } catch (e) {
      this.toast.error(await blobErrorMessage(e, 'فایل تبدیل نشد.'));
    } finally {
      this.converting = false;
      this.selectedFile = null;
      this.cdr.markForCheck();
    }
  }

  goBack(): void {
    if (this.navHistory?.canGoBack?.()) {
      this.navHistory.back();
      return;
    }
    void this.router.navigate(['/app/launcher']);
  }
}
