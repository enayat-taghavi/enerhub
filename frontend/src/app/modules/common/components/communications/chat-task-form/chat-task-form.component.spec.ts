import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ChatTaskFormComponent, chatTaskDefaultTitle, orderChatTaskPeople } from './chat-task-form.component';
import { ChatTasksService } from '../../../../../core/services/chat-tasks.service';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { WorkflowApiService } from '../../../../../core/api/workflow-api.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';

describe('chat task form helpers', () => {
  it('puts me first, then conversation members, then other colleagues; drops non-colleague members', () => {
    const people = orderChatTaskPeople(
      { id: 1, name: 'خودم' },
      [{ id: 4, name: 'رضا' }, { id: 2, name: 'علی' }, { id: 1, name: 'من' }],
      [1, 2, 9]
    );
    expect(people.map(p => p.id)).toEqual([1, 2, 4]);
    expect(people[0].isMe).toBe(true);
    expect(people[1].inConversation).toBe(true);
    expect(people[2].inConversation).toBeFalsy();
  });

  it('prefills the title from the first non-empty line, at most 80 characters', () => {
    expect(chatTaskDefaultTitle('\n  سلام  \nدوم')).toBe('سلام');
    expect(chatTaskDefaultTitle('ا'.repeat(100)).length).toBe(80);
    expect(chatTaskDefaultTitle(null)).toBe('');
  });
});

describe('ChatTaskFormComponent', () => {
  const create = vi.fn();
  const success = vi.fn();
  let companies: { id: number; name: string }[];

  function setup() {
    TestBed.configureTestingModule({
      imports: [ChatTaskFormComponent],
      providers: [
        { provide: ChatTasksService, useValue: { create } },
        { provide: ActiveCompanyService, useValue: { get availableCompanies() { return companies; }, activeCompanyId: 2 } },
        { provide: WorkflowApiService, useValue: { getSubstituteCandidates: vi.fn(() => of([{ id: 5, name: 'علی' }])) } },
        { provide: ToastService, useValue: { success, error: vi.fn() } },
      ],
    });
    TestBed.overrideComponent(ChatTaskFormComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(ChatTaskFormComponent);
    fixture.componentRef.setInput('message', { id: '50', text: 'گزارش هفته', created_at: '' } as any);
    fixture.componentRef.setInput('me', { id: 1, name: 'خودم' });
    fixture.componentRef.setInput('conversationMemberIds', [1, 5]);
    fixture.detectChanges();
    return fixture.componentInstance;
  }

  beforeEach(() => {
    create.mockReset();
    success.mockReset();
    companies = [{ id: 1, name: 'الف' }, { id: 2, name: 'ب' }];
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  });

  it('defaults to the active company, prefills the title and lists me first', async () => {
    const c = setup();
    await Promise.resolve();
    expect(c.companyId()).toBe(2);
    expect(c.title()).toBe('گزارش هفته');
    expect(c.people().map(p => p.id)).toEqual([1, 5]);
  });

  it('caps the recipients at 20', () => {
    const c = setup();
    for (let i = 1; i <= 25; i++) c.toggle(i);
    expect(c.selected().size).toBe(20);
  });

  it('submits the chosen recipients and emits created', async () => {
    const c = setup();
    const created = vi.fn();
    c.created.subscribe(created);
    c.toggle(1);
    c.toggle(5);
    c.priority.set('urgent');
    create.mockResolvedValue({ id: 9 });
    await c.submit();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ messageId: '50', companyId: 2, targets: [1, 5], priority: 'urgent', dueAt: null }));
    expect(created).toHaveBeenCalledWith({ id: 9 });
  });

  it('offline: shows the online-only text and sends nothing', async () => {
    const c = setup();
    c.toggle(1);
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    await c.submit();
    expect(create).not.toHaveBeenCalled();
    expect(c.serverError()).toBe('ساخت کار نیاز به اتصال به اینترنت دارد');
  });

  it('server error keeps the form open with the typed text', async () => {
    const c = setup();
    c.toggle(5);
    c.description.set('توضیح مهم');
    const created = vi.fn();
    c.created.subscribe(created);
    create.mockRejectedValue({ status: 400, error: { error: 'گیرنده عضو شرکت نیست', code: 'target_not_member' } });
    await c.submit();
    expect(created).not.toHaveBeenCalled();
    expect(c.serverError()).toBe('گیرنده عضو شرکت نیست');
    expect(c.description()).toBe('توضیح مهم');
  });

  it('no company available: shows an error and the submit stays blocked', () => {
    companies = [];
    const c = setup();
    expect(c.companyId()).toBeNull();
    expect(c.peopleError()).toBe('شرکتی برای ساخت کار در دسترس نیست');
  });

  it('candidate load failure still offers me', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [ChatTaskFormComponent],
      providers: [
        { provide: ChatTasksService, useValue: { create } },
        { provide: ActiveCompanyService, useValue: { availableCompanies: [{ id: 1, name: 'الف' }], activeCompanyId: 1 } },
        { provide: WorkflowApiService, useValue: { getSubstituteCandidates: vi.fn(() => throwError(() => ({ status: 0 }))) } },
        { provide: ToastService, useValue: { success, error: vi.fn() } },
      ],
    });
    TestBed.overrideComponent(ChatTaskFormComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(ChatTaskFormComponent);
    fixture.componentRef.setInput('message', { id: '50', text: 'x', created_at: '' } as any);
    fixture.componentRef.setInput('me', { id: 1, name: 'خودم' });
    fixture.detectChanges();
    await new Promise(r => setTimeout(r, 0));
    const c = fixture.componentInstance;
    expect(c.people().map(p => p.id)).toEqual([1]);
    expect(c.peopleError()).toBe('کار نیاز به اتصال به اینترنت دارد');
  });
});
