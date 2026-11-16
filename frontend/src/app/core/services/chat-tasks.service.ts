import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { SKIP_OFFLINE } from '../interceptors/offline.interceptor';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';
import { chatOnlineOnlyText, toIsoWithOffset } from './communication.service';
import { isServerUnreachable } from './server-reachability';

/** کلید گردش کار چت (spec `communications.chat_task` در سرور) */
export const CHAT_TASK_WORKFLOW_KEY = 'communications.chat_task';

export type ChatTaskStatus = 'open' | 'in_progress' | 'done' | 'declined' | 'cancelled';
export type ChatTaskPriority = 'normal' | 'urgent';
export type ChatTaskActionName = 'start' | 'done' | 'decline' | 'cancel' | 'set_due';

export interface ChatTaskBranch {
  task_id: number;
  revision: number;
  target: { id: number; name: string } | null;
  is_mine: boolean;
  is_open: boolean;
  outcome: string | null;
  started_at: string | null;
  due_at: string | null;
  due_at_shamsi: string;
  closed_at: string | null;
  reply: string;
}

export interface ChatTaskAttachment {
  id: number;
  file_name: string;
  file_size: number;
  content_type: string;
  has_thumbnail: boolean;
  download_url: string;
}

export interface ChatTask {
  id: number;
  title: string;
  description: string;
  priority: ChatTaskPriority;
  status: ChatTaskStatus;
  company_id: number;
  section_id: number | null;
  created_by: { id: number; name: string } | null;
  is_creator: boolean;
  conversation_id: number | null;
  message_id: number | null;
  message_text: string;
  sender_name: string;
  message_sent_at: string | null;
  can_open_message: boolean;
  attachments: ChatTaskAttachment[];
  branches: ChatTaskBranch[];
  created_at: string;
}

export interface ChatTaskCreateInput {
  messageId: number | string;
  companyId: number;
  targets: number[];
  title?: string;
  description?: string;
  priority: ChatTaskPriority;
  dueAt?: Date | null;
}

export const CHAT_TASK_STATUS_LABELS: Record<ChatTaskStatus, string> = {
  open: 'باز',
  in_progress: 'در حال انجام',
  done: 'انجام شد',
  declined: 'رد شد',
  cancelled: 'لغو شد',
};

/** متن خطای سرور (`{error}`) یا متن جایگزین؛ سرور در دسترس نیست ⇒ «<action> نیاز به اتصال…» */
export function chatTaskErrorText(e: any, fallback: string, action = 'کار'): string {
  if (typeof e?.status === 'number' && isServerUnreachable(e.status)) return chatOnlineOnlyText(action);
  const msg = e?.error?.error || e?.error?.detail;
  return typeof msg === 'string' && msg ? msg : fallback;
}

/** نزدیک‌ترین مهلت شاخه‌های باز (یا نخستین مهلت) به شمسی */
export function chatTaskDueShamsi(task: Pick<ChatTask, 'branches'>): string {
  const open = task.branches.filter(b => b.is_open && b.due_at);
  const pool = open.length ? open : task.branches.filter(b => b.due_at);
  if (!pool.length) return '';
  return [...pool].sort((a, b) => String(a.due_at).localeCompare(String(b.due_at)))[0].due_at_shamsi || '';
}

/** نام گیرنده‌ها: یک نفر ⇒ نامش، چند نفر ⇒ «نام و n نفر دیگر» */
export function chatTaskTargetsText(task: Pick<ChatTask, 'branches'>): string {
  const names = task.branches.map(b => b.target?.name || '').filter(Boolean);
  if (names.length <= 1) return names[0] || '';
  return `${names[0]} و ${names.length - 1} نفر دیگر`;
}

/** برچسب کوتاه زیر پیام: «کار · علی · مهلت ۱۸ آبان · در حال انجام» */
export function chatTaskLabel(task: ChatTask): string {
  const parts = ['کار'];
  const who = chatTaskTargetsText(task);
  if (who) parts.push(who);
  const due = chatTaskDueShamsi(task);
  if (due) parts.push(`مهلت ${due}`);
  parts.push(CHAT_TASK_STATUS_LABELS[task.status] || task.status);
  return parts.join(' · ');
}

