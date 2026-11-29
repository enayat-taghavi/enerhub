/**
 * مدل‌ها و برچسب‌های فارسی سیستم مستقل «کارها» و یادآوری‌ها.
 * قرارداد JSON مطابق بخش ۴.۹ و ۴.۱۰ سند `Documents/Standalone_Tasks/plan.md`.
 */

export type TaskPriority = 'normal' | 'urgent';
export type TaskSource = 'menu' | 'chat';

export type TaskAssignmentState =
  | 'open'
  | 'in_progress'
  | 'returned'
  | 'submitted'
  | 'info_requested'
  | 'approved'
  | 'done'
  | 'declined'
  | 'cancelled';

export type TaskAssignmentHolder = 'assignee' | 'creator' | '';

export type TaskAction =
  | 'start'
  | 'submit'
  | 'approve'
  | 'return'
  | 'ask'
  | 'answer'
  | 'comment'
  | 'decline'
  | 'cancel'
  | 'set_due';

export type TaskLevelAction = 'cancel' | 'set_due';

export type TaskEventKind =
  | 'created'
  | 'started'
  | 'submitted'
  | 'approved'
  | 'returned'
  | 'asked'
  | 'answered'
  | 'comment'
  | 'declined'
  | 'cancelled'
  | 'due_changed';

export type TaskEventFileKind = 'voice' | 'file';

export type TaskBox = 'waiting_me' | 'created' | 'assigned' | 'closed' | 'all';
export type TaskTabKey = 'waiting_me' | 'created' | 'assigned' | 'closed' | 'reminders';

export type ReminderRecurrence = 'none' | 'daily' | 'weekly' | 'monthly';
export type ReminderStatusFilter = 'open' | 'sent' | 'all';

export const TASK_STATE_LABELS: Record<TaskAssignmentState, string> = {
  open: 'باز',
  in_progress: 'در حال انجام',
  returned: 'برگشت‌خورده',
  submitted: 'منتظر تأیید',
  info_requested: 'منتظر پاسخ',
  approved: 'تأیید شد',
  done: 'انجام شد',
  declined: 'رد شد',
  cancelled: 'لغو شد',
};

export const TASK_EVENT_LABELS: Record<TaskEventKind, string> = {
  created: 'ساخت کار',
  started: 'شروع',
  submitted: 'تحویل',
  approved: 'تأیید',
  returned: 'برگشت',
  asked: 'پرسش',
  answered: 'پاسخ',
  comment: 'یادداشت',
  declined: 'نمی‌توانم',
  cancelled: 'لغو',
  due_changed: 'تغییر مهلت',
};

export const TASK_ACTION_LABELS: Record<TaskAction, string> = {
  start: 'شروع',
  submit: 'تحویل',
  approve: 'تأیید',
  return: 'برگشت',
  ask: 'پرسش',
  answer: 'پاسخ',
  comment: 'یادداشت',
  decline: 'نمی‌توانم',
  cancel: 'لغو',
  set_due: 'تغییر مهلت',
};

export const REMINDER_RECURRENCE_LABELS: Record<ReminderRecurrence, string> = {
  none: 'بدون تکرار',
  daily: 'هر روز',
  weekly: 'هر هفته',
  monthly: 'هر ماه',
};

export const TASK_BOX_LABELS: Record<TaskTabKey, string> = {
  waiting_me: 'منتظر من',
  created: 'سپرده‌ام',
  assigned: 'وظایف من',
  closed: 'بسته‌شده',
  reminders: 'یادآوری‌ها',
};

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  normal: 'عادی',
  urgent: 'فوری',
};

export const TASK_MESSAGES = {
  pending: 'در صف ارسال',
  queuedToast: 'کار در صف ارسال ماند و با برگشت اتصال فرستاده می‌شود.',
  textOrVoiceRequired: 'متن یا صدا را وارد کنید',
  declineReasonRequired: 'دلیل را بنویسید',
  textTooLong: 'متن بیش از اندازه بلند است',
  conflict: 'این کار در این فاصله تغییر کرده است؛ صفحه را تازه کنید.',
  queueFailed: 'ذخیرهٔ درخواست در حافظهٔ دستگاه ممکن نشد؛ دوباره تلاش کنید',
} as const;

export interface TaskPerson {
  id: number;
  name: string;
}

export interface TaskRef {
  id: number;
  name: string;
}

export interface TaskFile {
  id: number;
  kind: TaskEventFileKind;
  name: string;
  size: number;
  content_type: string;
  duration_seconds: number | null;
  download_url: string;
}

export interface TaskEvent {
  id: number;
  kind: TaskEventKind;
  kind_fa: string;
  actor: TaskPerson | null;
  on_behalf_of: TaskPerson | null;
  text: string;
  round: number;
  created_at: string;
  created_at_shamsi: string;
  files: TaskFile[];
}

export interface TaskAssignment {
  id: number;
  assignee: TaskPerson;
  state: TaskAssignmentState;
  state_fa: string;
  holder: TaskAssignmentHolder;
  round: number;
  revision: number;
  is_open: boolean;
  waiting_me: boolean;
  due_at: string | null;
  due_at_shamsi: string;
  started_at: string | null;
  submitted_at: string | null;
  closed_at: string | null;
  actions: TaskAction[];
  events?: TaskEvent[];
}

export interface TaskAssignmentsSummary {
  total: number;
  open: number;
  waiting_me: number;
}

