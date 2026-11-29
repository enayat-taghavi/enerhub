// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { CommunicationService, openChatFromNotification } from './communication.service';
import { ImageCompressorService } from './image-compressor.service';
import { ConfigApiService } from '../api/config-api.service';

if (!(globalThis as any).indexedDB) {
  (globalThis as any).indexedDB = {} as any;
}

const { MockDexie } = vi.hoisted(() => {
  class BaseMockDexie {
    version() { return { stores: () => ({ upgrade: () => ({}) }) }; }
    table() { return { get: async () => undefined, put: async () => '', update: async () => 0, delete: async () => undefined,
      where: () => ({ equals: () => ({ toArray: async () => [], count: async () => 0, delete: async () => 0 }) }) }; }
  }
  return { MockDexie: BaseMockDexie };
});

vi.mock('dexie', () => ({ Dexie: MockDexie, default: MockDexie }));

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('CommunicationService notification jump (C5)', () => {
  let service: CommunicationService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        CommunicationService,
        ImageCompressorService,
        { provide: ConfigApiService, useValue: { getPublicConfig: () => of({ system_version: '1', chat_enabled: true }) } },
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });
    service = TestBed.inject(CommunicationService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.match('/api/communications/capabilities/').forEach(r => r.flush({ can_create_group: false, chat_allowed: true }));
    httpMock.verify();
    service.disconnect();
    TestBed.resetTestingModule();
  });

  it('1. openConversationFromNotification opens the known conversation and stores the jump id', async () => {
    const conv: any = { id: '5', conv_type: 'direct', title: 't', participants: [], is_active: true };
    service.conversations$.next([conv]);
    const openSpy = vi.spyOn(service, 'openConversation').mockResolvedValue(undefined);
    await service.openConversationFromNotification(5, 9);
    expect(service.isChatDrawerOpen()).toBe(true);
    expect(openSpy).toHaveBeenCalledWith(conv);
    expect(service.pendingJumpMessageId()).toBe('9');
  });

  it('2. openConversationFromNotification with an unknown conversation only opens the drawer', async () => {
    vi.spyOn(service, 'loadConversations').mockResolvedValue(undefined);
    const openSpy = vi.spyOn(service, 'openConversation').mockResolvedValue(undefined);
    await service.openConversationFromNotification(77, 9);
    expect(service.isChatDrawerOpen()).toBe(true);
    expect(openSpy).not.toHaveBeenCalled();
    expect(service.pendingJumpMessageId()).toBeNull();
  });
});

describe('openChatFromNotification (C5)', () => {
  const make = () => ({ isChatDrawerOpen: { set: vi.fn() }, openConversationFromNotification: vi.fn() }) as any;

  it('1. a conversation notification with ids calls openConversationFromNotification(target_id, message_id)', () => {
    const comm = make();
    expect(openChatFromNotification(comm, { target_model: 'Conversation', target_id: 5, message_id: 9 })).toBe(true);
    expect(comm.openConversationFromNotification).toHaveBeenCalledWith(5, 9);
  });

  it('2. falls back to conversation_id when target_id is missing', () => {
    const comm = make();
    openChatFromNotification(comm, { notification_type: 'chat_message', conversation_id: '8' });
    expect(comm.openConversationFromNotification).toHaveBeenCalledWith('8', null);
  });

  it('3. without any conversation id only opens the drawer', () => {
    const comm = make();
    expect(openChatFromNotification(comm, { target_model: 'Conversation' })).toBe(true);
    expect(comm.isChatDrawerOpen.set).toHaveBeenCalledWith(true);
    expect(comm.openConversationFromNotification).not.toHaveBeenCalled();
  });

  it('4. a non-chat notification is not handled', () => {
    const comm = make();
    expect(openChatFromNotification(comm, { target_model: 'Vehicle', target_id: 3 })).toBe(false);
    expect(comm.isChatDrawerOpen.set).not.toHaveBeenCalled();
  });
});
