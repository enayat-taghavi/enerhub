// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { Subject } from 'rxjs';
import { AuthService } from '../auth/auth.service';
import { WebSocketService } from '../http/websocket.service';
import {
  CROSS_COMPANY_CACHE,
  FORCE_NETWORK_REFRESH,
  SKIP_OFFLINE,
  SKIP_QUEUE_MERGE,
} from '../interceptors/offline.interceptor';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';
import { OfflineSyncService } from './offline-sync.service';
import {
  TASK_ACTION_ENTITY_TYPE,
  TASK_CREATE_ENTITY_TYPE,
  TasksService,
} from './tasks.service';
import { TaskDetail, TaskListPage } from '../models/tasks.model';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const UID = 7;

function taskDetail(over: Partial<TaskDetail> = {}): TaskDetail {
  return {
    id: 15,
    title: 'ارسال گزارش',
    priority: 'normal',
    source: 'menu',
    company: { id: 1, name: 'شرکت' },
    section: null,
    created_by: { id: UID, name: 'مینا' },
    is_creator: true,
    is_closed: false,
    due_at: null,
    due_at_shamsi: '',
    created_at: '2026-11-18T10:00:00Z',
    created_at_shamsi: '۱۴۰۵/۰۸/۲۷ ۱۰:۰۰',
    closed_at: null,
    waiting_me: false,
    my_assignment: null,
    assignments_summary: { total: 1, open: 1, waiting_me: 0 },
    conversation_id: null,
    message_id: null,
    description: 'توضیح',
    needs_approval: true,
    message_text: '',
    sender_name: '',
    message_sent_at: null,
    can_open_message: false,
    message_files: [],
    events: [],
    assignments: [],
    task_actions: ['cancel', 'set_due'],
    ...over,
  };
}

