// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { AuthService } from '../auth/auth.service';
import { SKIP_OFFLINE } from '../interceptors/offline.interceptor';
import { OfflineSyncService } from './offline-sync.service';
import { TASK_REMINDER_ENTITY_TYPE, TaskRemindersService } from './task-reminders.service';
import { TaskReminder } from '../models/tasks.model';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const UID = 7;

function reminder(over: Partial<TaskReminder> = {}): TaskReminder {
  return {
    id: 10,
    title: 'تماس با تأمین‌کننده',
    note: 'پیگیری فاکتور',
    remind_at: '2026-11-20T09:00:00+03:30',
    remind_at_shamsi: '۱۴۰۵/۰۸/۲۹ ۰۹:۰۰',
    recurrence: 'none',
    recurrence_fa: 'بدون تکرار',
    recurrence_until: null,
    is_open: true,
    sent_at: null,
    task_id: 15,
    task_title: 'گزارش',
    message_id: null,
    conversation_id: null,
    message_text: '',
    sender_name: '',
    created_at: '2026-11-18T10:00:00Z',
    ...over,
  };
}

describe('TaskRemindersService', () => {
  let service: TaskRemindersService;
  let http: HttpTestingController;
  let sync: {
    enqueue: ReturnType<typeof vi.fn>;
    getQueueEntries: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    sync = {
      enqueue: vi.fn(async (method: string, url: string, body: any, meta: any) => ({
        id: 21,
        method,
        url,
        body,
        createdAt: Date.now(),
        retryCount: 0,
        status: 'pending',
        ...meta,
      })),
      getQueueEntries: vi.fn(async () => []),
    };

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        TaskRemindersService,
        { provide: AuthService, useValue: { user: signal({ id: UID }) } },
        { provide: OfflineSyncService, useValue: sync },
      ],
    });
    service = TestBed.inject(TaskRemindersService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('1. list reads reminders without SKIP_OFFLINE', async () => {
    const p = service.list('sent');
    const req = http.expectOne((r) => r.url === '/api/tasks/reminders/' && r.params.get('status') === 'sent');
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(false);
    req.flush([reminder({ is_open: false })]);

    const res = await p;
    expect(res).toHaveLength(1);
    expect(res[0].id).toBe(10);
  });

  it('2. online create posts reminder payload and returns done; 400 does not queue', async () => {
    const p = service.create({
      title: '  پیگیری  ',
      note: 'یادداشت',
      remind_at: '2026-11-20T09:00:00+03:30',
      recurrence: 'weekly',
      recurrence_until: '2026-12-20',
      task_id: 15,
    });
    const req = http.expectOne('/api/tasks/reminders/');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      title: 'پیگیری',
      note: 'یادداشت',
      remind_at: '2026-11-20T09:00:00+03:30',
      recurrence: 'weekly',
      recurrence_until: '2026-12-20',
      task_id: 15,
    });
    req.flush(reminder());
    expect(await p).toMatchObject({ status: 'done', data: { id: 10 } });

    const pBad = service.create({ remind_at: '2026-11-20T09:00:00+03:30' });
    const reqBad = http.expectOne('/api/tasks/reminders/');
    reqBad.flush({ error: 'عنوان یا یادداشت لازم است', code: 'empty' }, { status: 400, statusText: 'Bad Request' });
    expect(await pBad).toEqual({
      status: 'rejected',
      httpStatus: 400,
      code: 'empty',
      message: 'عنوان یا یادداشت لازم است',
    });
    expect(sync.enqueue).not.toHaveBeenCalled();
  });

  it('3. offline or unreachable create, update and cancel enqueue task_reminder operations', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const outCreate = await service.create({ title: 'آفلاین', remind_at: '2026-11-20T09:00:00+03:30' });
    expect(outCreate.status).toBe('queued');
    expect(sync.enqueue.mock.calls[0][3]).toMatchObject({
      entityType: TASK_REMINDER_ENTITY_TYPE,
      labelFa: 'یادآوری: آفلاین',
    });
    expect(sync.enqueue.mock.calls[0][3].entitySyncId).toMatch(/^reminder-.*-create$/);

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const pUpdate = service.update(10, { title: 'ویرایش' });
    http.expectOne('/api/tasks/reminders/10/').flush(null, { status: 530, statusText: 'CF' });
    expect((await pUpdate).status).toBe('queued');
    expect(sync.enqueue.mock.calls[1][0]).toBe('PATCH');
    expect(sync.enqueue.mock.calls[1][3].entitySyncId).toBe('reminder-10-update');

    const pCancel = service.cancel(10, 'پیگیری');
    http.expectOne('/api/tasks/reminders/10/').flush(null, { status: 0, statusText: 'Offline' });
    expect((await pCancel).status).toBe('queued');
    expect(sync.enqueue.mock.calls[2][0]).toBe('DELETE');
    expect(sync.enqueue.mock.calls[2][3].entitySyncId).toBe('reminder-10-cancel');
  });

  it('4. pendingReminders reads back queued task_reminder rows for current user', async () => {
    sync.getQueueEntries.mockResolvedValue([
      {
        id: 31,
        method: 'POST',
        url: '/api/tasks/reminders/',
        body: { title: 'تست', note: '', remind_at: '2026-11-21T08:00:00+03:30', recurrence: 'daily' },
        entityType: TASK_REMINDER_ENTITY_TYPE,
        entitySyncId: 'reminder-1-create',
        labelFa: 'یادآوری: تست',
        userId: UID,
        createdAt: 500,
      },
      {
        id: 32,
        method: 'DELETE',
        url: '/api/tasks/reminders/10/',
        body: null,
        entityType: TASK_REMINDER_ENTITY_TYPE,
        entitySyncId: 'reminder-10-cancel',
        userId: 99,
        createdAt: 501,
      },
    ]);

    const rows = await service.pendingReminders();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      queueId: 31,
      method: 'POST',
      title: 'تست',
      recurrence: 'daily',
      labelFa: 'یادآوری: تست',
    });
  });
});
