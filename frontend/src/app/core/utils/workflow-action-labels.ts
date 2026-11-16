import type { WorkflowTaskAction } from '../models/workflow.model';

/** متن کامل دکمهٔ اقدام عمومی گردش (برای title و aria-label)؛ «کارهای من» و صفحهٔ سند همین را می‌خوانند */
export function workflowActionLabel(action: WorkflowTaskAction, stepKind: string, sendBackToFa?: string | null): string {
  if (action === 'act') {
    // مرحلهٔ بررسی هم «تأیید» نام دارد (کاربر، ۱۸ آبان ۱۴۰۵)
    if (stepKind === 'review') return 'تأیید';
    if (stepKind === 'execute') return 'اجرا';
    return 'تأیید';
  }
  if (action === 'return') return 'عودت برای اصلاح';
  if (action === 'send_back') {
    const target = sendBackToFa?.trim();
    return target ? 'برگشت به ' + target : 'برگشت به قبل';
  }
  if (action === 'reject') return 'رد قطعی';
  if (action === 'done') return 'انجام شد';
  if (action === 'seen') return 'رؤیت شد';
  return action;
}

/** متن دیدنی کوتاه دکمه (عودت، برگشت، رد)؛ متن کامل در title و aria-label */
export function workflowActionShortLabel(action: WorkflowTaskAction, stepKind: string, sendBackToFa?: string | null): string {
  if (action === 'return') return 'عودت';
  if (action === 'send_back') return 'برگشت';
  if (action === 'reject') return 'رد';
  return workflowActionLabel(action, stepKind, sendBackToFa);
}
