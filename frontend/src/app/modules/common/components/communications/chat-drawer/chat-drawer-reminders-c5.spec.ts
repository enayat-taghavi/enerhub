// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { computed, signal } from '@angular/core';

import { ChatDrawerComponent } from './chat-drawer.component';
import { ChatReminder, CommunicationService, Conversation, ChatMessage } from '../../../../../core/services/communication.service';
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

const rem = (id: number, over: Partial<ChatReminder> = {}): ChatReminder => ({
  id, message_id: 301, conversation_id: 101, message_text: 'سلام دنیا خوب', sender_name: 'علی',
  remind_at: '2026-11-08T08:00:00+03:30', note: '', sent_at: null, cancelled_at: null,
  created_at: '2026-11-07T10:00:00+03:30', ...over
});

describe('ChatDrawerComponent (message reminders C5)', () => {
  let fixture: ComponentFixture<ChatDrawerComponent>;
  let comp: ChatDrawerComponent;
  let comm: any;
  let mockToast: any;
  let mockConfirm: { open: ReturnType<typeof vi.fn> };
  let http: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };

  const sampleConv: Conversation = {
    id: '101', conv_type: 'direct', title: 'گفتگو', participants: [1, 2], is_active: true,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  };
  const msg1: ChatMessage = {
    id: '301', conversation: '101', sender: 1, text: 'سلام دنیا خوب',
    created_at: new Date().toISOString(), is_me: true
  };
  const msg2: ChatMessage = {
    id: '302', conversation: '101', sender: 2, text: 'پیام دوم',
    created_at: new Date().toISOString(), is_me: false
  };
  const localMsg: ChatMessage = {
    id: 'tmp-1', client_temp_id: 'tmp-1', conversation: '101', sender: 1, text: 'در انتظار',
    created_at: new Date().toISOString(), is_me: true, is_pending: true, delivery_status: 'pending'
  } as any;

  const q = (id: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${id}"]`);
  const qa = (id: string): HTMLElement[] => Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${id}"]`));

  beforeEach(async () => {
    mockToast = { show: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() };
    http = { get: vi.fn(), post: vi.fn() };
    mockConfirm = { open: vi.fn().mockResolvedValue(true) };
    const openReminders = signal<ChatReminder[]>([]);
    comm = {
      isChatDrawerOpen: signal(true),
      chatReturnUrl: signal<string | null>(null),
      hasActiveConversation: signal(true),
      isMuted: signal(false),
      openReminders,
      remindedMessageIds: computed(() => new Set(openReminders().map(r => String(r.message_id)))),
      pendingJumpMessageId: signal<string | null>(null),
      conversations$: new BehaviorSubject<Conversation[]>([sampleConv]),
      activeConversation$: new BehaviorSubject<Conversation | null>(sampleConv),
      activeMessages$: new BehaviorSubject<ChatMessage[]>([msg1, msg2, localMsg]),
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
      listReminders: vi.fn().mockImplementation(async () => openReminders()),
      createReminder: vi.fn().mockImplementation(async (messageId: any, at: Date, note?: string) => {
        const r = rem(50, { message_id: Number(messageId), note: note || '' });
        openReminders.update(l => [...l, r]);
        return r;
      }),
      snoozeReminder: vi.fn().mockResolvedValue(undefined),
      cancelReminder: vi.fn().mockImplementation(async (id: number) => {
        openReminders.update(l => l.filter(r => r.id !== id));
      }),
      openConversationFromNotification: vi.fn().mockResolvedValue(undefined)
    };

    await TestBed.configureTestingModule({
      imports: [ChatDrawerComponent],
      providers: [
        { provide: CommunicationService, useValue: comm },
        { provide: StateService, useValue: { appState: { activeWarehouseId: 'ALL' } } },
        { provide: AuthService, useValue: { user: () => ({ id: 1, username: 'me', first_name: 'من', last_name: '' }) } },
        { provide: ToastService, useValue: mockToast },
        { provide: ConfirmDialogService, useValue: mockConfirm },
        { provide: ApiService, useValue: { download: vi.fn().mockReturnValue(of(new Blob(['x']))) } },
        { provide: ConfigApiService, useValue: { getPublicConfig: () => new Subject<any>() } },
        { provide: FileOutputService, useValue: { canShareFiles: () => false, canShareText: () => false } },
        { provide: Router, useValue: { navigate: vi.fn(), navigateByUrl: vi.fn(), url: '/app/launcher', events: of() } },
        { provide: ActivatedRoute, useValue: { paramMap: new BehaviorSubject(convertToParamMap({})) } },
        { provide: HttpClient, useValue: http }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(ChatDrawerComponent);
    comp = fixture.componentInstance;
    comp.activeConv.set(sampleConv);
    comp.activeTab.set('chat');
    comp.messages.set([msg1, msg2, localMsg]);
    fixture.detectChanges();
    await flush(fixture);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('1. the message menu shows «یادآوری» for a server message', () => {
    comp.menuFor.set('301');
    fixture.detectChanges();
    const item = q('menu-remind') as HTMLButtonElement;
    expect(item).toBeTruthy();
    expect(item.textContent).toContain('یادآوری');
    expect(item.disabled).toBe(false);
    expect(item.querySelector('svg')!.getAttribute('appIcon') ?? item.querySelector('svg')!.getAttribute('appicon')).toBe('bell');
  });

  it('2. a local pending or failed message cannot get a reminder (no server id)', () => {
    expect(comp.canRemindMessage(msg1)).toBe(true);
    expect(comp.canRemindMessage(localMsg)).toBe(false);
    expect(comp.canRemindMessage({ ...msg1, id: '301', delivery_status: 'failed' } as any)).toBe(false);
    comp.menuFor.set('tmp-1');
    fixture.detectChanges();
    expect(q('menu-remind')).toBeNull();
  });

  it('3. offline: the item is disabled, opening the picker shows the online-only toast and makes no call', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    comp.menuFor.set('301');
    fixture.detectChanges();
    const item = q('menu-remind') as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    expect(item.title).toBe('یادآوری نیاز به اتصال به اینترنت دارد');
    comp.openReminderPicker(msg1);
    fixture.detectChanges();
    expect(mockToast.show).toHaveBeenCalledWith('warning', 'یادآوری نیاز به اتصال به اینترنت دارد');
    expect(q('reminder-dialog')).toBeNull();
    expect(comm.createReminder).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
  });

  it('4. choosing a preset calls createReminder with the message id and the preset time', async () => {
    comp.openReminderPicker(msg1);
    fixture.detectChanges();
    expect(q('reminder-dialog')).toBeTruthy();
    const before = Date.now();
    (q('reminder-preset-plus1h') as HTMLButtonElement).click();
    await flush(fixture);
    expect(comm.createReminder).toHaveBeenCalledTimes(1);
    const [id, at, note] = comm.createReminder.mock.calls[0];
    expect(id).toBe('301');
    expect(Math.abs((at as Date).getTime() - (before + 3_600_000))).toBeLessThan(5000);
    expect(note).toBe('');
    expect(mockToast.success).toHaveBeenCalledWith('یادآوری ثبت شد');
    expect(q('reminder-dialog')).toBeNull();
  });

  it('5. a server error shows the server text and keeps the dialog open', async () => {
    comm.createReminder.mockRejectedValueOnce({ status: 400, error: { error: 'زمان یادآوری باید در آینده باشد' } });
    comp.openReminderPicker(msg1);
    fixture.detectChanges();
    (q('reminder-preset-plus20m') as HTMLButtonElement).click();
    await flush(fixture);
    expect(mockToast.error).toHaveBeenCalledWith('زمان یادآوری باید در آینده باشد');
    expect(q('reminder-dialog')).toBeTruthy();
  });

  it('6. the clock badge shows only on messages with an open reminder', async () => {
    expect(qa('msg-reminder-badge').length).toBe(0);
    comm.openReminders.set([rem(1, { message_id: 302 })]);
    fixture.detectChanges();
    await flush(fixture);
    const badges = qa('msg-reminder-badge');
    expect(badges.length).toBe(1);
    expect(badges[0].getAttribute('aria-label')).toBe('یادآوری دارد');
    expect(badges[0].closest('[data-msg-id]')!.getAttribute('data-msg-id')).toBe('302');
  });

  it('7. the reminders list renders rows; cancel removes the row; empty state shows', async () => {
    comm.openReminders.set([rem(1), rem(2, { message_id: 302, sender_name: 'رضا' })]);
    await comp.openRemindersList();
    fixture.detectChanges();
    expect(comm.listReminders).toHaveBeenCalled();
    expect(qa('reminder-row').length).toBe(2);
    expect(q('reminders-panel')!.textContent).toContain('رضا');
    (qa('reminder-cancel-row')[0] as HTMLButtonElement).click();
    await flush(fixture);
    expect(mockConfirm.open).toHaveBeenCalled();
    expect(comm.cancelReminder).toHaveBeenCalledWith(1);
    expect(qa('reminder-row').length).toBe(1);
    (qa('reminder-cancel-row')[0] as HTMLButtonElement).click();
    await flush(fixture);
    expect(qa('reminder-row').length).toBe(0);
    expect(q('reminders-empty')!.textContent).toContain('یادآوری فعالی ندارید');
  });

  it('8. clicking a row opens its conversation at the message', async () => {
    comm.openReminders.set([rem(1)]);
    await comp.openRemindersList();
    fixture.detectChanges();
    (q('reminder-row')!.querySelector('button') as HTMLButtonElement).click();
    expect(comm.openConversationFromNotification).toHaveBeenCalledWith(101, 301);
    fixture.detectChanges();
    expect(q('reminders-panel')).toBeNull();
  });

  it('9. snooze from the list calls snoozeReminder with the chosen preset', async () => {
    comm.openReminders.set([rem(1)]);
    await comp.openRemindersList();
    fixture.detectChanges();
    (q('reminder-snooze') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(q('reminder-note')).toBeNull();
    (q('reminder-preset-tomorrow8') as HTMLButtonElement).click();
    await flush(fixture);
    expect(comm.snoozeReminder).toHaveBeenCalledTimes(1);
    expect(comm.snoozeReminder.mock.calls[0][0]).toBe(1);
    expect(mockToast.success).toHaveBeenCalledWith('یادآوری به تعویق افتاد');
  });

  it('10. offline: the reminders list does not open and shows the online-only toast', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await comp.openRemindersList();
    fixture.detectChanges();
    expect(q('reminders-panel')).toBeNull();
    expect(mockToast.show).toHaveBeenCalledWith('warning', 'یادآوری نیاز به اتصال به اینترنت دارد');
  });

  it('11. a pending jump scrolls once to the loaded message and is cleared', async () => {
    const spy = vi.spyOn(comp, 'scrollToMessage');
    comm.pendingJumpMessageId.set('302');
    fixture.detectChanges();
    await flush(fixture);
    expect(spy).toHaveBeenCalledWith('302');
    expect(comm.pendingJumpMessageId()).toBeNull();
  });
  it('12. discarding an unsent message asks through the shared confirm dialog, never the browser dialog', async () => {
    comm.discardOutgoing = vi.fn();
    const browserConfirm = vi.spyOn(window, 'confirm');
    mockConfirm.open.mockResolvedValueOnce(false);
    await comp.discardMessage(localMsg);
    expect(mockConfirm.open).toHaveBeenCalledWith(expect.objectContaining({ type: 'danger' }));
    expect(comm.discardOutgoing).not.toHaveBeenCalled();
    mockConfirm.open.mockResolvedValueOnce(true);
    await comp.discardMessage(localMsg);
    expect(comm.discardOutgoing).toHaveBeenCalledWith('tmp-1');
    expect(browserConfirm).not.toHaveBeenCalled();
  });
});
