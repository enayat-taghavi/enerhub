import { Injectable, inject } from '@angular/core';
import { saveBlob } from '../../../core/platform/file-output';
import { isServerUnreachable } from '../../../core/services/server-reachability';
import { ToastService } from '../toast/toast.component';
import { ExportRequestPayload } from './export-dialog.types';

@Injectable({
  providedIn: 'root'
})
export class ExportDialogService {
  private toast = inject(ToastService, { optional: true });

  /**
   * تبدیل درخواست خروجی به پارامترهای استاندارد HTTP قابل ارسال با GET یا POST
   */
  buildParams(payload: ExportRequestPayload, extraParams?: Record<string, unknown>): Record<string, unknown> {
    const fileFormat = payload.file_format || 'xlsx';
    const params: Record<string, unknown> = {
      data_scope: payload.data_scope,
      columns_scope: payload.columns_scope,
      include_lines: payload.include_lines ? '1' : '0',
      file_format: fileFormat,
      format: fileFormat,
      ...(extraParams || {}),
    };

    if (payload.columns_scope === 'custom' && payload.columns_list?.length) {
      params['columns_list'] = payload.columns_list;
      params['columns'] = payload.columns_list.join(',');
    }

    if (payload.data_scope === 'selected' && payload.selected_ids?.length) {
      params['selected_ids'] = payload.selected_ids;
      params['ids'] = payload.selected_ids.join(',');
    }

    if (!payload.include_lines) {
      params['lines'] = '0';
    }

    return params;
  }

  /**
   * ذخیره فایل اکسل دریافتی از سرور در بستر وب یا دستگاه محلی
   */
  async saveExportBlob(blob: Blob, filename: string): Promise<void> {
    await saveBlob(blob, filename);
  }

  /**
   * مدیریت خطاهای دریافت خروجی با سنجش اتصال سرور
   */
  handleExportError(err: unknown): void {
    const status = (err as { status?: number })?.status;
    if (typeof status === 'number' && isServerUnreachable(status)) {
      this.toast?.error('اتصال به سرور برقرار نیست؛ خروجی اکسل فقط آنلاین ممکن است.');
      return;
    }
    const errObj = err as { error?: { error?: string; message?: string; ids?: string } } | undefined;
    const errorMsg =
      errObj?.error?.error ||
      errObj?.error?.message ||
      errObj?.error?.ids ||
      'خطا در دریافت خروجی اکسل';
    this.toast?.error(errorMsg);
  }
}
