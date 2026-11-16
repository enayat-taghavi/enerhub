// @vitest-environment node
import { indexedDB as fakeIndexedDB, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { describe, it, expect, beforeAll } from 'vitest';
import Dexie from 'dexie';
import {
  CHAT_LOCAL_MSG_CAP, ChatOutboxDatabase, ChatOutboxRow, deleteChatConversationLocal, deleteChatDraft,
  deleteChatLocalForUser, deleteChatMessageLocal, getChatDraft, listChatConversations, listChatDrafts,
  listChatMessages, listChatOutbox, putChatConversations, putChatDraft, putChatMessages, putChatOutbox,
  getChatDraftFiles, putChatDraftFiles,
  updateChatMessageIfPresent,
} from './chat-outbox';

const iso = (n: number) => new Date(Date.UTC(2026, 10, 1, 0, 0, n)).toISOString();
const msg = (id: number | string, conv: string, n: number, extra: Record<string, unknown> = {}) =>
  ({ id, conversation: conv, text: `m${id}`, created_at: iso(n), ...extra });

function outboxRow(tempId: string, userId: number, withFile: boolean): ChatOutboxRow {
  return {
    tempId, userId, conversation: 'c-1', message: { text: tempId, delivery_status: 'failed' },
    files: withFile ? [{ blob: new Blob(['hello-file']), name: 'a.txt', type: 'text/plain', lastModified: 5 }] : [],
    uploadedCount: 0, autoRetry: true, createdAt: iso(1),
  };
}

describe('chat-outbox v2 local read store', () => {
  beforeAll(() => {
    (Dexie as any).dependencies.indexedDB = fakeIndexedDB;
    (Dexie as any).dependencies.IDBKeyRange = FakeIDBKeyRange;
    (globalThis as any).indexedDB = fakeIndexedDB;
  });

  it('v1 → v2 keeps every outbox row and file and adds empty usable tables', async () => {
    const name = 'chat_outbox_upgrade_t';
    const old = new Dexie(name);
    old.version(1).stores({ outbox: 'tempId, userId, createdAt' });
    await old.open();
    const seeded = [outboxRow('temp-a', 4, true), outboxRow('temp-b', 4, false), outboxRow('temp-c', 9, true)];
    await old.table('outbox').bulkPut(seeded);
    old.close();

    const db = new ChatOutboxDatabase(name);
    await db.open();
    expect(db.verno).toBe(2);
    const rows = (await db.outbox.toArray()).sort((a, b) => a.tempId.localeCompare(b.tempId));
    expect(rows.map(r => r.tempId)).toEqual(['temp-a', 'temp-b', 'temp-c']);
    for (const r of rows) {
      const src = seeded.find(s => s.tempId === r.tempId)!;
      expect({ ...r, files: r.files.length }).toEqual({ ...src, files: src.files.length });
    }
    const file = rows[0].files[0];
    expect(file.name).toBe('a.txt');
    expect(file.blob.size).toBe('hello-file'.length);
    expect(await db.outbox.where('userId').equals(4).count()).toBe(2);
    expect(await db.convs.count()).toBe(0);
    expect(await db.msgs.count()).toBe(0);
    expect(await db.drafts.count()).toBe(0);
    await db.msgs.put({ userId: 4, id: '1', conversation: 'c-1', msg: {}, createdAt: iso(1) });
    expect(await db.msgs.where('[userId+conversation]').equals([4, 'c-1']).count()).toBe(1);
    db.close();
  });

  it('keeps only the newest 200 server messages of a conversation', async () => {
    const all = Array.from({ length: CHAT_LOCAL_MSG_CAP + 15 }, (_, i) => msg(i + 1, 'cap', i + 1));
    await putChatMessages(11, 'cap', all.slice(0, 120));
    await putChatMessages(11, 'cap', all.slice(120));
    const stored = await listChatMessages(11, 'cap');
    expect(stored.length).toBe(CHAT_LOCAL_MSG_CAP);
    expect(stored[0]['id']).toBe(16);
    expect(stored[stored.length - 1]['id']).toBe(CHAT_LOCAL_MSG_CAP + 15);
  });

  it('never stores local outgoing messages (pending, failed, temp ids)', async () => {
    await putChatMessages(12, 'out', [
      msg('temp-1', 'out', 1), msg(2, 'out', 2, { delivery_status: 'pending' }),
      msg(3, 'out', 3, { delivery_status: 'failed' }), msg(4, 'out', 4, { is_pending: true }),
      msg(5, 'out', 5, { delivery_status: 'sent', client_temp_id: 'temp-x' }),
    ]);
    expect((await listChatMessages(12, 'out')).map(m => m['id'])).toEqual([5]);
  });

  it('latest page wins inside its range and drops older rows only when there is a gap', async () => {
    // contiguous: the store already holds the page's oldest message
    await putChatMessages(13, 'g1', [1, 2, 3, 4, 5, 6].map(i => msg(i, 'g1', i)));
    await putChatMessages(13, 'g1', [4, 6, 7, 8].map(i => msg(i, 'g1', i)), { latestPageLimit: 4 });
    expect((await listChatMessages(13, 'g1')).map(m => m['id'])).toEqual([1, 2, 3, 4, 6, 7, 8]);

    // gap: the page does not reach the stored rows, so they are not shown as if contiguous
    await putChatMessages(13, 'g2', [1, 2, 3].map(i => msg(i, 'g2', i)));
    await putChatMessages(13, 'g2', [10, 11].map(i => msg(i, 'g2', i)), { latestPageLimit: 2 });
    expect((await listChatMessages(13, 'g2')).map(m => m['id'])).toEqual([10, 11]);

    // a page shorter than the limit is the whole history; rows newer than the page stay
    await putChatMessages(13, 'g3', [1, 2, 9].map(i => msg(i, 'g3', i)));
    await putChatMessages(13, 'g3', [2, 3].map(i => msg(i, 'g3', i)), { latestPageLimit: 50 });
    expect((await listChatMessages(13, 'g3')).map(m => m['id'])).toEqual([2, 3, 9]);
  });

  it('updates only messages already stored and deletes one message on request', async () => {
    await putChatMessages(14, 'u', [msg(1, 'u', 1)]);
    await updateChatMessageIfPresent(14, msg(1, 'u', 1, { text: 'edited' }));
    await updateChatMessageIfPresent(14, msg(2, 'u', 2));
    expect((await listChatMessages(14, 'u')).map(m => m['text'])).toEqual(['edited']);
    await deleteChatMessageLocal(14, '1');
    expect(await listChatMessages(14, 'u')).toEqual([]);
  });

  it('an empty latest page never prunes the stored copy', async () => {
    await putChatMessages(15, 'e', [msg(1, 'e', 1), msg(2, 'e', 2)]);
    await putChatMessages(15, 'e', [], { latestPageLimit: 50 });
    expect((await listChatMessages(15, 'e')).length).toBe(2);
  });

  it('rows are per user and logout clearing touches only that user and never the outbox', async () => {
    await putChatConversations(21, [{ id: 'c-a', updated_at: iso(1), unread_count: 1 }, { id: 'draft_x' }]);
    await putChatConversations(22, [{ id: 'c-a', updated_at: iso(2), unread_count: 7 }]);
    await putChatMessages(21, 'c-a', [msg(1, 'c-a', 1)]);
    await putChatMessages(22, 'c-a', [msg(1, 'c-a', 1, { text: 'other user' })]);
    await putChatDraft(21, 'c-a', 'half');
    await putChatDraft(22, 'c-a', 'other');
    await putChatOutbox(outboxRow('temp-u21', 21, true));

    expect((await listChatConversations(21)).map(c => c['unread_count'])).toEqual([1]);
    expect((await listChatMessages(22, 'c-a'))[0]['text']).toBe('other user');

    await deleteChatLocalForUser(21);
    expect(await listChatConversations(21)).toEqual([]);
    expect(await listChatMessages(21, 'c-a')).toEqual([]);
    expect((await listChatDrafts(21)).map(d => d['text'] ?? d['conversation'])).toHaveLength(1); // drafts are user data and stay
    expect((await listChatOutbox(21)).map(r => r.tempId)).toEqual(['temp-u21']);
    expect((await listChatOutbox(21))[0].files[0].blob.size).toBe('hello-file'.length);
    expect((await listChatConversations(22)).length).toBe(1);
    expect((await listChatMessages(22, 'c-a')).length).toBe(1);
    expect(await getChatDraft(22, 'c-a')).toBe('other');
  });

  it('conversation removal drops its copy and messages but keeps its draft', async () => {
    await putChatConversations(31, [{ id: 'r1', updated_at: iso(1) }, { id: 'r2', updated_at: iso(3) }]);
    await putChatMessages(31, 'r1', [msg(1, 'r1', 1)]);
    await putChatMessages(31, 'r2', [msg(2, 'r2', 2)]);
    await putChatDraft(31, 'r1', 'keep me');
    await deleteChatConversationLocal(31, 'r1');
    expect((await listChatConversations(31)).map(c => c['id'])).toEqual(['r2']);
    expect(await listChatMessages(31, 'r1')).toEqual([]);
    expect((await listChatMessages(31, 'r2')).length).toBe(1);
    expect(await getChatDraft(31, 'r1')).toBe('keep me');
  });

  it('draft helpers: put, get, list, empty text deletes', async () => {
    await putChatDraft(41, 'd1', 'hello');
    await putChatDraft(41, 'd2', 'there');
    expect(await getChatDraft(41, 'd1')).toBe('hello');
    expect((await listChatDrafts(41)).map(d => d.conversation).sort()).toEqual(['d1', 'd2']);
    await putChatDraft(41, 'd1', '   ');
    expect(await getChatDraft(41, 'd1')).toBe('');
    await deleteChatDraft(41, 'd2');
    expect(await listChatDrafts(41)).toEqual([]);
  });
  it('11-b: draft files live next to the text; each side keeps the other and the row goes only when both are empty', async () => {
    const f = { blob: new Blob(['pdf-bytes']), name: 'a.pdf', type: 'application/pdf', lastModified: 7 };
    await putChatDraftFiles(51, 'f1', [f]);
    expect(await getChatDraft(51, 'f1')).toBe('');
    expect((await getChatDraftFiles(51, 'f1'))[0].blob.size).toBe('pdf-bytes'.length);
    await putChatDraft(51, 'f1', 'caption');
    await putChatDraft(51, 'f1', '');
    expect((await getChatDraftFiles(51, 'f1')).map(x => x.name)).toEqual(['a.pdf']);
    await putChatDraft(51, 'f1', 'caption');
    await putChatDraftFiles(51, 'f1', []);
    expect(await getChatDraft(51, 'f1')).toBe('caption');
    expect(await getChatDraftFiles(51, 'f1')).toEqual([]);
    await putChatDraft(51, 'f1', '');
    expect(await listChatDrafts(51)).toEqual([]);
    expect(await getChatDraftFiles(52, 'f1')).toEqual([]);
  });
});
