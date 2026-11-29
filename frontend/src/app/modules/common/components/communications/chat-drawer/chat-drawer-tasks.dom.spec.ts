// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { signal } from '@angular/core';

import { ChatDrawerComponent } from './chat-drawer.component';
import { CommunicationService, Conversation, ChatMessage } from '../../../../../core/services/communication.service';
import { TasksService } from '../../../../../core/services/tasks.service';
import { TaskRemindersService } from '../../../../../core/services/task-reminders.service';
import { TaskListItem } from '../../../../../core/models/tasks.model';
import { StateService } from '../../../../../core/services/state.service';
import { AuthService } from '../../../../../core/auth/auth.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { ApiService } from '../../../../../core/api/api.service';
import { ConfigApiService } from '../../../../../core/api/config-api.service';
import { FileOutputService } from '../../../../../core/platform/file-output';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const flush = async (fixture: ComponentFixture<any>) => {
  for (let i = 0; i < 4; i++) {
    await fixture.whenStable();
    await new Promise(r => setTimeout(r, 0));
    fixture.detectChanges();
  }
};

function makeTaskItem(over: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id: 77,
    title: 'بررسی فاکتور',
    priority: 'normal',
    source: 'chat',
    company: { id: 1, name: 'شرکت' },
    section: null,
    created_by: { id: 1, name: 'من' },
    is_creator: true,
    is_closed: false,
    due_at: null,
    due_at_shamsi: '۱۴۰۵/۰۸/۲۰',
    created_at: '2026-11-07T10:00:00Z',
    created_at_shamsi: '۱۴۰۵/۰۸/۱۶ ۱۰:۰۰',
    closed_at: null,
    waiting_me: false,
    my_assignment: {
      id: 501,
      assignee: { id: 2, name: 'علی' },
      state: 'in_progress',
      state_fa: 'در حال انجام',
      holder: 'assignee',
      round: 1,
      revision: 1,
      is_open: true,
      waiting_me: false,
      due_at: null,
      due_at_shamsi: '۱۴۰۵/۰۸/۲۰',
      started_at: '2026-11-07T10:05:00Z',
      submitted_at: null,
      closed_at: null,
      actions: ['submit'],
    },
    assignments_summary: { total: 1, open: 1, waiting_me: 0 },
    conversation_id: 101,
    message_id: 301,
    ...over,
  };
}

