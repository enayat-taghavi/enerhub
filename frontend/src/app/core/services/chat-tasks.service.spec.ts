import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SKIP_OFFLINE } from '../interceptors/offline.interceptor';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';
import { ChatTask, ChatTasksService, chatTaskErrorText, chatTaskLabel, chatTaskTargetsText } from './chat-tasks.service';

function task(over: Partial<ChatTask> = {}): ChatTask {
  return {
    id: 7, title: 'ارسال گزارش', description: '', priority: 'normal', status: 'in_progress', company_id: 1,
    section_id: null, created_by: { id: 1, name: 'مینا' }, is_creator: true, conversation_id: 3, message_id: 50,
    message_text: 'متن', sender_name: 'مینا', message_sent_at: null, can_open_message: true, attachments: [],
    branches: [
      { task_id: 11, revision: 1, target: { id: 2, name: 'علی' }, is_mine: false, is_open: true, outcome: null,
        started_at: '2026-11-07T10:00:00Z', due_at: '2026-11-09T10:00:00Z', due_at_shamsi: '۱۸ آبان', closed_at: null, reply: '' },
    ],
    created_at: '2026-11-07T09:00:00Z',
    ...over,
  };
}

describe('chat-tasks helpers', () => {
  it('builds the short label under the message', () => {
    expect(chatTaskLabel(task())).toBe('کار · علی · مهلت ۱۸ آبان · در حال انجام');
  });

  it('names one target, or the first plus the count of others', () => {
    const t = task();
    const two = task({ branches: [...t.branches, { ...t.branches[0], task_id: 12, target: { id: 3, name: 'سارا' } }] });
    expect(chatTaskTargetsText(t)).toBe('علی');
    expect(chatTaskTargetsText(two)).toBe('علی و 1 نفر دیگر');
  });

  it('maps unreachable server to the online-only text and keeps server errors', () => {
    expect(chatTaskErrorText({ status: 530 }, 'x', 'ساخت کار')).toBe('ساخت کار نیاز به اتصال به اینترنت دارد');
    expect(chatTaskErrorText({ status: 0 }, 'x')).toBe('کار نیاز به اتصال به اینترنت دارد');
    expect(chatTaskErrorText({ status: 400, error: { error: 'شرکت نامعتبر است' } }, 'x')).toBe('شرکت نامعتبر است');
    expect(chatTaskErrorText({ status: 500 }, 'انجام نشد')).toBe('انجام نشد');
  });
});

describe('ChatTasksService', () => {
  let service: ChatTasksService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(ChatTasksService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('creates online only (no offline queue) with the expected body', async () => {
    const p = service.create({ messageId: '50', companyId: 1, targets: [2, 1], title: ' عنوان ', priority: 'urgent', description: '' });
    const req = http.expectOne('/api/communications/chat-tasks/');
    expect(req.request.method).toBe('POST');
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(true);
    expect(req.request.context.get(SKIP_GLOBAL_ERROR_TOAST)).toBe(true);
    expect(req.request.body).toEqual({ message_id: 50, company_id: 1, targets: [2, 1], priority: 'urgent', title: 'عنوان' });
    req.flush(task());
    await p;
    expect(service.tasksByMessage().get('50')?.map(t => t.id)).toEqual([7]);
  });

  it('lists a conversation and indexes tasks by message for the label', async () => {
    const p = service.list({ conversationId: 3 });
    const req = http.expectOne(r => r.url === '/api/communications/chat-tasks/' && r.params.get('conversation_id') === '3');
    req.flush([task(), task({ id: 8, message_id: 51 })]);
    await p;
    expect(service.tasksByMessage().get('51')?.[0].id).toBe(8);
  });

  it('sends the branch, reason and revision with an action and refreshes the label', async () => {
    const first = service.list({ conversationId: 3 });
    http.expectOne(r => r.params.get('conversation_id') === '3').flush([task()]);
    await first;
    const p = service.act(7, 'decline', { branchId: 11, reason: 'وقت ندارم', revision: 1 });
    const req = http.expectOne('/api/communications/chat-tasks/7/action/');
    expect(req.request.body).toEqual({ action: 'decline', task_id: 11, reason: 'وقت ندارم', revision: 1 });
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(true);
    req.flush(task({ status: 'declined' }));
    await p;
    expect(service.tasksByMessage().get('50')?.[0].status).toBe('declined');
  });

  it('a failed action leaves the stored task unchanged', async () => {
    const first = service.list({ conversationId: 3 });
    http.expectOne(r => r.params.get('conversation_id') === '3').flush([task()]);
    await first;
    const p = service.act(7, 'cancel');
    http.expectOne('/api/communications/chat-tasks/7/action/').flush({ error: 'x' }, { status: 503, statusText: 'x' });
    await expect(p).rejects.toBeTruthy();
    expect(service.tasksByMessage().get('50')?.[0].status).toBe('in_progress');
  });
});