/**
 * کار از پیام چت (چ۷). همهٔ درخواست‌ها فقط آنلاین‌اند (تصمیم ۴): صف آفلاین ندارند و خطای اتصال را
 * به فراخواننده برمی‌گردانند تا پیام «نیاز به اتصال» نشان دهد. چیزی روی دستگاه نگه داشته نمی‌شود.
 */
@Injectable({ providedIn: 'root' })
export class ChatTasksService {
  private readonly http = inject(HttpClient);
  private readonly base = '/api/communications/chat-tasks/';

  /** کارهای گفتگوهای بازشده (برای برچسب زیر پیام)، کلید: شناسهٔ گفتگو */
  private readonly byConversation = signal<Record<string, ChatTask[]>>({});

  /** کارهای هر پیام در گفتگوهای بارگذاری‌شده، کلید: شناسهٔ پیام */
  readonly tasksByMessage = computed(() => {
    const map = new Map<string, ChatTask[]>();
    for (const list of Object.values(this.byConversation())) {
      for (const t of list) {
        if (t.message_id === null || t.message_id === undefined) continue;
        const key = String(t.message_id);
        map.set(key, [...(map.get(key) || []), t]);
      }
    }
    return map;
  });

  private ctx(): HttpContext {
    return new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true);
  }

  async list(opts: { role?: 'created' | 'received'; conversationId?: number | string } = {}): Promise<ChatTask[]> {
    let params = new HttpParams();
    if (opts.role) params = params.set('role', opts.role);
    if (opts.conversationId !== undefined && opts.conversationId !== null) {
      params = params.set('conversation_id', String(opts.conversationId));
    }
    const list = await firstValueFrom(this.http.get<ChatTask[]>(this.base, { params, context: this.ctx() }));
    if (!opts.role && opts.conversationId !== undefined && opts.conversationId !== null) {
      this.byConversation.update(cur => ({ ...cur, [String(opts.conversationId)]: list }));
    }
    return list;
  }

  get(id: number | string): Promise<ChatTask> {
    return firstValueFrom(this.http.get<ChatTask>(`${this.base}${id}/`, { context: this.ctx() })).then(t => {
      this.remember(t);
      return t;
    });
  }

  async create(input: ChatTaskCreateInput): Promise<ChatTask> {
    const body: Record<string, unknown> = {
      message_id: Number(input.messageId),
      company_id: input.companyId,
      targets: input.targets,
      priority: input.priority,
    };
    if (input.title && input.title.trim()) body['title'] = input.title.trim();
    if (input.description && input.description.trim()) body['description'] = input.description.trim();
    if (input.dueAt) body['due_at'] = toIsoWithOffset(input.dueAt);
    const created = await firstValueFrom(this.http.post<ChatTask>(this.base, body, { context: this.ctx() }));
    this.remember(created);
    return created;
  }

  async act(
    id: number | string,
    action: ChatTaskActionName,
    opts: { branchId?: number; reason?: string; dueAt?: Date | null; revision?: number } = {}
  ): Promise<ChatTask> {
    const body: Record<string, unknown> = { action };
    if (opts.branchId !== undefined) body['task_id'] = opts.branchId;
    if (opts.reason !== undefined && opts.reason !== '') body['reason'] = opts.reason;
    if (opts.dueAt) body['due_at'] = toIsoWithOffset(opts.dueAt);
    if (typeof opts.revision === 'number') body['revision'] = opts.revision;
    const updated = await firstValueFrom(
      this.http.post<ChatTask>(`${this.base}${id}/action/`, body, { context: this.ctx() })
    );
    this.remember(updated);
    return updated;
  }

  /** فایل پیوست کار (با نشست کاربر) */
  downloadAttachment(att: ChatTaskAttachment): Promise<Blob> {
    return firstValueFrom(this.http.get(att.download_url, {
      params: new HttpParams().set('download', '1'), responseType: 'blob', context: this.ctx(),
    }));
  }

  /** کار تازه یا به‌روز را در فهرست گفتگوی خودش جایگزین می‌کند تا برچسب زیر پیام تازه شود */
  private remember(task: ChatTask): void {
    if (task.conversation_id === null || task.conversation_id === undefined) return;
    const key = String(task.conversation_id);
    this.byConversation.update(cur => {
      const list = cur[key] || [];
      const next = list.some(t => t.id === task.id) ? list.map(t => (t.id === task.id ? task : t)) : [task, ...list];
      return { ...cur, [key]: next };
    });
  }
}
