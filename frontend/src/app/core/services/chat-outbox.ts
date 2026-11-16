import Dexie, { Table } from 'dexie';

/**
 * صندوق خروجی چت: پیام‌های ارسال‌نشده (در انتظار یا ناموفق) و فایل‌هایشان در IndexedDB تا با بارگذاری دوباره
 * یا بستن برنامه گم نشوند. دیتابیس جداست تا طرح دیتابیس آفلاین اصلی دست نخورد.
 * ردیف فقط پس از پذیرش سرور (2xx پیام و همهٔ فایل‌ها) یا کنار گذاشتن عمدی کاربر پاک می‌شود.
 */
export interface ChatOutboxFile {
  blob: Blob;
  name: string;
  type: string;
  lastModified: number;
}

export interface ChatOutboxRow {
  /** client_temp_id پیام */
  tempId: string;
  userId: number;
  conversation: string;
  /** آخرین نسخهٔ پیام برای نمایش حباب (بدون فایل) */
  message: Record<string, unknown>;
  files: ChatOutboxFile[];
  /** چند فایل اول که آپلودشان با 2xx تأیید شده است */
  uploadedCount: number;
  /** ارسال خودکار پس از برگشت اتصال (برای رد قطعی سرور یا لغو کاربر false است) */
  autoRetry: boolean;
  createdAt: string;
  /**
   * پیشرفت بارگذاری تکه‌ای هر فایل (هم‌شمارهٔ files؛ گام ۱۱). بی‌ایندکس و بی‌تغییر نسخهٔ Dexie؛ ردیف قدیمی بی‌این
   * فیلد یعنی هیچ فایلی هنوز تکه‌ای نرفته است. blob فایل هرگز به‌خاطر این فیلد پاک نمی‌شود.
   */
  fileUploads?: ChatFileUploadState[];
}

/** پیشرفت بارگذاری تکه‌ای یک فایل صندوق خروجی چت */
export interface ChatFileUploadState {
  uploadId?: string;
  sha256?: string;
  uploadedBytes?: number;
}

/** نسخهٔ محلی یک گفتگو برای خواندن آفلاین (فقط پاسخ سرور؛ برای هر کاربر جدا) */
export interface ChatConvRow {
  userId: number;
  id: string;
  conv: Record<string, unknown>;
  updatedAt: string;
}

/** نسخهٔ محلی یک پیام سرور (پیام‌های ارسالی محلی هرگز اینجا نیستند؛ آن‌ها در outbox می‌مانند) */
export interface ChatMsgRow {
  userId: number;
  id: string;
  conversation: string;
  msg: Record<string, unknown>;
  createdAt: string;
}

/** متن نیمه‌نوشتهٔ هر گفتگو */
export interface ChatDraftRow {
  userId: number;
  conversation: string;
  text: string;
  updatedAt: string;
  /** فایل‌های انتخاب‌شدهٔ هنوز ارسال‌نشده (گام ۱۱-ب؛ بی‌ایندکس، ردیف قدیمی بی‌این فیلد یعنی بی فایل) */
  files?: ChatOutboxFile[];
}

/** سقف پیام‌های نگه‌داشته‌شدهٔ هر گفتگو */
export const CHAT_LOCAL_MSG_CAP = 200;

/** شکل جدول صندوق خروجی؛ در همهٔ نسخه‌ها یکسان می‌ماند */
export const CHAT_OUTBOX_STORE = 'tempId, userId, createdAt';

export class ChatOutboxDatabase extends Dexie {
  outbox!: Table<ChatOutboxRow, string>;
  convs!: Table<ChatConvRow, [number, string]>;
  msgs!: Table<ChatMsgRow, [number, string]>;
  drafts!: Table<ChatDraftRow, [number, string]>;

  constructor(name = 'ChatOutboxDB') {
    super(name);
    this.version(1).stores({ outbox: CHAT_OUTBOX_STORE });
    // نسخه ۲ — فقط جدول‌های تازه برای خواندن آفلاین و پیش‌نویس؛ outbox و ردیف‌ها و فایل‌هایش دست نمی‌خورند
    this.version(2).stores({
      outbox: CHAT_OUTBOX_STORE,
      convs: '[userId+id], userId',
      msgs: '[userId+id], [userId+conversation]',
      drafts: '[userId+conversation], userId',
    });
  }
}

