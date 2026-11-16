// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { throwError, of } from 'rxjs';
import { ChatForwardModalComponent } from './chat-forward-modal.component';
import { CommunicationService, ChatMessage, Conversation } from '../../../../../core/services/communication.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('ChatForwardModalComponent (offline C0)', () => {
  let fixture: ComponentFixture<ChatForwardModalComponent>;
  let comp: ChatForwardModalComponent;
  let mockComm: any;
  let mockToast: any;

  const sampleMsg: ChatMessage = {
    id: '101',
    conversation: 'c1',
    sender: 1,
    text: 'پیام برای بازارسال',
    created_at: new Date().toISOString(),
    is_me: true
  };

  const sampleConv: Conversation = {
    id: 'c2',
    conv_type: 'direct',
    title: 'مقصد ۱',
    participants: [1, 2],
    is_active: true,
    created_at: '',
    updated_at: ''
  };

  beforeEach(async () => {
    mockComm = {
      forwardMessages: vi.fn().mockReturnValue(of({ status: 'ok', count: 1, conversation_ids: ['c2'] }))
    };
    mockToast = {
      show: vi.fn()
    };

    await TestBed.configureTestingModule({
      imports: [ChatForwardModalComponent],
      providers: [
        { provide: CommunicationService, useValue: mockComm },
        { provide: ToastService, useValue: mockToast }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(ChatForwardModalComponent);
    fixture.componentRef.setInput('isOpen', true);
    fixture.componentRef.setInput('messages', [sampleMsg]);
    fixture.componentRef.setInput('conversations', [sampleConv]);
    comp = fixture.componentInstance;
    comp.selectedDestIds.set(new Set(['c2']));
    fixture.detectChanges();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('calls toast warning and does not forward when offline', () => {
    vi.spyOn(NetworkStatusService.getInstance(), 'isOnline', 'get').mockReturnValue(false);

    comp.onConfirmForward();

    expect(mockToast.show).toHaveBeenCalledWith('warning', 'بازارسال پیام نیاز به اتصال به اینترنت دارد');
    expect(mockComm.forwardMessages).not.toHaveBeenCalled();
  });

  it('calls toast error and resets isSubmitting when server is unreachable (status 0)', () => {
    vi.spyOn(NetworkStatusService.getInstance(), 'isOnline', 'get').mockReturnValue(true);
    mockComm.forwardMessages.mockReturnValue(throwError(() => ({ status: 0 })));

    comp.onConfirmForward();

    expect(mockComm.forwardMessages).toHaveBeenCalledWith(['101'], ['c2']);
    expect(mockToast.show).toHaveBeenCalledWith('error', 'بازارسال پیام نیاز به اتصال به اینترنت دارد');
    expect(comp.isSubmitting()).toBe(false);
  });
});
