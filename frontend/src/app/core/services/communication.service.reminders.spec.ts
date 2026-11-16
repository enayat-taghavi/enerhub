// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { CommunicationService, ChatReminder, openChatFromNotification, toIsoWithOffset } from './communication.service';
import { ImageCompressorService } from './image-compressor.service';
import { ConfigApiService } from '../api/config-api.service';
import { SKIP_OFFLINE } from '../interceptors/offline.interceptor';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';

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

const rem = (id: number, over: Partial<ChatReminder> = {}): ChatReminder => ({
  id, message_id: id + 100, conversation_id: 5, message_text: 'متن', sender_name: 'علی',
  remind_at: `2026-11-08T0${id}:00:00+03:30`, note: '', sent_at: null, cancelled_at: null,
  created_at: '2026-11-07T10:00:00+03:30', ...over
});

describe('CommunicationService reminders (C5)', () => {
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

  it('1. listReminders GETs the list online-only and replaces the signal', async () => {
    const p = service.listReminders();
    const req = httpMock.expectOne('/api/communications/reminders/');
    expect(req.request.method).toBe('GET');
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(true);
    expect(req.request.context.get(SKIP_GLOBAL_ERROR_TOAST)).toBe(true);
    req.flush([rem(1), rem(2)]);
    await p;
    expect(service.openReminders().map(r => r.id)).toEqual([1, 2]);
    expect(service.remindedMessageIds().has('101')).toBe(true);
    expect(service.remindedMessageIds().has('999')).toBe(false);
  });

  it('2. listReminders(conversationId) sends the filter and only replaces that conversation', async () => {
    service.openReminders.set([rem(1, { conversation_id: 9 }), rem(2, { conversation_id: 5 })]);
    const p = service.listReminders(5);
    const req = httpMock.expectOne(r => r.url === '/api/communications/reminders/');
    expect(req.request.params.get('conversation_id')).toBe('5');
    req.flush([rem(3, { conversation_id: 5 })]);
    await p;
    expect(service.openReminders().map(r => r.id).sort()).toEqual([1, 3]);
  });

  it('3. createReminder POSTs message id, ISO time with offset and note; adds to the signal', async () => {
    const when = new Date(2026, 10, 8, 18, 0, 0);
    const p = service.createReminder('42', when, ' یادداشت ');
    const req = httpMock.expectOne('/api/communications/reminders/');
    expect(req.request.method).toBe('POST');
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(true);
    expect(req.request.body.message_id).toBe(42);
    expect(req.request.body.note).toBe('یادداشت');
    expect(req.request.body.remind_at).toBe(toIsoWithOffset(when));
    expect(req.request.body.remind_at).toMatch(/^2026-11-08T18:00:00[+-]\d{2}:\d{2}$/);
    req.flush(rem(7, { message_id: 42 }), { status: 201, statusText: 'Created' });
    await p;
    expect(service.openReminders().map(r => r.id)).toEqual([7]);
    expect(service.remindedMessageIds().has('42')).toBe(true);
  });

  it('4. createReminder omits an empty note', async () => {
    const p = service.createReminder(1, new Date(Date.now() + 3_600_000), '   ');
    const req = httpMock.expectOne('/api/communications/reminders/');
    expect('note' in req.request.body).toBe(false);
    req.flush(rem(1), { status: 201, statusText: 'Created' });
    await p;
  });

  it('5. a 400 error propagates and leaves the signal unchanged', async () => {
    service.openReminders.set([rem(1)]);
    const p = service.createReminder(2, new Date(Date.now() + 3_600_000));
    httpMock.expectOne('/api/communications/reminders/')
      .flush({ error: 'حداکثر ۱۰۰ یادآوری باز مجاز است' }, { status: 400, statusText: 'Bad Request' });
    await expect(p).rejects.toMatchObject({ status: 400, error: { error: expect.any(String) } });
    expect(service.openReminders().map(r => r.id)).toEqual([1]);
  });

  it('6. snoozeReminder PATCHes the new time and replaces the row', async () => {
    service.openReminders.set([rem(1), rem(2)]);
    const when = new Date(2026, 10, 9, 8, 0, 0);
    const p = service.snoozeReminder(1, when);
    const req = httpMock.expectOne('/api/communications/reminders/1/');
    expect(req.request.method).toBe('PATCH');
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(true);
    expect(req.request.body).toEqual({ remind_at: toIsoWithOffset(when) });
    req.flush(rem(1, { remind_at: '2026-11-09T08:00:00+03:30' }));
    await p;
    expect(service.openReminders().find(r => r.id === 1)!.remind_at).toBe('2026-11-09T08:00:00+03:30');
    expect(service.openReminders().length).toBe(2);
  });

  it('7. cancelReminder POSTs cancel/ and removes the row; a failure keeps it', async () => {
    service.openReminders.set([rem(1), rem(2)]);
    const p = service.cancelReminder(1);
    const req = httpMock.expectOne('/api/communications/reminders/1/cancel/');
    expect(req.request.method).toBe('POST');
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(true);
    req.flush(rem(1, { cancelled_at: '2026-11-07T11:00:00+03:30' }));
    await p;
    expect(service.openReminders().map(r => r.id)).toEqual([2]);

    const p2 = service.cancelReminder(2);
    httpMock.expectOne('/api/communications/reminders/2/cancel/').flush({ error: 'x' }, { status: 500, statusText: 'err' });
    await expect(p2).rejects.toBeTruthy();
    expect(service.openReminders().map(r => r.id)).toEqual([2]);
  });

  it('8. openConversationFromNotification opens the known conversation and stores the jump id', async () => {
    const conv: any = { id: '5', conv_type: 'direct', title: 't', participants: [], is_active: true };
    service.conversations$.next([conv]);
    const openSpy = vi.spyOn(service, 'openConversation').mockResolvedValue(undefined);
    await service.openConversationFromNotification(5, 9);
    expect(service.isChatDrawerOpen()).toBe(true);
    expect(openSpy).toHaveBeenCalledWith(conv);
    expect(service.pendingJumpMessageId()).toBe('9');
  });

  it('9. openConversationFromNotification with an unknown conversation only opens the drawer', async () => {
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