let chatOutboxDb: ChatOutboxDatabase | null = null;

function getChatOutboxDb(): ChatOutboxDatabase | null {
  if (typeof indexedDB === 'undefined') return null;
  if (!chatOutboxDb) chatOutboxDb = new ChatOutboxDatabase();
  return chatOutboxDb;
}

export function toOutboxFiles(files: File[]): ChatOutboxFile[] {
  return files.map(f => ({ blob: f, name: f.name, type: f.type, lastModified: f.lastModified }));
}

export function fromOutboxFiles(files: ChatOutboxFile[]): File[] {
  return (files || []).map(f => new File([f.blob], f.name, { type: f.type, lastModified: f.lastModified }));
}

/** ذخیرهٔ کامل ردیف (با فایل‌ها)؛ خطای IndexedDB به فراخوان می‌رسد */
export async function putChatOutbox(row: ChatOutboxRow): Promise<boolean> {
  const db = getChatOutboxDb();
  if (!db) return false;
  await db.outbox.put(row);
  return true;
}

/** به‌روزرسانی بخشی از ردیف بدون بازنویسی فایل‌ها؛ تعداد ردیف تغییرکرده (۰ یعنی ردیف نیست) */
export async function updateChatOutbox(tempId: string, changes: Partial<Omit<ChatOutboxRow, 'tempId' | 'files'>>): Promise<number> {
  const db = getChatOutboxDb();
  if (!db) return 1;
  return db.outbox.update(tempId, changes);
}

/** خواندن یک ردیف؛ null یعنی IndexedDB در دسترس نیست (پس نبودن ردیف معلوم نیست) */
export async function getChatOutbox(tempId: string): Promise<ChatOutboxRow | undefined | null> {
  const db = getChatOutboxDb();
  if (!db) return null;
  return db.outbox.get(tempId);
}

export async function deleteChatOutbox(tempId: string): Promise<void> {
  const db = getChatOutboxDb();
  if (!db) return;
  await db.outbox.delete(tempId);
}

/** ردیف‌های یک کاربر، قدیمی‌ترین اول؛ ردیف‌های کاربران دیگر هرگز برگردانده نمی‌شوند */
export async function listChatOutbox(userId: number): Promise<ChatOutboxRow[]> {
  const db = getChatOutboxDb();
  if (!db) return [];
  const rows = await db.outbox.where('userId').equals(userId).toArray();
  return rows.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
}

export async function countChatOutbox(userId: number): Promise<number> {
  const db = getChatOutboxDb();
  if (!db) return 0;
  return db.outbox.where('userId').equals(userId).count();
}

/** پاک کردن ردیف‌های یک کاربر؛ فقط پس از تأیید خروج او */
export async function deleteChatOutboxForUser(userId: number): Promise<void> {
  const db = getChatOutboxDb();
  if (!db) return;
  await db.outbox.where('userId').equals(userId).delete();
}

// ─── Local read store (offline-first step 11-a): conversations, last messages and drafts per user ───
// Every helper below throws on IndexedDB errors; callers in the service treat them as best-effort.

type AnyRecord = Record<string, any>;

/** Server-side message only: local pending/failed messages and temp ids live in the outbox, never here */
export function isStorableChatMessage(m: AnyRecord | null | undefined): boolean {
  if (!m) return false;
  const id = m['id'];
  if (id === undefined || id === null || id === '') return false;
  if (String(id).startsWith('temp-')) return false;
  if (m['is_pending'] === true) return false;
  const ds = m['delivery_status'];
  return ds !== 'pending' && ds !== 'failed';
}

function plainCopy(value: AnyRecord): Record<string, unknown> {
  const { upload_progress, upload_index, ...rest } = value;
  return JSON.parse(JSON.stringify(rest));
}

function timeOf(iso: string): number {
  const t = Date.parse(iso || '');
  return isNaN(t) ? 0 : t;
}

/** Message order: created_at, then id (numeric-aware) */
export function chatMsgOrder(a: { createdAt: string; id: string }, b: { createdAt: string; id: string }): number {
  const d = timeOf(a.createdAt) - timeOf(b.createdAt);
  if (d !== 0) return d;
  return a.id.localeCompare(b.id, undefined, { numeric: true });
}

