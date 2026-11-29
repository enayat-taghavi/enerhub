import { Injectable, computed, inject } from '@angular/core';
import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthService } from '../auth/auth.service';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';
import { SKIP_OFFLINE } from '../interceptors/offline.interceptor';
import {
  ReminderRecurrence,
  ReminderStatusFilter,
  TASK_MESSAGES,
  TaskPendingReminder,
  TaskReminder,
  TaskReminderCreateInput,
  TaskReminderUpdateInput,
  TaskWriteOutcome,
  parseTaskHttpError,
} from '../models/tasks.model';
import { toIsoWithOffset } from './communication.service';
import { getCurrentActiveAppScope, newQueueOpId } from './offline-db';
import { OfflineSyncService } from './offline-sync.service';
import { isServerUnreachable } from './server-reachability';
import { IDEMPOTENCY_HEADER } from './submit-key';

export const TASK_REMINDER_ENTITY_TYPE = 'task_reminder';

const REMINDER_URL_RE = /\/tasks\/reminders\/(\d+)\/?(?:\?.*)?$/;

function parseReminderId(url: string | null | undefined): number | null {
  const m = url ? REMINDER_URL_RE.exec(url) : null;
  return m ? Number(m[1]) : null;
}

function toIsoParam(value: string | Date): string {
  return value instanceof Date ? toIsoWithOffset(value) : value;
}

/**
 * سرویس یادآوری‌های مستقل و متصل به کار/پیام.
 * خواندن از مدار عادی کش آفلاین عبور می‌کند؛ ساخت، ویرایش و لغو اول آنلاین می‌روند و در قطعی شبکه
 * یا دسترس‌ناپذیری سرور (`isServerUnreachable`) در صف `OfflineSyncService` می‌مانند.
 */
