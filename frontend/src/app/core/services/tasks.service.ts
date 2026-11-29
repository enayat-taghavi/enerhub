import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { Subject, Subscription, firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthService } from '../auth/auth.service';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';
import { DocumentChangedEvent, WebSocketService } from '../http/websocket.service';
import {
  CROSS_COMPANY_CACHE,
  FORCE_NETWORK_REFRESH,
  SKIP_OFFLINE,
  SKIP_QUEUE_MERGE,
} from '../interceptors/offline.interceptor';
import {
  TASK_ACTION_LABELS,
  TASK_MESSAGES,
  TaskAction,
  TaskAssignmentActionInput,
  TaskBox,
  TaskCounts,
  TaskCreateInput,
  TaskDetail,
  TaskLevelActionInput,
  TaskListItem,
  TaskListPage,
  TaskMessagePreview,
  TaskPendingAction,
  TaskPendingCreate,
  TaskPerson,
  TaskPriority,
  TaskWriteOutcome,
  parseTaskHttpError,
} from '../models/tasks.model';
import { toIsoWithOffset } from './communication.service';
import { getCurrentActiveAppScope, newQueueOpId } from './offline-db';
import { OfflineSyncService } from './offline-sync.service';
import { QueueFileInput, isQuotaError, rebuildFormData } from './offline/offline-queue-files';
import { isServerUnreachable } from './server-reachability';
import { IDEMPOTENCY_HEADER } from './submit-key';

export const TASK_CREATE_ENTITY_TYPE = 'task_create';
export const TASK_ACTION_ENTITY_TYPE = 'task_action';

const MAX_ATTACH_FILES = 10;
const TASK_ACTION_URL_RE = /\/tasks\/(\d+)(?:\/assignments\/(\d+))?\/action\/?(?:\?.*)?$/;

export function parseTaskActionUrl(url: string | null | undefined): { taskId: number; assignmentId: number | null } | null {
  const m = url ? TASK_ACTION_URL_RE.exec(url) : null;
  if (!m) return null;
  return {
    taskId: Number(m[1]),
    assignmentId: m[2] !== undefined ? Number(m[2]) : null,
  };
}

function toQueueFiles(voice?: File | Blob | null, files?: (File | Blob)[]): QueueFileInput[] {
  const out: QueueFileInput[] = [];
  if (voice) {
    out.push({
      field: 'voice',
      order: 0,
      name: (voice as File).name || 'voice.webm',
      type: voice.type || 'audio/webm',
      blob: voice,
    });
  }
  if (files?.length) {
    const limit = Math.min(files.length, MAX_ATTACH_FILES);
    for (let i = 0; i < limit; i++) {
      const f = files[i];
      out.push({
        field: `file_${i}`,
        order: out.length,
        name: (f as File).name || `file_${i}`,
        type: f.type || 'application/octet-stream',
        blob: f,
      });
    }
  }
  return out;
}

function toIsoParam(value: string | Date | null | undefined): string | undefined {
  if (!value) return undefined;
  return value instanceof Date ? toIsoWithOffset(value) : value;
}