function toMsgRow(userId: number, conversation: string, m: AnyRecord): ChatMsgRow {
  return { userId, id: String(m['id']), conversation, msg: plainCopy(m), createdAt: String(m['created_at'] || '') };
}

function storableConvId(id: unknown): string | null {
  if (id === undefined || id === null || id === '') return null;
  const s = String(id);
  return s.startsWith('draft_') ? null : s;
}

/** Write-through of server conversations (put only; nothing absent from the answer is removed: the list is paginated) */
export async function putChatConversations(userId: number, convs: AnyRecord[]): Promise<void> {
  const db = getChatOutboxDb();
  if (!db) return;
  const rows: ChatConvRow[] = [];
  for (const c of convs || []) {
    const id = storableConvId(c?.['id']);
    if (id === null) continue;
    rows.push({ userId, id, conv: plainCopy(c), updatedAt: String(c['updated_at'] || '') });
  }
  if (rows.length) await db.convs.bulkPut(rows);
}

/** Stored conversations of one user, newest activity first */
export async function listChatConversations(userId: number): Promise<Record<string, unknown>[]> {
  const db = getChatOutboxDb();
  if (!db) return [];
  const rows = await db.convs.where('userId').equals(userId).toArray();
  rows.sort((a, b) => timeOf(b.updatedAt) - timeOf(a.updatedAt));
  return rows.map(r => r.conv);
}

/** Conversation removed/left/403/404 on the server: drop its copy and messages (never its draft or outbox rows) */
export async function deleteChatConversationLocal(userId: number, conversation: string): Promise<void> {
  const db = getChatOutboxDb();
  if (!db) return;
  const conv = String(conversation);
  await db.transaction('rw', db.convs, db.msgs, async () => {
    await db.convs.delete([userId, conv]);
    await db.msgs.where('[userId+conversation]').equals([userId, conv]).delete();
  });
}

/**
 * Write-through of server messages of one conversation, then keep only the CHAT_LOCAL_MSG_CAP newest.
 * `latestPageLimit`: the messages are the server's latest page (asked with that limit). The page then wins over the
 * store inside the range it covers; older stored rows are kept only when the store already holds the page's oldest
 * message (otherwise a gap would be shown silently).
 */
export async function putChatMessages(
  userId: number, conversation: string, messages: AnyRecord[], opts?: { latestPageLimit?: number }
): Promise<void> {
  const db = getChatOutboxDb();
  if (!db) return;
  const conv = String(conversation);
  if (storableConvId(conv) === null) return;
  const rows = (messages || [])
    .filter(m => isStorableChatMessage(m) && String(m['conversation'] ?? conv) === conv)
    .map(m => toMsgRow(userId, conv, m))
    .sort(chatMsgOrder);
  const latestLimit = opts?.latestPageLimit;
  // an empty page never prunes the read copy (only explicit server signals delete)
  if (!rows.length) return;
  await db.transaction('rw', db.msgs, async () => {
    if (latestLimit) {
      const existing = await db.msgs.where('[userId+conversation]').equals([userId, conv]).toArray();
      const inPage = new Set(rows.map(r => r.id));
      const drop: [number, string][] = [];
      const oldest = rows[0];
      const newest = rows[rows.length - 1];
      const pageFull = rows.length >= latestLimit;
      const contiguous = existing.some(r => r.id === oldest.id);
      for (const r of existing) {
        if (inPage.has(r.id) || chatMsgOrder(r, newest) > 0) continue;
        const insidePage = chatMsgOrder(r, oldest) >= 0;
        if (insidePage || !pageFull || !contiguous) drop.push([userId, r.id]);
      }
      if (drop.length) await db.msgs.bulkDelete(drop);
    }
    if (rows.length) await db.msgs.bulkPut(rows);
    const all = await db.msgs.where('[userId+conversation]').equals([userId, conv]).toArray();
    if (all.length > CHAT_LOCAL_MSG_CAP) {
      all.sort(chatMsgOrder);
      await db.msgs.bulkDelete(all.slice(0, all.length - CHAT_LOCAL_MSG_CAP).map(r => [userId, r.id] as [number, string]));
    }
  });
}