@Injectable({ providedIn: 'root' })
export class TaskRemindersService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly sync = inject(OfflineSyncService);
  private readonly base = `${environment.apiUrl}/tasks/reminders`;

  private readonly userId = computed(() => {
    const id = this.auth.user()?.id;
    return typeof id === 'number' ? id : null;
  });

  list(status: ReminderStatusFilter = 'open'): Promise<TaskReminder[]> {
    const params = new HttpParams().set('status', status);
    return firstValueFrom(this.http.get<TaskReminder[]>(`${this.base}/`, { params }));
  }

  async create(input: TaskReminderCreateInput): Promise<TaskWriteOutcome<TaskReminder>> {
    const title = (input.title || '').trim();
    const note = (input.note || '').trim();
    const body: Record<string, any> = {
      remind_at: toIsoParam(input.remind_at),
      recurrence: input.recurrence ?? 'none',
    };
    if (title) body['title'] = title;
    if (note) body['note'] = note;
    if (input.recurrence_until) body['recurrence_until'] = input.recurrence_until;
    if (input.message_id !== undefined && input.message_id !== null && input.message_id !== '') {
      body['message_id'] = Number(input.message_id);
    }
    if (input.task_id !== undefined && input.task_id !== null) {
      body['task_id'] = input.task_id;
    }

    const labelFa = `یادآوری: ${title || note || 'تازه'}`;
    return this.executeWrite<TaskReminder>(
      'POST',
      `${this.base}/`,
      body,
      `reminder-${newQueueOpId()}-create`,
      labelFa
    );
  }

  async update(
    id: number,
    input: TaskReminderUpdateInput,
    labelTitle = ''
  ): Promise<TaskWriteOutcome<TaskReminder>> {
    const body: Record<string, any> = {};
    if (input.title !== undefined) body['title'] = input.title.trim();
    if (input.note !== undefined) body['note'] = input.note.trim();
    if (input.remind_at !== undefined) body['remind_at'] = toIsoParam(input.remind_at);
    if (input.recurrence !== undefined) body['recurrence'] = input.recurrence;
    if (input.recurrence_until !== undefined) body['recurrence_until'] = input.recurrence_until;

    const label = (body['title'] || body['note'] || labelTitle || `#${id}`).trim();
    return this.executeWrite<TaskReminder>(
      'PATCH',
      `${this.base}/${id}/`,
      body,
      `reminder-${id}-update`,
      `یادآوری: ${label}`
    );
  }

  async cancel(id: number, labelTitle = ''): Promise<TaskWriteOutcome<void>> {
    const label = (labelTitle || `#${id}`).trim();
    return this.executeWrite<void>(
      'DELETE',
      `${this.base}/${id}/`,
      undefined,
      `reminder-${id}-cancel`,
      `یادآوری: ${label}`
    );
  }

  async pendingReminders(): Promise<TaskPendingReminder[]> {
    const uid = this.userId();
    if (uid === null) return [];
    const entries = await this.sync.getQueueEntries('all');
    const out: TaskPendingReminder[] = [];
    for (const e of entries) {
      if (e.entityType !== TASK_REMINDER_ENTITY_TYPE) continue;
      if (e.userId != null && e.userId !== uid) continue;
      const b = e.body && typeof e.body === 'object' ? e.body : {};
      out.push({
        queueId: e.id,
        entitySyncId: e.entitySyncId || e.opId || '',
        method: (e.method === 'PATCH' || e.method === 'DELETE' ? e.method : 'POST'),
        reminderId: parseReminderId(e.url),
        title: String(b.title || ''),
        note: String(b.note || ''),
        remindAt: b.remind_at ? String(b.remind_at) : null,
        recurrence: (b.recurrence || 'none') as ReminderRecurrence,
        createdAt: e.createdAt,
        labelFa: e.labelFa || '',
      });
    }
    return out;
  }

  private writeContext(): HttpContext {
    return new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true);
  }

  private async executeWrite<T>(
    method: 'POST' | 'PATCH' | 'DELETE',
    url: string,
    body: Record<string, any> | undefined,
    entitySyncId: string,
    labelFa: string
  ): Promise<TaskWriteOutcome<T>> {
    // یک کلید یکتا برای ارسال آنلاین و ارسال دوباره از صف (یادآوری دوم ساخته نشود؛ مثل tasks.service)
    const opId = newQueueOpId();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return this.enqueueWrite(method, url, body, entitySyncId, labelFa, opId);
    }
    try {
      const ctx = this.writeContext();
      const headers = { [IDEMPOTENCY_HEADER]: opId };
      const req$ =
        method === 'POST'
          ? this.http.post<T>(url, body, { context: ctx, headers })
          : method === 'PATCH'
            ? this.http.patch<T>(url, body, { context: ctx, headers })
            : this.http.delete<T>(url, { context: ctx, headers });
      const data = await firstValueFrom(req$);
      return { status: 'done', data };
    } catch (err: any) {
      const status = typeof err?.status === 'number' ? err.status : 0;
      if (isServerUnreachable(status) || status === 408 || status === 429) {
        return this.enqueueWrite(method, url, body, entitySyncId, labelFa, opId);
      }
      const parsed = parseTaskHttpError(status, err, status === 409 ? TASK_MESSAGES.conflict : undefined);
      if (status === 409) {
        return { status: 'conflict', message: parsed.message };
      }
      return { status: 'rejected', httpStatus: status, code: parsed.code, message: parsed.message };
    }
  }

  private async enqueueWrite<T>(
    method: 'POST' | 'PATCH' | 'DELETE',
    url: string,
    body: Record<string, any> | undefined,
    entitySyncId: string,
    labelFa: string,
    opId?: string
  ): Promise<TaskWriteOutcome<T>> {
    try {
      const entry = await this.sync.enqueue(method, url, body ?? null, {
        userId: this.userId() ?? undefined,
        entityType: TASK_REMINDER_ENTITY_TYPE,
        entitySyncId,
        labelFa,
        appScope: getCurrentActiveAppScope(),
        opId,
      });
      return { status: 'queued', pendingId: entry.id, entitySyncId };
    } catch (e: any) {
      return {
        status: 'rejected',
        httpStatus: 0,
        code: 'queue_failed',
        message: e?.message || TASK_MESSAGES.queueFailed,
      };
    }
  }
}
