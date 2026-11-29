import { BankFieldIssue } from '../../../core/utils/sheba-utils';
import { ConfirmDialogService } from '../confirm-dialog/confirm-dialog.component';

/**
 * پیش از ذخیرهٔ حساب بانکی (همگام): ایراد بازدارنده (مثل کارت نادرست) جلوی ثبت را می‌گیرد (null)؛
 * وگرنه هشدارهای ناسازگاری که باید با askBankWarnings تأیید شوند (خالی = بی پرسش).
 */
export function bankSaveWarnings(
  blocking: BankFieldIssue[] | null | undefined,
  warnings: string[] | null | undefined,
  notify: (message: string) => void
): string[] | null {
  if (blocking?.length) {
    notify(blocking[0].message);
    return null;
  }
  return [...(warnings || [])];
}

/** «ثبت با وجود هشدار»: true فقط با تأیید کاربر (بی هشدار یا بی سرویس تأیید، رد نمی‌شود) */
export async function askBankWarnings(
  confirmDialog: ConfirmDialogService | null | undefined,
  warnings: string[]
): Promise<boolean> {
  if (!warnings.length || !confirmDialog) return true;
  return (await confirmDialog.open({
    title: 'ثبت با وجود هشدار',
    message: warnings.join('\n'),
    type: 'warning',
    confirmText: 'ثبت',
    cancelText: 'انصراف'
  })) === true;
}

type MismatchCarrier = { mismatch_warnings?: string[] | null } | null | undefined;

/** حسابی که شبا، حساب، کارت یا جواب استعلامش با هم نمی‌خواند (برچسب «ناسازگار») */
export function isMismatchedBankAccount(a: MismatchCarrier): boolean {
  return !!a?.mismatch_warnings?.length;
}

/** متن کامل ناسازگاری‌ها برای title برچسب «ناسازگار» */
export function bankMismatchTitle(a: MismatchCarrier): string {
  return (a?.mismatch_warnings || []).join(' · ');
}
