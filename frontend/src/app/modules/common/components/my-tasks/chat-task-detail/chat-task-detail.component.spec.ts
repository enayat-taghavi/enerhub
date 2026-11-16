import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ChatTaskDetailComponent } from './chat-task-detail.component';
import { ChatTask, ChatTasksService } from '../../../../../core/services/chat-tasks.service';
import { CommunicationService } from '../../../../../core/services/communication.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';

function task(over: Partial<ChatTask> = {}): ChatTask {
  return {
    id: 7, title: 'ارسال گزارش', description: '', priority: 'normal', status: 'open', company_id: 1, section_id: null,
    created_by: { id: 1, name: 'مینا' }, is_creator: false, conversation_id: 3, message_id: 50, message_text: 'متن',
    sender_name: 'مینا', message_sent_at: null, can_open_message: true, attachments: [],
    branches: [{ task_id: 11, revision: 2, target: { id: 2, name: 'علی' }, is_mine: true, is_open: true, outcome: null,
      started_at: null, due_at: null, due_at_shamsi: '', closed_at: null, reply: '' }],
    created_at: '',
    ...over,
  };
}

describe('ChatTaskDetailComponent', () => {
  const get = vi.fn();
  const act = vi.fn();
  const toast = { success: vi.fn(), error: vi.fn() };
  const confirm = { open: vi.fn(), isOpen: () => false };
  const comm = { isChatDrawerOpen: signal(false), openConversationFromNotification: vi.fn() };

  async function setup(t: ChatTask) {
    get.mockResolvedValue(t);
    TestBed.configureTestingModule({
      imports: [ChatTaskDetailComponent],
      providers: [
        { provide: ChatTasksService, useValue: { get, act } },
        { provide: CommunicationService, useValue: comm },
        { provide: ToastService, useValue: toast },
        { provide: ConfirmDialogService, useValue: confirm },
      ],
    });
    TestBed.overrideComponent(ChatTaskDetailComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(ChatTaskDetailComponent);
    fixture.componentRef.setInput('taskId', 7);
    fixture.detectChanges();
    await new Promise(r => setTimeout(r, 0));
    return fixture.componentInstance;
  }

  beforeEach(() => {
    get.mockReset();
    act.mockReset();
    confirm.open.mockReset();
    confirm.open.mockResolvedValue(true);
    toast.success.mockReset();
    comm.openConversationFromNotification.mockReset();
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  });

  it('loads the task by id', async () => {
    const c = await setup(task());
    expect(get).toHaveBeenCalledWith(7);
    expect(c.task()?.id).toBe(7);
  });

  it('404 shows a not-found text', async () => {
    get.mockRejectedValue({ status: 404 });
    TestBed.configureTestingModule({
      imports: [ChatTaskDetailComponent],
      providers: [
        { provide: ChatTasksService, useValue: { get, act } },
        { provide: CommunicationService, useValue: comm },
        { provide: ToastService, useValue: toast },
        { provide: ConfirmDialogService, useValue: confirm },
      ],
    });
    TestBed.overrideComponent(ChatTaskDetailComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(ChatTaskDetailComponent);
    fixture.componentRef.setInput('taskId', 7);
    fixture.detectChanges();
    await new Promise(r => setTimeout(r, 0));
    expect(fixture.componentInstance.loadError()).toBe('این کار پیدا نشد یا دسترسی به آن ندارید');
  });

  it('decline needs a reason and sends nothing without one', async () => {
    const c = await setup(task());
    await c.act('decline', c.task()!.branches[0]);
    expect(act).not.toHaveBeenCalled();
    expect(c.actionError()).toBe('برای «نمی‌توانم» نوشتن دلیل لازم است');
  });

  it('done sends the branch, the reply and the revision', async () => {
    const c = await setup(task());
    c.replyText = 'فرستادم';
    act.mockResolvedValue(task({ status: 'done' }));
    const changed = vi.fn();
    c.changed.subscribe(changed);
    await c.act('done', c.task()!.branches[0]);
    expect(act).toHaveBeenCalledWith(7, 'done', { branchId: 11, reason: 'فرستادم', revision: 2 });
    expect(c.task()?.status).toBe('done');
    expect(changed).toHaveBeenCalled();
    expect(c.replyText).toBe('');
  });

  it('offline action shows the online-only text and keeps the typed reply', async () => {
    const c = await setup(task());
    c.replyText = 'دلیل';
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    await c.act('decline', c.task()!.branches[0]);
    expect(act).not.toHaveBeenCalled();
    expect(c.actionError()).toBe('اقدام روی کار نیاز به اتصال به اینترنت دارد');
    expect(c.replyText).toBe('دلیل');
  });

  it('409 keeps the reply and reloads the task', async () => {
    const c = await setup(task());
    c.replyText = 'دلیل';
    act.mockRejectedValue({ status: 409, error: { error: 'این کار را نفر دیگری انجام داده است' } });
    await c.act('decline', c.task()!.branches[0]);
    await new Promise(r => setTimeout(r, 0));
    expect(c.actionError()).toBe('این کار را نفر دیگری انجام داده است');
    expect(c.replyText).toBe('دلیل');
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('creator cancel goes to all open branches (no branch id)', async () => {
    const c = await setup(task({ is_creator: true }));
    act.mockResolvedValue(task({ is_creator: true, status: 'cancelled' }));
    await c.cancelTask();
    expect(confirm.open).toHaveBeenCalled();
    expect(act).toHaveBeenCalledWith(7, 'cancel');
  });

  it('creator cancel does nothing when the confirmation is declined', async () => {
    const c = await setup(task({ is_creator: true }));
    confirm.open.mockResolvedValue(false);
    await c.cancelTask();
    expect(act).not.toHaveBeenCalled();
  });

  it('set_due rejects a past time', async () => {
    const c = await setup(task({ is_creator: true }));
    c.onDateSelect({ shamsi: '1400/01/01', gregorian: '2021-03-21' });
    c.dueTime.set('10:00');
    await c.saveDue();
    expect(act).not.toHaveBeenCalled();
    expect(c.actionError()).toBe('مهلت باید در آینده باشد');
  });

  it('go to message opens the conversation and jumps to the message', async () => {
    const c = await setup(task());
    c.openMessage(c.task()!);
    expect(comm.isChatDrawerOpen()).toBe(true);
    expect(comm.openConversationFromNotification).toHaveBeenCalledWith(3, 50);
  });
});
