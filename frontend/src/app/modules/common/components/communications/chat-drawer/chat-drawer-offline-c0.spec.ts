// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { signal } from '@angular/core';

import { ChatDrawerComponent } from './chat-drawer.component';
import {
  CommunicationService,
  Conversation,
  ChatMessage
} from '../../../../../core/services/communication.service';
import { StateService } from '../../../../../core/services/state.service';
import { AuthService } from '../../../../../core/auth/auth.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { ApiService } from '../../../../../core/api/api.service';
import { ConfigApiService } from '../../../../../core/api/config-api.service';
import { FileOutputService } from '../../../../../core/platform/file-output';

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

describe('ChatDrawerComponent (offline C0)', () => {
  let fixture: ComponentFixture<ChatDrawerComponent>;
  let comp: ChatDrawerComponent;
  let comm: any;
  let mockToast: any;
  let mockRouter: any;

  const sampleConv: Conversation = {
    id: 'c101',
    conv_type: 'direct',
    title: 'تست فاز ۳',
    participants: [1, 2],
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  const myMsg: ChatMessage = {
    id: '301',
    conversation: 'c101',
    sender: 1,
    text: 'پیام من',
    created_at: new Date().toISOString(),
    is_me: true
  };

  beforeEach(async () => {
    mockToast = {
      show: vi.fn(),
      success: vi.fn(),
      error: vi.fn(),
      warning: vi.fn()
    };

    mockRouter = {
      navigate: vi.fn(),
      navigateByUrl: vi.fn(),
      url: '/app/launcher',
      events: of()
    };

    comm = {
      isChatDrawerOpen: signal(true),
      chatReturnUrl: signal<string | null>(null),
      hasActiveConversation: signal(true),
      isMuted: signal(false),
      conversations$: new BehaviorSubject<Conversation[]>([sampleConv]),
      activeConversation$: new BehaviorSubject<Conversation | null>(sampleConv),
      activeMessages$: new BehaviorSubject<ChatMessage[]>([myMsg]),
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
      editMessage: vi.fn().mockResolvedValue(undefined),
      deleteMessage: vi.fn().mockResolvedValue(undefined),
      reactToMessage: vi.fn().mockReturnValue(of({ message_id: 301, conversation_id: 'c101', reactions: [] })),
      getMessageReactions: vi.fn().mockReturnValue(of([])),
      forwardMessages: vi.fn().mockReturnValue(of({ status: 'forwarded', count: 1, conversation_ids: ['c101'] })),
      togglePinConversation: vi.fn().mockReturnValue(of({ is_pinned: true })),
      togglePinMessage: vi.fn().mockReturnValue(of({ is_pinned: true })),
      bulkDeleteMessages: vi.fn().mockResolvedValue({ status: 'deleted', count: 1 }),
      sendDeliveryAck: vi.fn()
    };

    await TestBed.configureTestingModule({
      imports: [ChatDrawerComponent],
      providers: [
        { provide: CommunicationService, useValue: comm },
        { provide: StateService, useValue: { appState: { activeWarehouseId: 'ALL' } } },
        { provide: AuthService, useValue: { user: () => ({ id: 1, username: 'me', first_name: 'من', last_name: '' }) } },
        { provide: ToastService, useValue: mockToast },
        { provide: ApiService, useValue: { download: vi.fn() } },
        { provide: ConfigApiService, useValue: { getPublicConfig: () => new Subject<any>() } },
        { provide: FileOutputService, useValue: { canShareFiles: () => false, canShareText: () => false, shareBlob: vi.fn() } },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: { paramMap: new BehaviorSubject(convertToParamMap({})) } },
        { provide: HttpClient, useValue: { get: vi.fn(), post: vi.fn() } }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(ChatDrawerComponent);
    comp = fixture.componentInstance;
    comp.activeConv.set(sampleConv);
    comp.activeTab.set('chat');
    comp.messages.set([myMsg]);
    fixture.detectChanges();
    await flush(fixture);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('1. isOnline false: openBulkDeleteModal calls toast.show warning and isBulkDeleteOpen stays false', () => {
    vi.spyOn(comp, 'canDeleteSelectedMessages').mockReturnValue(true);
    vi.spyOn(comp, 'isOnline').mockReturnValue(false);

    comp.openBulkDeleteModal();

    expect(mockToast.show).toHaveBeenCalledWith('warning', 'حذف پیام نیاز به اتصال به اینترنت دارد');
    expect(comp.isBulkDeleteOpen()).toBe(false);
  });

  it('2. deleteTarget set and commService.deleteMessage rejecting with 530 calls toast.error online-only; rejecting with 500 calls fallback', async () => {
    comp.deleteTarget.set(myMsg);
    comm.deleteMessage.mockRejectedValueOnce({ status: 530 });

    await comp.runRemoveMsg();

    expect(mockToast.error).toHaveBeenCalledWith('حذف پیام نیاز به اتصال به اینترنت دارد');

    comp.deleteTarget.set(myMsg);
    comm.deleteMessage.mockRejectedValueOnce({ status: 500 });

    await comp.runRemoveMsg();

    expect(mockToast.error).toHaveBeenCalledWith('حذف پیام انجام نشد');
  });

  it('3. isOnline false: togglePinMessage calls toast.show warning and commService.togglePinMessage is not called', () => {
    vi.spyOn(comp, 'isOnline').mockReturnValue(false);

    comp.togglePinMessage(myMsg);

    expect(mockToast.show).toHaveBeenCalledWith('warning', 'سنجاق کردن نیاز به اتصال به اینترنت دارد');
    expect(comm.togglePinMessage).not.toHaveBeenCalled();
  });

  it('4. isOnline false: onReaction calls toast.show warning and reactToMessage is not called', () => {
    vi.spyOn(comp, 'isOnline').mockReturnValue(false);

    comp.onReaction('👍', myMsg);

    expect(mockToast.show).toHaveBeenCalledWith('warning', 'ثبت واکنش نیاز به اتصال به اینترنت دارد');
    expect(comm.reactToMessage).not.toHaveBeenCalled();
  });

  it('5. isOnline false: startEdit calls toast.show warning and editing stays null', () => {
    vi.spyOn(comp, 'isOnline').mockReturnValue(false);

    comp.startEdit(myMsg);

    expect(mockToast.show).toHaveBeenCalledWith('warning', 'ویرایش پیام نیاز به اتصال به اینترنت دارد');
    expect(comp.editing()).toBeNull();
  });
});