describe('TasksService', () => {
  let service: TasksService;
  let http: HttpTestingController;
  let user: ReturnType<typeof signal<any>>;
  let sync: {
    enqueue: ReturnType<typeof vi.fn>;
    getQueueEntries: ReturnType<typeof vi.fn>;
    invalidateCache: ReturnType<typeof vi.fn>;
    syncOutcome$: Subject<any>;
  };
  let notifications$: Subject<any>;
  let skipLiveEvent: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    user = signal<any>({ id: UID });
    sync = {
      enqueue: vi.fn(async (method: string, url: string, body: any, meta: any) => ({
        id: 41,
        method,
        url,
        body,
        createdAt: Date.now(),
        retryCount: 0,
        status: 'pending',
        ...meta,
      })),
      getQueueEntries: vi.fn(async () => []),
      invalidateCache: vi.fn(async () => undefined),
      syncOutcome$: new Subject<any>(),
    };
    notifications$ = new Subject<any>();
    skipLiveEvent = vi.fn(() => false);

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        TasksService,
        { provide: AuthService, useValue: { user } },
        { provide: OfflineSyncService, useValue: sync },
        { provide: WebSocketService, useValue: { notifications$, skipLiveEvent, tabId: 'tab_me' } },
      ],
    });
    service = TestBed.inject(TasksService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('1. reads go through the normal offline interceptor (no SKIP_OFFLINE)', async () => {
    const pList = service.list('created', { q: 'گزارش', page: 2, page_size: 20 });
    const reqList = http.expectOne((r) => r.url === '/api/tasks/');
    expect(reqList.request.context.get(SKIP_OFFLINE)).toBe(false);
    expect(reqList.request.params.get('box')).toBe('created');
    expect(reqList.request.params.get('q')).toBe('گزارش');
    expect(reqList.request.params.get('page')).toBe('2');
    reqList.flush({ count: 0, page: 2, page_size: 20, results: [] } as TaskListPage);
    await pList;

    const pConv = service.listForConversation(99);
    const reqConv = http.expectOne((r) => r.url === '/api/tasks/' && r.params.get('conversation_id') === '99');
    expect(reqConv.request.context.get(SKIP_OFFLINE)).toBe(false);
    reqConv.flush([]);
    await pConv;

    const pGet = service.get(15);
    const reqGet = http.expectOne('/api/tasks/15/');
    expect(reqGet.request.context.get(SKIP_OFFLINE)).toBe(false);
    reqGet.flush(taskDetail());
    await pGet;

    const pUsers = service.assignableUsers(1, 'عل');
    const reqUsers = http.expectOne((r) => r.url === '/api/tasks/assignable-users/' && r.params.get('company') === '1');
    expect(reqUsers.request.context.get(SKIP_OFFLINE)).toBe(false);
    expect(reqUsers.request.params.get('q')).toBe('عل');
    reqUsers.flush([{ id: 2, name: 'علی' }]);
    await pUsers;

    const pPrev = service.messagePreview(55);
    const reqPrev = http.expectOne('/api/tasks/message-preview/55/');
    expect(reqPrev.request.context.get(SKIP_OFFLINE)).toBe(false);
    reqPrev.flush({ message_id: 55, conversation_id: 9, text: 'سلام', sender_name: 'علی', sent_at: null, files: [] });
    await pPrev;
  });

  it('2. online create sends multipart FormData with assignee_ids as JSON array string and refreshes counts', async () => {
    const voice = new File(['v'], 'voice.webm', { type: 'audio/webm' });
    const doc = new File(['d'], 'doc.pdf', { type: 'application/pdf' });
    const p = service.create({
      company_id: 3,
      section_id: 8,
      title: '  گزارش ماهانه  ',
      description: 'توضیح کامل',
      priority: 'urgent',
      assignee_ids: [2, 5],
      needs_approval: false,
      voice,
      files: [doc],
    });

    const req = http.expectOne('/api/tasks/');
    expect(req.request.method).toBe('POST');
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(true);
    expect(req.request.context.get(SKIP_GLOBAL_ERROR_TOAST)).toBe(true);
    expect(req.request.body instanceof FormData).toBe(true);
    const fd = req.request.body as FormData;
    expect(fd.get('company_id')).toBe('3');
    expect(fd.get('section_id')).toBe('8');
    expect(fd.get('title')).toBe('گزارش ماهانه');
    expect(fd.get('priority')).toBe('urgent');
    expect(fd.get('assignee_ids')).toBe('[2,5]');
    expect(fd.get('needs_approval')).toBe('false');
    expect((fd.get('voice') as File).name).toBe('voice.webm');
    expect((fd.get('file_0') as File).name).toBe('doc.pdf');

    req.flush(taskDetail({ id: 77 }));
    const out = await p;
    expect(out).toMatchObject({ status: 'done', data: { id: 77 } });

    const countsReq = http.expectOne('/api/tasks/counts/');
    countsReq.flush({ waiting_me: 4, open_created: 2, open_assigned: 1 });
    await Promise.resolve();
    expect(service.waitingMe()).toBe(4);
  });

  it('3. offline create queues one row with files and returns queued', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const voice = new File(['v'], 'note.webm', { type: 'audio/webm' });
    const doc = new File(['d'], 'a.pdf', { type: 'application/pdf' });

    const out = await service.create({
      company_id: 1,
      title: 'کار آفلاین',
      assignee_ids: [4],
      voice,
      files: [doc],
    });

    expect(out.status).toBe('queued');
    expect(sync.enqueue).toHaveBeenCalledTimes(1);
    const [method, url, body, meta, files] = sync.enqueue.mock.calls[0];
    expect(method).toBe('POST');
    expect(url).toBe('/api/tasks/');
    expect(body.assignee_ids).toBe('[4]');
    expect(meta.entityType).toBe(TASK_CREATE_ENTITY_TYPE);
    expect(meta.entitySyncId).toMatch(/^task-new-/);
    expect(meta.labelFa).toBe('کار تازه: کار آفلاین');
    expect(files.map((f: any) => f.field)).toEqual(['voice', 'file_0']);
  });

  for (const status of [0, 502, 503, 504, 530]) {
    it(`4. server unreachable (${status}) on create queues the task`, async () => {
      const p = service.create({ company_id: 1, title: 'کار', assignee_ids: [2] });
      const req = http.expectOne('/api/tasks/');
      req.flush(null, { status, statusText: 'Unreachable' });

      const out = await p;
      expect(out.status).toBe('queued');
      expect(sync.enqueue).toHaveBeenCalledTimes(1);
      expect(sync.enqueue.mock.calls[0][3].entityType).toBe(TASK_CREATE_ENTITY_TYPE);
    });
  }

  it('5. create 400 does not queue and returns the server error message', async () => {
    const p = service.create({ company_id: 1, title: '', assignee_ids: [2] });
    const req = http.expectOne('/api/tasks/');
    req.flush({ error: 'عنوان لازم است', code: 'title_required' }, { status: 400, statusText: 'Bad Request' });

    const out = await p;
    expect(out).toEqual({
      status: 'rejected',
      httpStatus: 400,
      code: 'title_required',
      message: 'عنوان لازم است',
    });
    expect(sync.enqueue).not.toHaveBeenCalled();
  });

  it('6. online act sends revision and refreshes counts', async () => {
    const p = service.act(15, 30, { action: 'submit', revision: 4, text: 'انجام شد' });
    const req = http.expectOne('/api/tasks/15/assignments/30/action/');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ action: 'submit', revision: 4, text: 'انجام شد' });
    req.flush(taskDetail());

    const out = await p;
    expect(out.status).toBe('done');

    const countsReq = http.expectOne('/api/tasks/counts/');
    countsReq.flush({ waiting_me: 1, open_created: 0, open_assigned: 1 });
    await Promise.resolve();
    expect(service.waitingMe()).toBe(1);
  });

  it('7. act 409 returns conflict with the server message and refreshes counts', async () => {
    const p = service.act(15, 30, { action: 'approve', revision: 2 });
    const req = http.expectOne('/api/tasks/15/assignments/30/action/');
    req.flush(
      { error: 'این کار در این فاصله تغییر کرده است؛ صفحه را تازه کنید.', code: 'task_changed' },
      { status: 409, statusText: 'Conflict' }
    );

    const out = await p;
    expect(out).toEqual({
      status: 'conflict',
      message: 'این کار در این فاصله تغییر کرده است؛ صفحه را تازه کنید.',
    });
    expect(sync.enqueue).not.toHaveBeenCalled();

    http.expectOne('/api/tasks/counts/').flush({ waiting_me: 2, open_created: 1, open_assigned: 1 });
  });

  it('8. offline comment queues with a uuid sync id and allows multiple comments, while state actions deduplicate', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

    const c1 = await service.act(15, 30, { action: 'comment', text: 'یادداشت ۱', taskTitle: 'کار' });
    const c2 = await service.act(15, 30, { action: 'comment', text: 'یادداشت ۲', taskTitle: 'کار' });
    expect(c1.status).toBe('queued');
    expect(c2.status).toBe('queued');
    expect(sync.enqueue).toHaveBeenCalledTimes(2);
    const id1 = sync.enqueue.mock.calls[0][3].entitySyncId;
    const id2 = sync.enqueue.mock.calls[1][3].entitySyncId;
    expect(id1).toMatch(/^task-15-a30-c/);
    expect(id2).toMatch(/^task-15-a30-c/);
    expect(id1).not.toBe(id2);

    const s1 = await service.act(15, 30, { action: 'start', revision: 1, taskTitle: 'کار' });
    expect(s1.status).toBe('queued');
    expect(sync.enqueue).toHaveBeenCalledTimes(3);
    expect(sync.enqueue.mock.calls[2][3].entitySyncId).toBe('task-15-a30-r1-start');

    sync.getQueueEntries.mockResolvedValueOnce([
      {
        id: 50,
        method: 'POST',
        url: '/api/tasks/15/assignments/30/action/',
        body: { action: 'start', revision: 1 },
        entityType: TASK_ACTION_ENTITY_TYPE,
        entitySyncId: 'task-15-a30-r1-start',
        userId: UID,
        createdAt: 100,
      },
    ]);
    const s2 = await service.act(15, 30, { action: 'submit', revision: 1, taskTitle: 'کار' });
    expect(s2.status).toBe('queued');
    expect(sync.enqueue).toHaveBeenCalledTimes(3);
  });

  it('9. unreachable act with files queues FormData files for staged upload', async () => {
    const file = new File(['x'], 'proof.pdf', { type: 'application/pdf' });
    const p = service.act(15, 30, { action: 'submit', revision: 3, text: 'تحویل', files: [file] });
    const req = http.expectOne('/api/tasks/15/assignments/30/action/');
    expect(req.request.body instanceof FormData).toBe(true);
    req.flush(null, { status: 530, statusText: 'CF' });

    const out = await p;
    expect(out.status).toBe('queued');
    const files = sync.enqueue.mock.calls[0][4];
    expect(files).toHaveLength(1);
    expect(files[0].field).toBe('file_0');
  });

  it('10. taskAct sends task-level action online and queues when offline', async () => {
    const p = service.taskAct(15, { action: 'cancel', text: 'لغو شد', taskTitle: 'گزارش' });
    const req = http.expectOne('/api/tasks/15/action/');
    expect(req.request.body).toEqual({ action: 'cancel', text: 'لغو شد' });
    req.flush(taskDetail({ is_closed: true }));
    expect((await p).status).toBe('done');
    http.expectOne('/api/tasks/counts/').flush({ waiting_me: 0, open_created: 0, open_assigned: 0 });

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const qOut = await service.taskAct(15, { action: 'set_due', due_at: '2026-11-20T12:00:00+03:30' });
    expect(qOut.status).toBe('queued');
    expect(sync.enqueue.mock.calls[0][1]).toBe('/api/tasks/15/action/');
  });

  it('11. pendingCreates and pendingActions read queued rows for the current user only', async () => {
    sync.getQueueEntries.mockResolvedValue([
      {
        id: 1,
        method: 'POST',
        url: '/api/tasks/',
        body: { company_id: 2, title: 'کار در صف', assignee_ids: '[3,4]', priority: 'urgent', needs_approval: 'true' },
        entityType: TASK_CREATE_ENTITY_TYPE,
        entitySyncId: 'task-new-1',
        labelFa: 'کار تازه: کار در صف',
        fileCount: 2,
        userId: UID,
        createdAt: 1000,
      },
      {
        id: 2,
        method: 'POST',
        url: '/api/tasks/',
        body: { company_id: 2, title: 'مال دیگری', assignee_ids: '[9]' },
        entityType: TASK_CREATE_ENTITY_TYPE,
        entitySyncId: 'task-new-other',
        userId: 99,
        createdAt: 1001,
      },
      {
        id: 3,
        method: 'POST',
        url: '/api/tasks/15/assignments/30/action/',
        body: { action: 'comment', text: 'پیام صف' },
        entityType: TASK_ACTION_ENTITY_TYPE,
        entitySyncId: 'task-15-a30-c1',
        labelFa: 'یادداشت کار: گزارش',
        fileCount: 1,
        userId: UID,
        createdAt: 1002,
      },
      {
        id: 4,
        method: 'POST',
        url: '/api/tasks/99/assignments/31/action/',
        body: { action: 'start', revision: 1 },
        entityType: TASK_ACTION_ENTITY_TYPE,
        entitySyncId: 'task-99-a31-r1-start',
        userId: UID,
        createdAt: 1003,
      },
    ]);

    const creates = await service.pendingCreates();
    expect(creates).toHaveLength(1);
    expect(creates[0]).toMatchObject({
      queueId: 1,
      title: 'کار در صف',
      assigneeIds: [3, 4],
      priority: 'urgent',
      fileCount: 2,
    });

    const actions = await service.pendingActions(15);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      queueId: 3,
      taskId: 15,
      assignmentId: 30,
      action: 'comment',
      text: 'پیام صف',
      fileCount: 1,
    });
  });

  it('12. waitingMe updates on a task event of any company and ignores non-task events and own-tab echo', async () => {
    notifications$.next({ type: 'document_changed', doc_type: 'letter', doc_id: 1, action: 'status_changed' });
    http.expectNone('/api/tasks/counts/');

    notifications$.next({ type: 'document_changed', doc_type: 'task', doc_id: 15, action: 'updated', client_tab_id: 'tab_me' });
    http.expectNone('/api/tasks/counts/');

    // the tasks list covers all the user's companies: a task event of a non-active company is not skipped
    skipLiveEvent.mockReturnValue(true);
    const received: any[] = [];
    const sub = service.events$.subscribe((ev) => received.push(ev));
    notifications$.next({ type: 'document_changed', doc_type: 'task', doc_id: 15, action: 'updated', company_id: 99 });

    const req = http.expectOne('/api/tasks/counts/');
    req.flush({ waiting_me: 6, open_created: 2, open_assigned: 4 });
    await Promise.resolve();

    expect(service.waitingMe()).toBe(6);
    // نسخهٔ آفلاین پاک نمی‌شود؛ فقط پاسخ تازهٔ سرور جای آن را می‌گیرد
    expect(sync.invalidateCache).not.toHaveBeenCalled();
    expect(received).toHaveLength(1);
    expect(received[0].doc_id).toBe(15);
    sub.unsubscribe();
  });

  it('13. list sets cross-company/skip-merge/skip-toast/forceRefresh flags and optional filters, and online create invalidates cache', async () => {
    const pList = service.list('assigned', {
      q: 'گمرک',
      company: 4,
      priority: 'urgent',
      page: 2,
      forceRefresh: true,
    });
    const reqList = http.expectOne((r) => r.url === '/api/tasks/');
    expect(reqList.request.params.get('box')).toBe('assigned');
    expect(reqList.request.params.get('company')).toBe('4');
    expect(reqList.request.params.get('priority')).toBe('urgent');
    expect(reqList.request.context.get(SKIP_OFFLINE)).toBe(false);
    expect(reqList.request.context.get(CROSS_COMPANY_CACHE)).toBe(true);
    expect(reqList.request.context.get(SKIP_QUEUE_MERGE)).toBe(true);
    expect(reqList.request.context.get(SKIP_GLOBAL_ERROR_TOAST)).toBe(true);
    expect(reqList.request.context.get(FORCE_NETWORK_REFRESH)).toBe(true);
    reqList.flush({ count: 0, page: 2, page_size: 30, results: [] } as TaskListPage);
    await pList;

    const pCreate = service.create({ company_id: 1, title: 'کار نو', assignee_ids: [2] });
    const reqCreate = http.expectOne('/api/tasks/');
    reqCreate.flush(taskDetail({ id: 91 }));
    await pCreate;
    http.expectOne('/api/tasks/counts/').flush({ waiting_me: 1, open_created: 1, open_assigned: 0 });
    expect(sync.invalidateCache).toHaveBeenCalledWith('/api/tasks');
  });
});