/** Server update of a message already in the store (edit, reaction, read state); absent rows are not added */
export async function updateChatMessageIfPresent(userId: number, message: AnyRecord): Promise<void> {
  const db = getChatOutboxDb();
  if (!db || !isStorableChatMessage(message)) return;
  const id = String(message['id']);
  await db.transaction('rw', db.msgs, async () => {
    const row = await db.msgs.get([userId, id]);
    if (!row) return;
    await db.msgs.put(toMsgRow(userId, row.conversation, { ...row.msg, ...message }));
  });
}

/** Stored messages of one conversation, oldest first */
export async function listChatMessages(userId: number, conversation: string): Promise<Record<string, unknown>[]> {
  const db = getChatOutboxDb();
  if (!db) return [];
  const rows = await db.msgs.where('[userId+conversation]').equals([userId, String(conversation)]).toArray();
  rows.sort(chatMsgOrder);
  return rows.map(r => r.msg);
}

/** Message deleted or hidden on the server */
export async function deleteChatMessageLocal(userId: number, messageId: string): Promise<void> {
  const db = getChatOutboxDb();
  if (!db) return;
  await db.msgs.delete([userId, String(messageId)]);
}

export async function getChatDraft(userId: number, conversation: string): Promise<string> {
  const db = getChatOutboxDb();
  if (!db) return '';
  const row = await db.drafts.get([userId, String(conversation)]);
  return row?.text || '';
}

/** Saves the half-written text of a conversation; empty text deletes the draft */
export async function putChatDraft(userId: number, conversation: string, text: string): Promise<void> {
  const db = getChatOutboxDb();
  if (!db) return;
  const conv = String(conversation);
  await db.transaction('rw', db.drafts, async () => {
    const row = await db.drafts.get([userId, conv]);
    const files = row?.files || [];
    if ((!text || !text.trim()) && !files.length) {
      await db.drafts.delete([userId, conv]);
      return;
    }
    await db.drafts.put({ userId, conversation: conv, text: text || '', files, updatedAt: new Date().toISOString() });
  });
}

/** فایل‌های پیش‌نویس یک گفتگو (کپی blobها) */
export async function getChatDraftFiles(userId: number, conversation: string): Promise<ChatOutboxFile[]> {
  const db = getChatOutboxDb();
  if (!db) return [];
  const row = await db.drafts.get([userId, String(conversation)]);
  return row?.files || [];
}

/**
 * جایگزینی فایل‌های پیش‌نویس یک گفتگو با فایل‌های فعلی نوار نوشتن (متن پیش‌نویس دست نمی‌خورد).
 * فهرست خالی یعنی فایل‌ها فرستاده یا برداشته شدند؛ ردیف بی متن و بی فایل پاک می‌شود.
 */
export async function putChatDraftFiles(userId: number, conversation: string, files: ChatOutboxFile[]): Promise<void> {
  const db = getChatOutboxDb();
  if (!db) return;
  const conv = String(conversation);
  await db.transaction('rw', db.drafts, async () => {
    const row = await db.drafts.get([userId, conv]);
    const text = row?.text || '';
    if (!files.length && !text.trim()) {
      await db.drafts.delete([userId, conv]);
      return;
    }
    await db.drafts.put({ userId, conversation: conv, text, files, updatedAt: new Date().toISOString() });
  });
}

export async function deleteChatDraft(userId: number, conversation: string): Promise<void> {
  const db = getChatOutboxDb();
  if (!db) return;
  await db.drafts.delete([userId, String(conversation)]);
}

export async function listChatDrafts(userId: number): Promise<ChatDraftRow[]> {
  const db = getChatOutboxDb();
  if (!db) return [];
  return db.drafts.where('userId').equals(userId).toArray();
}

/** Clears one user's conversations, messages and drafts; only after the user confirmed logout (with the outbox) */
export async function deleteChatLocalForUser(userId: number): Promise<void> {
  const db = getChatOutboxDb();
  if (!db) return;
  // drafts are the user's own unsent text: they stay (per user) and are never cleared here
  await db.transaction('rw', db.convs, db.msgs, async () => {
    await db.convs.where('userId').equals(userId).delete();
    await db.msgs.where('[userId+id]').between([userId, Dexie.minKey], [userId, Dexie.maxKey]).delete();
  });
}