describe('ChatDrawerComponent (tasks integration F4)', () => {
  let fixture: ComponentFixture<ChatDrawerComponent>;
  let comp: ChatDrawerComponent;
  let comm: any;
  let tasksService: { listForConversation: ReturnType<typeof vi.fn> };
  let router: { navigate: ReturnType<typeof vi.fn>; navigateByUrl: ReturnType<typeof vi.fn>; url: string; events: any };
  let isSuperuser: boolean;

  const sampleConv: Conversation = {
    id: '101', conv_type: 'direct', title: 'گفتگو', participants: [1, 2], is_active: true,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  };
  const msg1: ChatMessage = {
    id: '301', conversation: '101', sender: 1, text: 'این کار را انجام بده',
    created_at: new Date().toISOString(), is_me: true
  };
  const msg2: ChatMessage = {
    id: '302', conversation: '101', sender: 2, text: 'پیام دوم',
    created_at: new Date().toISOString(), is_me: false
  };

  const q = (id: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${id}"]`);
  const qa = (id: string): HTMLElement[] => Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${id}"]`));

  async function setup(tasksForConv: TaskListItem[] = [], superuser = false): Promise<void> {
    isSuperuser = superuser;
    router = { navigate: vi.fn(), navigateByUrl: vi.fn(), url: '/app/launcher', events: of() };
    tasksService = {
      listForConversation: vi.fn().mockResolvedValue(tasksForConv),
    };
    comm = {
      isChatDrawerOpen: signal(true),
      chatReturnUrl: signal<string | null>(null),
      hasActiveConversation: signal(true),
      isMuted: signal(false),
      pendingJumpMessageId: signal<string | null>(null),
      conversations$: new BehaviorSubject<Conversation[]>([sampleConv]),
      activeConversation$: new BehaviorSubject<Conversation | null>(sampleConv),
      activeMessages$: new BehaviorSubject<ChatMessage[]>([msg1, msg2]),
      typingUser$: new Subject<any>(),
      membershipEvents$: new Subject<any>(),
      ensureConnected: vi.fn(),
      refreshPresence: vi.fn(),
      loadConversations: vi.fn().mockResolvedValue(undefined),
      getContacts: vi.fn().mockResolvedValue([]),
      getCapabilities: vi.fn().mockResolvedValue({ can_create_group: true }),
      getMembers: vi.fn().mockResolvedValue([]),
      openConversation: vi.fn(),
      leaveConversation: vi.fn(),
      closeDrawer: vi.fn(),
      stashComposerDraft: vi.fn(),
      saveComposerFiles: vi.fn().mockResolvedValue(undefined),
      loadComposerFiles: vi.fn().mockResolvedValue([]),
      takeComposerDraft: vi.fn().mockReturnValue(null),
      getCurrentUserId: vi.fn().mockReturnValue(1),
      isUserOnline: vi.fn().mockReturnValue(true),
      getLastSeen: vi.fn().mockReturnValue(null),
      setLastSeen: vi.fn(),
      toggleMute: vi.fn(),
      sendMessage: vi.fn().mockResolvedValue(undefined),
      getMessageReactions: vi.fn().mockReturnValue(of([])),
      sendDeliveryAck: vi.fn(),
    };

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [ChatDrawerComponent],
      providers: [
        { provide: CommunicationService, useValue: comm },
        { provide: TasksService, useValue: tasksService },
        { provide: TaskRemindersService, useValue: { list: vi.fn().mockResolvedValue([]), create: vi.fn() } },
        { provide: StateService, useValue: { appState: { activeWarehouseId: 'ALL' } } },
        { provide: AuthService, useValue: { user: () => ({ id: 1, username: 'me', first_name: 'من', last_name: '', is_superuser: isSuperuser }) } },
        { provide: ToastService, useValue: { show: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { open: vi.fn().mockResolvedValue(true) } },
        { provide: ApiService, useValue: { download: vi.fn().mockReturnValue(of(new Blob(['x']))) } },
        { provide: ConfigApiService, useValue: { getPublicConfig: () => new Subject<any>() } },
        { provide: FileOutputService, useValue: { canShareFiles: () => false, canShareText: () => false } },
        { provide: Router, useValue: router },
        { provide: ActivatedRoute, useValue: { paramMap: new BehaviorSubject(convertToParamMap({})) } },
        { provide: HttpClient, useValue: { get: vi.fn(), post: vi.fn() } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ChatDrawerComponent);
    comp = fixture.componentInstance;
    comp.activeConv.set(sampleConv);
    comp.activeTab.set('chat');
    comp.messages.set([msg1, msg2]);
    fixture.detectChanges();
    await flush(fixture);
  }

  beforeEach(() => TestBed.resetTestingModule());

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('1. «ساخت کار» in message menu navigates to /app/tasks/new with fromMessage and closes the drawer', async () => {
    await setup();
    comp.menuFor.set('301');
    fixture.detectChanges();
    const btn = q('menu-task') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    btn.click();
    fixture.detectChanges();
    expect(comm.isChatDrawerOpen()).toBe(false);
    expect(router.navigate).toHaveBeenCalledWith(['/app/tasks/new'], {
      queryParams: { fromMessage: '301' },
    });
  });

  it('2. loads message task labels via listForConversation and shows them under the matching message', async () => {
    const item = makeTaskItem({ id: 77, message_id: 301, priority: 'urgent' });
    await setup([item]);
    expect(tasksService.listForConversation).toHaveBeenCalledWith('101');
    const labels = qa('msg-task-label');
    expect(labels.length).toBe(1);
    expect(labels[0].textContent).toContain('بررسی فاکتور');
    expect(labels[0].textContent).toContain('در حال انجام');
    expect(labels[0].closest('[data-msg-id]')!.getAttribute('data-msg-id')).toBe('301');
  });

  it('3. clicking a message task label closes the drawer and opens /app/tasks/<id>', async () => {
    const item = makeTaskItem({ id: 88, message_id: 302 });
    await setup([item]);
    const label = q('msg-task-label') as HTMLButtonElement;
    expect(label).toBeTruthy();
    label.click();
    expect(comm.isChatDrawerOpen()).toBe(false);
    expect(router.navigate).toHaveBeenCalledWith(['/app/tasks', 88]);
  });

  it('4. no old inline chat task form element is rendered in the DOM', async () => {
    await setup();
    comp.menuFor.set('301');
    fixture.detectChanges();
    (q('menu-task') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector(['app', 'chat', 'task', 'form'].join('-'))).toBeNull();
  });

  it('5. superuser does not see «ساخت کار» in the message menu and does not call listForConversation', async () => {
    await setup([], true);
    expect(tasksService.listForConversation).not.toHaveBeenCalled();
    comp.menuFor.set('301');
    fixture.detectChanges();
    expect(q('menu-task')).toBeNull();
  });
});