export interface TaskListItem {
  id: number;
  title: string;
  priority: TaskPriority;
  source: TaskSource;
  company: TaskRef;
  section: TaskRef | null;
  created_by: TaskPerson | null;
  is_creator: boolean;
  is_closed: boolean;
  due_at: string | null;
  due_at_shamsi: string;
  created_at: string;
  created_at_shamsi: string;
  closed_at: string | null;
  waiting_me: boolean;
  my_assignment: Omit<TaskAssignment, 'events'> | null;
  assignments_summary: TaskAssignmentsSummary;
  conversation_id: number | null;
  message_id: number | null;
}

export interface TaskMessageFile {
  id: number;
  file_name: string;
  file_size: number;
  content_type: string;
  download_url: string;
}

export interface TaskDetail extends TaskListItem {
  description: string;
  needs_approval: boolean;
  message_text: string;
  sender_name: string;
  message_sent_at: string | null;
  can_open_message: boolean;
  message_files: TaskMessageFile[];
  events: TaskEvent[];
  assignments: TaskAssignment[];
  task_actions: TaskLevelAction[];
}

export interface TaskListPage {
  count: number;
  page: number;
  page_size: number;
  results: TaskListItem[];
}

export interface TaskCounts {
  waiting_me: number;
  open_created: number;
  open_assigned: number;
}

export interface TaskMessagePreview {
  message_id: number;
  conversation_id: number;
  text: string;
  sender_name: string;
  sent_at: string | null;
  files: { name: string; size: number }[];
}

export interface TaskAccessResponse {
  allowed: boolean;
}

export interface TaskUserPolicy {
  user_id: number;
  tasks_allowed: boolean;
}

export interface TaskReminder {
  id: number;
  title: string;
  note: string;
  remind_at: string;
  remind_at_shamsi: string;
  recurrence: ReminderRecurrence;
  recurrence_fa: string;
  recurrence_until: string | null;
  is_open: boolean;
  sent_at: string | null;
  task_id: number | null;
  task_title: string;
  message_id: number | null;
  conversation_id: number | null;
  message_text: string;
  sender_name: string;
  created_at: string;
}

export interface TaskCreateInput {
  company_id: number;
  section_id?: number | null;
  title?: string;
  description?: string;
  priority?: TaskPriority;
  due_at?: string | Date | null;
  assignee_ids: number[];
  needs_approval?: boolean;
  message_id?: number | string | null;
  voice?: File | Blob | null;
  files?: (File | Blob)[];
}

export interface TaskAssignmentActionInput {
  action: TaskAction;
  revision?: number;
  text?: string;
  due_at?: string | Date | null;
  voice?: File | Blob | null;
  files?: (File | Blob)[];
  taskTitle?: string;
}

export interface TaskLevelActionInput {
  action: TaskLevelAction;
  text?: string;
  due_at?: string | Date | null;
  taskTitle?: string;
}

export interface TaskReminderCreateInput {
  title?: string;
  note?: string;
  remind_at: string | Date;
  recurrence?: ReminderRecurrence;
  recurrence_until?: string | null;
  message_id?: number | string | null;
  task_id?: number | null;
}

export interface TaskReminderUpdateInput {
  title?: string;
  note?: string;
  remind_at?: string | Date;
  recurrence?: ReminderRecurrence;
  recurrence_until?: string | null;
}

export type TaskWriteOutcome<T = TaskDetail> =
  | { status: 'done'; data: T }
  | { status: 'queued'; pendingId?: number; entitySyncId?: string }
  | { status: 'conflict'; message: string }
  | { status: 'rejected'; httpStatus: number; code: string; message: string };

export interface TaskPendingCreate {
  queueId?: number;
  entitySyncId: string;
  title: string;
  companyId: number;
  sectionId: number | null;
  priority: TaskPriority;
  dueAt: string | null;
  assigneeIds: number[];
  needsApproval: boolean;
  messageId: number | null;
  createdAt: number;
  labelFa: string;
  fileCount: number;
}

export interface TaskPendingAction {
  queueId?: number;
  entitySyncId: string;
  taskId: number;
  assignmentId: number | null;
  action: TaskAction;
  text: string;
  dueAt: string | null;
  createdAt: number;
  labelFa: string;
  fileCount: number;
}

export interface TaskPendingReminder {
  queueId?: number;
  entitySyncId: string;
  method: 'POST' | 'PATCH' | 'DELETE';
  reminderId: number | null;
  title: string;
  note: string;
  remindAt: string | null;
  recurrence: ReminderRecurrence;
  createdAt: number;
  labelFa: string;
}

/** استخراج پیام و کد خطای استاندارد سرور کارها (`{"error", "code"}` یا `{"detail", "code"}`) */
export function parseTaskHttpError(
  status: number,
  err: any,
  fallbackMessage?: string
): { code: string; message: string } {
  const errBody = err?.error && typeof err.error === 'object' ? err.error : {};
  const code = String(errBody.code || 'error');
  const direct = typeof errBody.error === 'string' && errBody.error
    ? errBody.error
    : typeof errBody.detail === 'string' && errBody.detail
      ? errBody.detail
      : '';
  if (direct) return { code, message: direct };
  if (typeof err?.error === 'string' && err.error) return { code, message: err.error };
  return { code, message: fallbackMessage || `خطای ${status}` };
}
