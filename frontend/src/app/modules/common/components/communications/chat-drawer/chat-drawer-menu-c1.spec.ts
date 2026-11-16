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

describe('ChatDrawerComponent (message menu C1)', () => {
  let fixture: ComponentFixture<ChatDrawerComponent>;
  let comp: ChatDrawerComponent;
  let comm: any;
  let mockToast: any;
  let fileOutput: any;
  let api: any;
  let clipboard: { writeText: ReturnType<typeof vi.fn> };

  const sampleConv: Conversation = {
    id: 'c101',
    conv_type: 'direct',
    title: 'گفتگو',
    participants: [1, 2],
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  const myMsg: ChatMessage = {
    id: '301',
    conversation: 'c101',
    sender: 1,
    text: 'سلام دنیا خوب',
    created_at: new Date().toISOString(),
    is_me: true
  };

  const attMsg: ChatMessage = {
    id: '302',
    conversation: 'c101',
    sender: 1,
    text: 'با فایل',
    created_at: new Date().toISOString(),
    is_me: true,
    attachments: [{ id: 9, file_name: 'a.pdf', download_url: '/api/communications/attachments/9/download/' } as any]
  };

  beforeEach(async () => {
    mockToast = { show: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() };
    fileOutput = {
      canShareFiles: () => true,
      canShareText: () => true,
      shareBlob: vi.fn().mockResolvedValue('shared'),
      shareFiles: vi.fn().mockResolvedValue('shared'),
      shareText: vi.fn().mockResolvedValue('shared')
    };
    api = { download: vi.fn().mockReturnValue(of(new Blob(['x']))) };
    clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });

    comm = {
      isChatDrawerOpen: signal(true),
      chatReturnUrl: signal<string | null>(null),
      hasActiveConversation: signal(true),
      isMuted: signal(false),
      conversations$: new BehaviorSubject<Conversation[]>([sampleConv]),
      activeConversation$: new BehaviorSubject<Conversation | null>(sampleConv),
      activeMessages$: new BehaviorSubject<ChatMessage[]>([myMsg, attMsg]),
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
      sendDeliveryAck: vi.fn()
    };

    await TestBed.configureTestingModule({
      imports: [ChatDrawerComponent],
      providers: [
        { provide: CommunicationService, useValue: comm },
        { provide: StateService, useValue: { appState: { activeWarehouseId: 'ALL' } } },
        { provide: AuthService, useValue: { user: () => ({ id: 1, username: 'me', first_name: 'من', last_name: '' }) } },
        { provide: ToastService, useValue: mockToast },
        { provide: ApiService, useValue: api },
        { provide: ConfigApiService, useValue: { getPublicConfig: () => new Subject<any>() } },
        { provide: FileOutputService, useValue: fileOutput },
        { provide: Router, useValue: { navigate: vi.fn(), navigateByUrl: vi.fn(), url: '/app/launcher', events: of() } },
        { provide: ActivatedRoute, useValue: { paramMap: new BehaviorSubject(convertToParamMap({})) } },
        { provide: HttpClient, useValue: { get: vi.fn(), post: vi.fn() } }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(ChatDrawerComponent);
    comp = fixture.componentInstance;
    comp.activeConv.set(sampleConv);
    comp.activeTab.set('chat');
    comp.messages.set([myMsg, attMsg]);
    fixture.detectChanges();
    await flush(fixture);
  });

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  const bubble = (id: string): HTMLElement =>
    fixture.nativeElement.querySelector(`[data-msg-menu-root="${id}"] [data-testid="msg-bubble"]`) as HTMLElement;

  /** بخشی از متن درون حباب را انتخاب می‌کند */
  const selectInside = (el: HTMLElement, word: string): void => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const idx = (node.textContent || '').indexOf(word);
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + word.length);
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
    }
    throw new Error('word not found in bubble');
  };

  const rightClick = (el: HTMLElement): MouseEvent => {
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    fixture.detectChanges();
    return ev;
  };

  it('1. right-click without a selection opens the app menu and prevents the native menu', () => {
    const ev = rightClick(bubble('301'));
    expect(ev.defaultPrevented).toBe(true);
    expect(comp.menuFor()).toBe('301');
    expect(fixture.nativeElement.querySelector('[data-testid="msg-menu"]')).toBeTruthy();
  });

  it('2. right-click with a selection inside the bubble lets the native menu open', () => {
    selectInside(bubble('301'), 'دنیا');
    const ev = rightClick(bubble('301'));
    expect(ev.defaultPrevented).toBe(false);
    expect(comp.menuFor()).toBeNull();
  });

  it('3. a selection in another bubble does not count: right-click opens the app menu', () => {
    selectInside(bubble('302'), 'فایل');
    const ev = rightClick(bubble('301'));
    expect(ev.defaultPrevented).toBe(true);
    expect(comp.menuFor()).toBe('301');
  });

  it('4. menu opened with a selection shows «کپی انتخاب» and copies only the selection', async () => {
    selectInside(bubble('301'), 'دنیا');
    comp.toggleMenu(myMsg);
    fixture.detectChanges();
    const copyBtn = fixture.nativeElement.querySelector('[data-testid="menu-copy"]') as HTMLButtonElement;
    expect(copyBtn.textContent).toContain('کپی انتخاب');
    copyBtn.click();
    await flush(fixture);
    expect(clipboard.writeText).toHaveBeenCalledWith('دنیا');
  });

  it('5. menu opened without a selection shows «کپی متن» and copies the whole text', async () => {
    comp.toggleMenu(myMsg);
    fixture.detectChanges();
    const copyBtn = fixture.nativeElement.querySelector('[data-testid="menu-copy"]') as HTMLButtonElement;
    expect(copyBtn.textContent).toContain('کپی متن');
    copyBtn.click();
    await flush(fixture);
    expect(clipboard.writeText).toHaveBeenCalledWith('سلام دنیا خوب');
  });

  it('6. «اشتراک» shares the text with shareText, offline too', async () => {
    vi.spyOn(comp, 'isOnline').mockReturnValue(false);
    comp.toggleMenu(myMsg);
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('[data-testid="menu-share"]') as HTMLButtonElement).click();
    await flush(fixture);
    expect(fileOutput.shareText).toHaveBeenCalledWith('سلام دنیا خوب');
    expect(api.download).not.toHaveBeenCalled();
  });

  it('7. sharing a message with a file online downloads it and shares file plus text', async () => {
    await comp.shareMessage(attMsg);
    expect(api.download).toHaveBeenCalledTimes(1);
    expect(fileOutput.shareBlob).toHaveBeenCalledWith(expect.any(Blob), 'a.pdf', 'با فایل');
  });

  it('8. offline with a file: warns that file sharing needs a connection and shares only the text', async () => {
    vi.spyOn(comp, 'isOnline').mockReturnValue(false);
    await comp.shareMessage(attMsg);
    expect(mockToast.show).toHaveBeenCalledWith('warning', 'اشتراک فایل نیاز به اتصال به اینترنت دارد');
    expect(api.download).not.toHaveBeenCalled();
    expect(fileOutput.shareText).toHaveBeenCalledWith('با فایل');
  });

  it('9. offline with only a file: warns and shares nothing', async () => {
    vi.spyOn(comp, 'isOnline').mockReturnValue(false);
    await comp.shareMessage({ ...attMsg, text: '' });
    expect(mockToast.show).toHaveBeenCalledWith('warning', 'اشتراک فایل نیاز به اتصال به اینترنت دارد');
    expect(fileOutput.shareText).not.toHaveBeenCalled();
    expect(fileOutput.shareBlob).not.toHaveBeenCalled();
  });

  it('10. «انتخاب متن» opens the bottom sheet with selectable text; Escape closes it', () => {
    comp.openSelectText(myMsg);
    fixture.detectChanges();
    const sheet = fixture.nativeElement.querySelector('[data-testid="select-text-sheet"]') as HTMLElement;
    expect(sheet).toBeTruthy();
    const body = sheet.querySelector('[data-testid="select-text-body"]') as HTMLElement;
    expect(body.textContent).toContain('سلام دنیا خوب');
    expect(body.classList.contains('select-text')).toBe(true);
    expect(comp.menuFor()).toBeNull();
    comp.onEscapeKey();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="select-text-sheet"]')).toBeNull();
  });

  it('11. forward entries use the message-forward icon', () => {
    comp.toggleMenu(myMsg);
    fixture.detectChanges();
    const icon = fixture.nativeElement.querySelector('[data-testid="menu-forward"] svg') as SVGElement;
    expect(icon.getAttribute('appIcon') ?? icon.getAttribute('appicon')).toBe('message-forward');
  });
});