function parseAssigneeIds(raw: unknown): number[] {
  if (Array.isArray(raw)) return raw.map(Number).filter(Number.isFinite);
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(Number).filter(Number.isFinite) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * سرویس داده‌ای سیستم مستقل «کارها»:
 * خواندن‌ها از مدار عادی کش آفلاین عبور می‌کنند؛ نوشتن‌ها اول آنلاین می‌روند و در قطعی شبکه یا
 * دسترس‌ناپذیری سرور (`isServerUnreachable`) در صف `OfflineSyncService` می‌مانند.
 */
@Injectable({ providedIn: 'root' })
export class TasksService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly sync = inject(OfflineSyncService);
  private readonly ws = inject(WebSocketService, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  private readonly base = `${environment.apiUrl}/tasks`;

  private readonly _waitingMe = signal(0);
  private readonly _counts = signal<TaskCounts>({ waiting_me: 0, open_created: 0, open_assigned: 0 });
  readonly waitingMe = this._waitingMe.asReadonly();
  readonly countsState = this._counts.asReadonly();
  readonly events$ = new Subject<DocumentChangedEvent>();

  private readonly userId = computed(() => {
    const userFn = (this.auth as any)?.user;
    if (typeof userFn !== 'function') return null;
    const id = userFn()?.id;
    return typeof id === 'number' ? id : null;
  });

  private started = false;
  private subs: Subscription[] = [];
  private onlineListener: (() => void) | null = null;

  constructor() {
    effect(() => {
      const uid = this.userId();
      untracked(() => {
        if (uid === null) {
          this._waitingMe.set(0);
          this._counts.set({ waiting_me: 0, open_created: 0, open_assigned: 0 });
        } else if (this.started) {
          void this.refreshCounts();
        }
      });
    });

    if (this.ws?.notifications$) {
      this.subs.push(
        this.ws.notifications$.subscribe((msg: any) => this.handleSocketMessage(msg))
      );
    }
    if (typeof this.ws?.liveRefresh$ === 'function') {
      this.subs.push(this.ws.liveRefresh$().subscribe(() => this.handleLiveRefresh()));
    }
    if (this.sync?.syncOutcome$ && typeof this.sync.syncOutcome$.subscribe === 'function') {
      this.subs.push(
        this.sync.syncOutcome$.subscribe((o) => {
          if ('synced' in o && o.synced > 0 && this.userId() !== null) {
            // کش پاک نمی‌شود: FORCE_NETWORK_REFRESH فقط با پاسخ تازهٔ سرور جای آن را می‌گیرد
            void this.refreshCounts(true);
          }
        })
      );
    }

    this.destroyRef.onDestroy(() => {
      for (const s of this.subs) s.unsubscribe();
      this.subs = [];
      if (this.onlineListener && typeof window !== 'undefined') {
        window.removeEventListener('online', this.onlineListener);
        this.onlineListener = null;
      }
    });
  }

  /** راه‌اندازی شمارندهٔ منو و همگام‌سازی خودکار هنگام بازگشت اتصال */
  start(): void {
    if (!this.started) {
      this.started = true;
      if (typeof window !== 'undefined' && !this.onlineListener) {
        this.onlineListener = () => {
          if (this.userId() !== null) void this.refreshCounts();
        };
        window.addEventListener('online', this.onlineListener);
      }
    }
    if (this.userId() !== null) void this.refreshCounts();
  }

  // ────────── خواندن (از مدار عادی کش آفلاین عبور می‌کند) ──────────

  list(
    box: TaskBox = 'waiting_me',
    opts: {
      q?: string;
      page?: number;
      page_size?: number;
      company?: number | null;
      priority?: TaskPriority | null;
      forceRefresh?: boolean;
    } = {}
  ): Promise<TaskListPage> {
    let params = new HttpParams().set('box', box);
    if (opts.q && opts.q.trim()) params = params.set('q', opts.q.trim());
    if (opts.page !== undefined) params = params.set('page', String(opts.page));
    if (opts.page_size !== undefined) params = params.set('page_size', String(opts.page_size));
    if (opts.company !== undefined && opts.company !== null) params = params.set('company', String(opts.company));
    if (opts.priority) params = params.set('priority', opts.priority);
    let context = new HttpContext()
      .set(SKIP_GLOBAL_ERROR_TOAST, true)
      .set(CROSS_COMPANY_CACHE, true)
      .set(SKIP_QUEUE_MERGE, true);
    if (opts.forceRefresh) context = context.set(FORCE_NETWORK_REFRESH, true);
    return firstValueFrom(this.http.get<TaskListPage>(`${this.base}/`, { params, context }));
  }

  listForConversation(conversationId: number | string): Promise<TaskListItem[]> {
    const params = new HttpParams().set('conversation_id', String(conversationId));
    const context = new HttpContext().set(CROSS_COMPANY_CACHE, true).set(SKIP_QUEUE_MERGE, true);
    return firstValueFrom(this.http.get<TaskListItem[]>(`${this.base}/`, { params, context }));
  }

  get(id: number): Promise<TaskDetail> {
    const context = new HttpContext().set(CROSS_COMPANY_CACHE, true);
    return firstValueFrom(this.http.get<TaskDetail>(`${this.base}/${id}/`, { context }));
  }

  async counts(forceRefresh = false): Promise<TaskCounts> {
    let context = new HttpContext()
      .set(SKIP_GLOBAL_ERROR_TOAST, true)
      .set(CROSS_COMPANY_CACHE, true);
    if (forceRefresh) context = context.set(FORCE_NETWORK_REFRESH, true);
    const res = await firstValueFrom(
      this.http.get<TaskCounts>(`${this.base}/counts/`, { context })
    );
    this._counts.set(res);
    this._waitingMe.set(res.waiting_me ?? 0);
    return res;
  }

  assignableUsers(companyId: number, q = ''): Promise<TaskPerson[]> {
    let params = new HttpParams().set('company', String(companyId));
    if (q && q.trim()) params = params.set('q', q.trim());
    return firstValueFrom(this.http.get<TaskPerson[]>(`${this.base}/assignable-users/`, { params }));
  }

  messagePreview(messageId: number | string): Promise<TaskMessagePreview> {
    return firstValueFrom(this.http.get<TaskMessagePreview>(`${this.base}/message-preview/${messageId}/`));
  }

  downloadMessageFile(taskId: number, fileId: number): Promise<Blob> {
    return firstValueFrom(
      this.http.get(`${this.base}/${taskId}/message-files/${fileId}/download/`, { responseType: 'blob' })
    );
  }

  downloadAttachment(url: string): Promise<Blob> {
    return firstValueFrom(
      this.http.get(url, { params: new HttpParams().set('download', '1'), responseType: 'blob' })
    );
  }

  // ────────── نوشتن (آنلاین اول؛ در نبود اتصال در صف آفلاین) ──────────

  async create(input: TaskCreateInput): Promise<TaskWriteOutcome<TaskDetail>> {
    const url = `${this.base}/`;
    const title = (input.title || '').trim();
    const description = (input.description || '').trim();
    const dueAt = toIsoParam(input.due_at);
    const needsApproval = input.needs_approval ?? true;

    const bodyFields: Record<string, any> = {
      company_id: input.company_id,
      priority: input.priority ?? 'normal',
      assignee_ids: JSON.stringify(input.assignee_ids),
      needs_approval: String(needsApproval),
    };
    if (input.section_id !== undefined && input.section_id !== null) bodyFields['section_id'] = input.section_id;
    if (title) bodyFields['title'] = title;
    if (description) bodyFields['description'] = description;
    if (dueAt) bodyFields['due_at'] = dueAt;
    if (input.message_id !== undefined && input.message_id !== null && input.message_id !== '') {
      bodyFields['message_id'] = Number(input.message_id);
    }

    const queueFiles = toQueueFiles(input.voice, input.files);
    const formData = rebuildFormData(bodyFields, queueFiles);
    const entitySyncId = `task-new-${newQueueOpId()}`;
    const labelFa = `کار تازه: ${title || 'از پیام'}`;

    return this.executeWrite<TaskDetail>(
      url,
      formData,
      bodyFields,
      { entityType: TASK_CREATE_ENTITY_TYPE, entitySyncId, labelFa },
      queueFiles
    );
  }

  async act(taskId: number, assignmentId: number, input: TaskAssignmentActionInput): Promise<TaskWriteOutcome<TaskDetail>> {
    const action = input.action;
    const url = `${this.base}/${taskId}/assignments/${assignmentId}/action/`;
    const text = (input.text || '').trim();
    const dueAt = toIsoParam(input.due_at);

    const bodyFields: Record<string, any> = { action };
    if (action !== 'comment' && input.revision !== undefined) bodyFields['revision'] = input.revision;
    if (text) bodyFields['text'] = text;
    if (dueAt) bodyFields['due_at'] = dueAt;

    const queueFiles = toQueueFiles(input.voice, input.files);
    const httpBody = queueFiles.length ? rebuildFormData(bodyFields, queueFiles) : bodyFields;
    const entitySyncId = action === 'comment'
      ? `task-${taskId}-a${assignmentId}-c${newQueueOpId()}`
      : `task-${taskId}-a${assignmentId}-r${input.revision ?? 0}-${action}`;
    const labelFa = `${TASK_ACTION_LABELS[action] || action} کار: ${(input.taskTitle || '').trim() || `#${taskId}`}`;

    return this.executeWrite<TaskDetail>(
      url,
      httpBody,
      bodyFields,
      { entityType: TASK_ACTION_ENTITY_TYPE, entitySyncId, labelFa },
      queueFiles.length ? queueFiles : undefined,
      async () => {
        if (action === 'comment') return false;
        const queued = await this.pendingActions(taskId);
        return queued.some((p) => p.assignmentId === assignmentId && p.action !== 'comment');
      }
    );
  }

  async taskAct(taskId: number, input: TaskLevelActionInput): Promise<TaskWriteOutcome<TaskDetail>> {
    const url = `${this.base}/${taskId}/action/`;
    const text = (input.text || '').trim();
    const dueAt = toIsoParam(input.due_at);
    const bodyFields: Record<string, any> = { action: input.action };
    if (text) bodyFields['text'] = text;
    if (dueAt) bodyFields['due_at'] = dueAt;

    const entitySyncId = `task-${taskId}-task-${input.action}-${newQueueOpId()}`;
    const labelFa = `${TASK_ACTION_LABELS[input.action] || input.action} کار: ${(input.taskTitle || '').trim() || `#${taskId}`}`;

    return this.executeWrite<TaskDetail>(
      url,
      bodyFields,
      bodyFields,
      { entityType: TASK_ACTION_ENTITY_TYPE, entitySyncId, labelFa }
    );
  }

  // ────────── ردیف‌های در صف ارسال ──────────

  async pendingCreates(): Promise<TaskPendingCreate[]> {
    const uid = this.userId();
    if (uid === null) return [];
    const entries = await this.sync.getQueueEntries('all');
    const out: TaskPendingCreate[] = [];
    for (const e of entries) {
      if (e.entityType !== TASK_CREATE_ENTITY_TYPE) continue;
      if (e.userId != null && e.userId !== uid) continue;
      const b = e.body && typeof e.body === 'object' ? e.body : {};
      out.push({
        queueId: e.id,
        entitySyncId: e.entitySyncId || e.opId || '',
        title: String(b.title || ''),
        companyId: Number(b.company_id || 0),
        sectionId: b.section_id !== undefined && b.section_id !== null ? Number(b.section_id) : null,
        priority: (b.priority === 'urgent' ? 'urgent' : 'normal') as TaskPriority,
        dueAt: b.due_at ? String(b.due_at) : null,
        assigneeIds: parseAssigneeIds(b.assignee_ids),
        needsApproval: b.needs_approval !== false && b.needs_approval !== 'false',
        messageId: b.message_id !== undefined && b.message_id !== null ? Number(b.message_id) : null,
        createdAt: e.createdAt,
        labelFa: e.labelFa || '',
        fileCount: e.fileCount ?? 0,
      });
    }
    return out;
  }

  async pendingActions(taskId: number): Promise<TaskPendingAction[]> {
    const uid = this.userId();
    if (uid === null) return [];
    const entries = await this.sync.getQueueEntries('all');
    const out: TaskPendingAction[] = [];
    for (const e of entries) {
      if (e.entityType !== TASK_ACTION_ENTITY_TYPE) continue;
      if (e.userId != null && e.userId !== uid) continue;
      const parsed = parseTaskActionUrl(e.url);
      if (!parsed || parsed.taskId !== taskId) continue;
      const b = e.body && typeof e.body === 'object' ? e.body : {};
      out.push({
        queueId: e.id,
        entitySyncId: e.entitySyncId || e.opId || '',
        taskId: parsed.taskId,
        assignmentId: parsed.assignmentId,
        action: (b.action || 'comment') as TaskAction,
        text: String(b.text || ''),
        dueAt: b.due_at ? String(b.due_at) : null,
        createdAt: e.createdAt,
        labelFa: e.labelFa || '',
        fileCount: e.fileCount ?? 0,
      });
    }
    return out;
  }

  // ────────── داخلی ──────────

  private writeContext(): HttpContext {
    return new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true);
  }

  private async executeWrite<T>(
    url: string,
    httpBody: any,
    queueBody: Record<string, any>,
    meta: { entityType: string; entitySyncId: string; labelFa: string },
    queueFiles?: QueueFileInput[],
    isAlreadyQueued?: () => Promise<boolean>
  ): Promise<TaskWriteOutcome<T>> {
    // یک کلید یکتا برای ارسال آنلاین و ارسال دوبارهٔ همان کار از صف: اگر سرور کار را ساخته ولی پاسخ گم شده باشد،
    // ارسال صف همان پاسخ را می‌گیرد و کار یا پیام دوم ساخته نمی‌شود (core/idempotency/middleware.py)
    const opId = newQueueOpId();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return this.enqueueWrite(url, queueBody, meta, queueFiles, isAlreadyQueued, opId);
    }
    try {
      const data = await firstValueFrom(
        this.http.post<T>(url, httpBody, {
          context: this.writeContext(),
          headers: { [IDEMPOTENCY_HEADER]: opId },
        })
      );
      void this.sync.invalidateCache?.(this.base);
      void this.refreshCounts(true);
      return { status: 'done', data };
    } catch (err: any) {
      const status = typeof err?.status === 'number' ? err.status : 0;
      if (isServerUnreachable(status) || status === 408 || status === 429) {
        return this.enqueueWrite(url, queueBody, meta, queueFiles, isAlreadyQueued, opId);
      }
      const parsed = parseTaskHttpError(status, err, status === 409 ? TASK_MESSAGES.conflict : undefined);
      if (status === 409) {
        void this.sync.invalidateCache?.(this.base);
        void this.refreshCounts(true);
        return { status: 'conflict', message: parsed.message };
      }
      return { status: 'rejected', httpStatus: status, code: parsed.code, message: parsed.message };
    }
  }

  private async enqueueWrite<T>(
    url: string,
    queueBody: Record<string, any>,
    meta: { entityType: string; entitySyncId: string; labelFa: string },
    queueFiles?: QueueFileInput[],
    isAlreadyQueued?: () => Promise<boolean>,
    opId?: string
  ): Promise<TaskWriteOutcome<T>> {
    if (isAlreadyQueued) {
      try {
        if (await isAlreadyQueued()) {
          return { status: 'queued', entitySyncId: meta.entitySyncId };
        }
      } catch {
        // ادامه با افزودن به صف
      }
    }
    try {
      const entry = await this.sync.enqueue(
        'POST',
        url,
        queueBody,
        {
          userId: this.userId() ?? undefined,
          entityType: meta.entityType,
          entitySyncId: meta.entitySyncId,
          labelFa: meta.labelFa,
          appScope: getCurrentActiveAppScope(),
          opId,
        },
        queueFiles
      );
      return { status: 'queued', pendingId: entry.id, entitySyncId: meta.entitySyncId };
    } catch (e: any) {
      return {
        status: 'rejected',
        httpStatus: 0,
        code: isQuotaError(e) ? 'storage_full' : 'queue_failed',
        message: e?.message || TASK_MESSAGES.queueFailed,
      };
    }
  }

  async refreshCounts(force = false): Promise<void> {
    if (this.userId() === null) return;
    try {
      await this.counts(force);
    } catch {
      // بی‌صدا در پس‌زمینه
    }
  }

  private handleSocketMessage(msg: any): void {
    if (!msg || this.userId() === null) return;
    const type = msg.type_str || msg.type;
    if (type !== 'document_changed' || msg.doc_type !== 'task') return;
    // فهرست کارها همهٔ شرکت‌های کاربر را دارد؛ پس فقط اکوی همین زبانه کنار می‌رود، نه رویداد شرکت غیرفعال
    // (سرور رویداد کار را فقط به کانال شخصی افراد همان کار می‌فرستد: tasks/notify.py)
    if (msg.client_tab_id && this.ws?.tabId && msg.client_tab_id === this.ws.tabId) return;
    this.events$.next(msg as DocumentChangedEvent);
    void this.refreshCounts(true);
  }

  /** وصل دوبارهٔ سوکت یا بازگشت به برنامه: رویدادهای از دست‌رفته با یک بازخوانی بی‌صدا جبران می‌شوند */
  private handleLiveRefresh(): void {
    if (this.userId() === null) return;
    // بدون پاک کردن کش: وصل دوباره روی شبکهٔ ناپایدار نباید نسخهٔ آفلاین کارها را از بین ببرد
    void this.refreshCounts(true);
    this.events$.next({ type: 'document_changed', doc_type: 'task', action: 'resync' } as any as DocumentChangedEvent);
  }
}
