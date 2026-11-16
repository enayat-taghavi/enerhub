import { Injectable, OnDestroy, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpParams, HttpContext, HttpEvent, HttpEventType, HttpHeaders } from '@angular/common/http';
import { BehaviorSubject, Subject, Observable, firstValueFrom, tap } from 'rxjs';
import { ImageCompressorService } from './image-compressor.service';
import { ConfigApiService } from '../api/config-api.service';
import { SKIP_OFFLINE } from '../interceptors/offline.interceptor';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';
import { wsUrl } from '../platform/server-origin';
import { isServerUnreachable } from './server-reachability';
import { NetworkStatusService } from './network-status.service';
import {
  ChatFileUploadState, ChatOutboxRow, countChatOutbox, deleteChatOutbox, deleteChatOutboxForUser, fromOutboxFiles, listChatOutbox,
  getChatOutbox, putChatOutbox, toOutboxFiles, updateChatOutbox, getChatDraftFiles, putChatDraftFiles,
  deleteChatConversationLocal, deleteChatLocalForUser, deleteChatMessageLocal, listChatConversations, listChatMessages,
  putChatConversations, putChatMessages, updateChatMessageIfPresent
} from './chat-outbox';

/** اندازهٔ صفحهٔ آخرین پیام‌های هر گفتگو در loadMessages */
const CHAT_MESSAGES_PAGE = 50;
import { ReliableSocket, SOCKET_PING_INTERVAL_MS } from '../http/reliable-socket';
import { RESUMABLE_MIN_BYTES, isStagedUploadMissing, uploadResumableFile } from './offline/resumable-upload';

/** کاربر بسته‌شدهٔ پیام‌رسان هر ۵ دقیقه یک بار دوباره پرسیده می‌شود */
const BLOCKED_ACCESS_CHECK_BEATS = Math.round(300000 / SOCKET_PING_INTERVAL_MS);

/** متن یکسان کارهای فقط‌آنلاین چت در آفلاین یا وقتی سرور در دسترس نیست (مثلاً «حذف پیام») */
export function chatOnlineOnlyText(action: string): string {
  return `${action} نیاز به اتصال به اینترنت دارد`;
}

/** زمان با اختلاف ساعت محلی (مثل 2026-11-07T18:00:00+03:30) برای سرور */
export function toIsoWithOffset(d: Date): string {
  const p = (n: number) => String(Math.abs(Math.trunc(n))).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    + `${sign}${p(off / 60)}:${p(off % 60)}`;
}

/**
 * کلیک روی اعلان چت (مرکز اعلان و پوش): کشو را باز می‌کند و اگر شناسهٔ گفتگو (و پیام) باشد همان را باز می‌کند.
 * اگر اعلان چت نباشد false برمی‌گرداند. تنها نقطهٔ مشترک برای هر دو مسیر.
 */
export function openChatFromNotification(
  comm: Pick<CommunicationService, 'isChatDrawerOpen' | 'openConversationFromNotification'> | null | undefined,
  data: { target_model?: unknown; notification_type?: unknown; target_id?: unknown; conversation_id?: unknown; message_id?: unknown } | null | undefined
): boolean {
  if (!data) return false;
  if (data.target_model !== 'Conversation' && data.notification_type !== 'chat_message') return false;
  const convId = (data.target_id ?? data.conversation_id) as number | string | null | undefined;
  const hasConv = convId !== null && convId !== undefined && convId !== '' && Number.isFinite(Number(convId));
  comm?.isChatDrawerOpen.set(true);
  if (hasConv && typeof comm?.openConversationFromNotification === 'function') {
    void comm.openConversationFromNotification(convId, (data.message_id ?? null) as number | string | null);
  }
  return true;
}

/** پسوندهایی که انبار موقت سرور می‌پذیرد، بی تصویر (ALLOWED_DOCUMENT_EXTENSIONS در common/serializer_fields.py) */
const CHAT_RESUMABLE_EXTENSIONS = ['.pdf', '.zip', '.rar', '.xlsx', '.xls', '.docx', '.doc'];
/** سقف انبار موقت سرور (MAX_DOCUMENT_SIZE_BYTES)؛ فایل بزرگ‌تر مثل قبل یک‌جا می‌رود */
const CHAT_RESUMABLE_MAX_BYTES = 25 * 1024 * 1024;

/**
 * فایل چت تکه‌ای (ادامه‌پذیر) می‌رود فقط اگر تصویر نباشد (تصویر هر بار دوباره فشرده می‌شود و چکیده‌اش عوض می‌شود)،
 * بزرگ‌تر از ۱ مگابایت و حداکثر ۲۵ مگابایت باشد و پسوندش را انبار موقت بپذیرد؛ بقیه از مسیر مستقیم قبلی می‌روند.
 */
export function isResumableChatFile(file: File): boolean {
  if (!file || (file.type || '').startsWith('image/')) return false;
  if (file.size <= RESUMABLE_MIN_BYTES || file.size > CHAT_RESUMABLE_MAX_BYTES) return false;
  const name = (file.name || '').toLowerCase();
  return CHAT_RESUMABLE_EXTENSIONS.some(ext => name.endsWith(ext));
}

/** لغو آپلود به دست کاربر */
export class UploadCancelledError extends Error {
  constructor() { super('attachment upload cancelled'); this.name = 'UploadCancelledError'; }
}

/** یادآوری پیام چت (چ۴/چ۵)؛ فقط آنلاین، بدون صف آفلاین */
export interface ChatReminder {
  id: number;
  message_id: number | null;
  conversation_id: number;
  message_text: string;
  sender_name: string;
  remind_at: string;
  note: string;
  sent_at: string | null;
  cancelled_at: string | null;
  created_at: string;
}

export interface UserShort {
  id: number;
  username: string;
  first_name?: string;
  last_name?: string;
  full_name: string;
  last_seen_at?: string | null;
}

export interface MessageAttachment {
  id?: string;
  file?: string;
  file_name: string;
  file_size: number;
  content_type: string;
  /** مسیر دانلود که در هر درخواست عضویت را می‌سنجد (E27)؛ با توکن خوانده می‌شود */
  download_url?: string;
  thumbnail_url?: string | null;
  /** ابعاد عکس یا صفحهٔ اول PDF (برای جای درست حباب پیش از بارگذاری) */
  width?: number | null;
  height?: number | null;
  page_count?: number | null;
  duration?: number | null;
  preview_status?: 'pending' | 'ready' | 'none' | 'failed';
  created_at?: string;
}

export interface MessageReactionSummary {
  emoji: string;
  count: number;
  mine: boolean;
  user_ids?: number[];
}

export interface ReactorItem {
  user_id: number;
  full_name: string;
  emoji: string;
  created_at: string;
}

export interface PinnedMessageItem {
  id: string | number;
  text?: string | null;
  sender_name?: string;
  created_at?: string;
  pinned_at?: string;
  pinned_by?: number | null;
  has_attachment?: boolean;
}

export interface ChatMessage {
  id: string;
  client_temp_id?: string;
  conversation: string;
  sender: number;
  sender_details?: UserShort;
  text?: string;
  reply_to?: string | null;
  /** null، یا پیام اصلی حذف‌شده، یا خلاصهٔ پیام اصلی */
  reply_to_details?: { id: string | number; deleted: true } | { id: string | number; deleted: false; text: string; sender_name: string; has_attachment: boolean } | null;
  /** شناسهٔ پیام اصلی بازارسال‌شده */
  forwarded_from_message?: string | number | null;
  /** نام اسنپ‌شات‌شده فرستنده اصلی بازارسال */
  forwarded_from_name?: string | null;
  edited_at?: string | null;
  /** فرستنده تا این زمان می‌تواند متن را ویرایش کند */
  editable_until?: string | null;
  is_system?: boolean;
  is_pinned?: boolean;
  created_at: string;
  updated_at?: string;
  attachments?: MessageAttachment[];
  reactions?: MessageReactionSummary[];
  is_me?: boolean;
  read_by_count?: number;
  is_delivered?: boolean;
  delivered_count?: number;
  is_pending?: boolean; // برای Optimistic UI
  delivery_status?: 'pending' | 'sent' | 'failed';
  /** نام فایلی که هنوز آپلود نشده (فقط سمت کاربر) */
  pending_file_name?: string;
  /** متن رد قطعی سرور برای پیام ناموفق (فقط سمت کاربر) */
  failure_reason?: string;
  /** پیام در انتظار برگشت اینترنت است و خودکار فرستاده می‌شود (فقط سمت کاربر) */
  waiting_network?: boolean;
  /** پیشرفت آپلود فایل جاری، ۰ تا ۱۰۰ (فقط سمت کاربر) */
  upload_progress?: number | null;
  /** شمارهٔ فایل جاری (از ۱) و تعداد کل فایل‌های این پیام (فقط سمت کاربر) */
  upload_index?: number;
  upload_total?: number;
}

export interface Conversation {
  id: string;
  title?: string;
  conv_type: 'direct' | 'group' | 'announcement';
  warehouse?: number;
  participants: number[];
  participants_details?: UserShort[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
  last_message?: {
    id: string;
    text: string;
    sender_name: string;
    created_at: string;
    has_attachment: boolean;
  };
  unread_count?: number;
  my_role?: 'owner' | 'admin' | 'member' | null;
  member_count?: number;
  is_muted?: boolean;
  /** false = فقط مدیران می‌توانند پیام بفرستند (کانال اعلان) */
  can_post?: boolean;
  is_pinned?: boolean;
  pinned_at?: string | null;
  pinned_messages?: PinnedMessageItem[];
  last_seen_at?: string | null;
  other_user_last_seen_at?: string | null;
}

export interface ReadStatusMember {
  user_id: number;
  name: string;
  last_read_message_id: string | null;
  last_read_at: string | null;
}

export interface ReadStatus {
  conversation_id: string;
  read_count: number;
  members: ReadStatusMember[];
}

export interface ConversationMember {
  id: number;
  username: string;
  first_name?: string;
  last_name?: string;
  full_name?: string;
  role: 'owner' | 'admin' | 'member';
  joined_at?: string;
}

export interface MembershipEvent {
  type: 'removed' | 'updated';
  conversationId: string;
}

export interface GenericComment {
  id: string;
  client_temp_id?: string;
  content_type_str?: string;
  object_id: string;
  warehouse?: number;
  author: number;
  author_details?: UserShort;
  parent?: string;
  text: string;
  mentioned_users?: number[];
  mentioned_users_details?: UserShort[];
  attachment?: string;
  replies_count?: number;
  created_at: string;
  is_pending?: boolean;
}

/** پاسخ /api/communications/capabilities/ (حوزه: '' یعنی پیروی از شرکت) */
export interface ChatCapabilities {
  can_create_group: boolean;
  chat_allowed?: boolean;
  contact_scope?: '' | 'section' | 'project' | 'company' | 'all';
  contact_scope_source?: string;
}

@Injectable({
  providedIn: 'root'
})
export class CommunicationService implements OnDestroy {
  private http = inject(HttpClient);
  private imageCompressor = inject(ImageCompressorService);
  private configApi = inject(ConfigApiService);

  /** نشانی سوکت‌ها؛ تا نخستین connectSockets تهی است (پیش از ورود وصل نمی‌شوند) */
  private chatSocketUrl: string | null = null;
  private commentSocketUrl: string | null = null;
  /**
   * گام ۱۱-د: چت و کامنت روی همان اتصال پایدار مشترک (ReliableSocket): عقب‌نشینی با تأخیر تصادفی، مهلت pong
   * جداگانه برای هر سوکت، و اتصال فوری با برگشت شبکه یا برنامه. هر اتصال تازه با پیام اول احراز می‌شود.
   */
  private readonly chatSocket = new ReliableSocket({
    logTag: 'ChatSocket',
    url: () => (this.chatAllowed() && this.socketToken() ? this.chatSocketUrl : null),
    shouldReconnect: () => !this.isDestroyed && this.isChatEnabled() && this.chatAllowed(),
    onOpen: (ws) => this.authenticateSocket(ws),
    onMessage: (data) => this.handleChatPayload(data),
  });
  private readonly commentSocket = new ReliableSocket({
    logTag: 'CommentSocket',
    url: () => (this.socketToken() ? this.commentSocketUrl : null),
    shouldReconnect: () => !this.isDestroyed && this.isChatEnabled(),
    onOpen: (ws) => this.authenticateSocket(ws),
    onMessage: (data) => this.handleCommentPayload(data),
  });

  // وضعیت‌ها و سیگنال‌ها
  public isChatDrawerOpen = signal<boolean>(false);
  /** آیا نمای تمام‌صفحهٔ چت (/app/chat یا /app/chat/:id) هم‌اکنون باز است */
  public isChatFullPageOpen = signal<boolean>(false);
  /** آدرس صفحه‌ای که کاربر از آن وارد صفحهٔ تمام‌صفحه چت (/app/chat) شده است */
  public chatReturnUrl = signal<string | null>(null);
  /** کاربر داخل یک گفت‌وگوی کشوی چت است (نه فهرست)؛ نوار تب‌های پایین موبایل آن وقت پنهان می‌شود */
  public hasActiveConversation = signal<boolean>(false);
  /** یادآوری‌های باز کاربر فعلی (فقط آنلاین؛ هر فراخوانی آن را به‌روز می‌کند) */
  public openReminders = signal<ChatReminder[]>([]);
  /** شناسهٔ پیام‌هایی که یادآوری باز دارند (برای نشان ساعت کنار پیام) */
  public remindedMessageIds = computed(() => {
    const ids = new Set<string>();
    for (const r of this.openReminders()) {
      if (r.message_id !== null && r.message_id !== undefined) ids.add(String(r.message_id));
    }
    return ids;
  });
  /** پیامی که پس از باز شدن گفتگو از اعلان باید به آن پرش شود */
  public pendingJumpMessageId = signal<string | null>(null);

  /** آیا سطح نمایش چت (کشو یا صفحهٔ کامل) باز است */
  public isChatViewOpen(): boolean {
    return this.isChatDrawerOpen() || this.isChatFullPageOpen() || this.hasActiveConversation();
  }
  public isMuted = signal<boolean>(typeof localStorage !== 'undefined' ? localStorage.getItem('wh_chat_muted') === 'true' : false);
  public isChatEnabled = signal<boolean>(true);
  /** دسترسی کاربر فعلی به پیام‌رسان (طرح دسترسی به چت، ت۲)؛ تا پاسخ سرور باز فرض می‌شود */
  public chatAllowed = signal<boolean>(true);
  /** پیام‌رسان هم در سامانه روشن است و هم برای این کاربر باز است (دکمه و کشوی چت) */
  public isChatAvailable = computed(() => this.isChatEnabled() && this.chatAllowed());
  public totalUnreadCount = signal<number>(0);
  public hasNewIncomingPulse = signal<boolean>(false);
  public onlineUsers = signal<Set<number>>(new Set<number>());
  public lastSeenUsers = signal<Map<number, string>>(new Map<number, string>());

  public conversations$ = new BehaviorSubject<Conversation[]>([]);
  public activeConversation$ = new BehaviorSubject<Conversation | null>(null);
  public activeMessages$ = new BehaviorSubject<ChatMessage[]>([]);
  public totalUnreadCount$ = new BehaviorSubject<number>(0);

  // رویدادهای زنده
  public incomingMessage$ = new Subject<ChatMessage>();
  public incomingComment$ = new Subject<GenericComment>();
  public typingUser$ = new Subject<{ conversation_id: string; username: string; is_typing: boolean }>();
  /** رویدادهای عضویت گروه (حذف شدن از گفتگو یا تغییر آن) برای واکنش رابط کاربری */
  public membershipEvents$ = new Subject<MembershipEvent>();

  private pingInterval: any = null;
  private isDestroyed = false;

  // مدیریت اتصال و Reconnect هوشمند
  private currentWarehouseId: number | undefined = undefined;
  private activeCommentSubscriptions = new Set<string>();
  private playedMessageIds = new Set<string>();
  private processedIncomingMessageIds = new Set<string>();
  private markReadDebounceTimers = new Map<string, any>();

  /** فایل‌های پیوست هر پیام ارسالی (کلید: client_temp_id) تا وقتی آپلود همه‌شان با 2xx تأیید نشده، اینجا می‌مانند */
  private pendingFiles = new Map<string, File[]>();
  /** چند فایل اولِ هر پیام که آپلودشان با 2xx تأیید شده است (آپلود به ترتیب است) */
  private uploadedCounts = new Map<string, number>();
  /** لغو آپلود در حال اجرا (کلید: client_temp_id) */
  private uploadAborts = new Map<string, () => void>();
  /** پیشرفت بارگذاری تکه‌ای فایل‌های هر پیام (هم‌شمارهٔ pendingFiles؛ در صندوق خروجی هم ماندگار است) */
  private fileUploads = new Map<string, ChatFileUploadState[]>();
  /** تلاش مجددهای در حال اجرا (جلوی دو آپلود هم‌زمان با دو بار زدن «تلاش مجدد» را می‌گیرد) */
  private retrying = new Set<string>();
  /** پیش‌نویس هر گفتگو (فایل‌های انتخاب‌شدهٔ هنوز ارسال‌نشده و متن)، تا با بستن کشو یا عوض کردن گفتگو گم نشود */
  private composerDrafts = new Map<string, { files: File[]; text: string }>();
  /** زنجیرهٔ نوشتن فایل‌های پیش‌نویس روی دستگاه */
  private draftFilesChain: Promise<void> = Promise.resolve();
  /** پیام‌های ارسالی «در انتظار» یا «ناموفق» (کلید: client_temp_id) تا با جابه‌جایی گفتگو یا بارگذاری دوباره گم نشوند */
  private outgoingMessages = new Map<string, ChatMessage>();
  /** کاربری که سوکت‌ها برای او باز شده‌اند */
  private connectedUserId: number | null = null;
  /** آیا سوکت چت دست‌کم یک بار احراز هویت شده است (برای تشخیص اتصال دوباره) */
  private chatAuthenticatedOnce = false;
  /** کاربری که پیام‌ها/فایل‌های ارسال‌نشده را نوشته است */
  private outgoingOwnerId: number | null = null;
  /** پیام‌هایی که ردیفشان در صندوق خروجی IndexedDB نوشته شده است */
  private outboxRows = new Set<string>();
  /** ارسال خودکار پس از برگشت اتصال برای هر پیام (رد قطعی سرور یا لغو کاربر: false) */
  private outboxAutoRetry = new Map<string, boolean>();
  /** ردیف‌هایی که از IndexedDB بازیابی شده‌اند (ممکن است برگهٔ دیگری هم آن‌ها را داشته باشد) */
  private restoredOutboxIds = new Set<string>();
  /** زنجیرهٔ نوشتن در صندوق خروجی تا ترتیب نوشتن/پاک کردن به هم نریزد */
  private outboxChain: Promise<void> = Promise.resolve();
  /** بازیابی صندوق خروجی برای کاربر فعلی (یک بار برای هر کاربر) */
  private outboxRestore: { userId: number; done: Promise<void> } | null = null;
  /** ارسال صف در حال اجراست */
  private outboxFlushing = false;
  /** درخواست ارسال صف در حین ارسال قبلی رسید؛ پس از پایان یک دور دیگر اجرا می‌شود */
  private outboxFlushAgain = false;
  /** کاربری که chatAllowed برای او گرفته شده است (دستگاه مشترک) */
  private chatAccessUserId: number | null = null;
  private chatAccessCheck: Promise<boolean> | null = null;
  private blockedHeartbeats = 0;
  /** شمارهٔ ترتیبی درخواست‌های loadMessages برای نادیده گرفتن پاسخ‌های کهنه */
  private loadMessagesSeq = 0;
  /** آخرین loadMessages که پاسخ سرورش نشان داده شد (نسخهٔ محلی پس از آن دیگر نقاشی نمی‌شود) */
  private messagesServerSeq = 0;
  /** شمارهٔ ترتیبی loadConversations و آخرین پاسخ موفق سرور؛ پاسخ سرور همیشه بر نسخهٔ محلی برتری دارد */
  private conversationsLoadSeq = 0;
  private conversationsServerSeq = 0;

  constructor() {
    this.initAudio();
    // برگشت اینترنت یا در دسترس شدن سرور (حتی وقتی سوکت چت وصل مانده بود): صندوق خروجی فرستاده می‌شود
    try {
      NetworkStatusService.getInstance().state$.subscribe(state => {
        if (state === 'online' && this.getCurrentUserId() !== null && this.outgoingMessages.size > 0) void this.flushOutbox();
      });
    } catch {}
    this.configApi.getPublicConfig().subscribe({
      next: (config) => {
        if (config && config.chat_enabled !== undefined) {
          this.isChatEnabled.set(config.chat_enabled);
          if (!config.chat_enabled) {
            this.disconnect();
          }
        }
      },
      error: () => {}
    });

    // شنود بازگشت فوکوس به تب مرورگر یا روشن شدن صفحه گوشی (Screen Wakeup / Mobile PWA)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && !this.isDestroyed) {
          if (this.isChatEnabled()) {
            // سوکت باز ولی شاید خاموش: همین حالا سنجیده می‌شود؛ بسته: اتصال فوری بی انتظار عقب‌نشینی
            if (this.chatSocket.isOpen) {
              this.chatSocket.reconnectNow();
              this.commentSocket.reconnectNow();
            } else {
              this.ensureConnected(this.currentWarehouseId);
            }
          }
          if (!this.chatAllowed()) return;
          const active = this.activeConversation$.value;
          if (active) {
            this.loadMessages(active.id);
            // کاربر دوباره صفحه را می‌بیند؛ اگر کشوی چت یا صفحهٔ کامل چت همین گفتگو را نشان می‌دهد، خوانده‌شده ثبت شود
            if (this.isChatViewOpen()) {
              this.markAsRead(active.id);
            }
          }
          this.loadConversations(this.currentWarehouseId);
        }
      });
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        if (!this.isDestroyed && this.isChatEnabled()) {
          // برگشت شبکه: اتصال فوری روی همان نشانی‌ها (سوکت سالم دست نمی‌خورد)؛ پیش از نخستین اتصال، اتصال کامل
          if (this.connectedUserId !== null) {
            this.chatSocket.reconnectNow();
            this.commentSocket.reconnectNow();
          } else {
            this.connectSockets(this.currentWarehouseId);
          }
          if (!this.chatAllowed()) return;
          const active = this.activeConversation$.value;
          if (active) {
            this.loadMessages(active.id);
          }
          this.loadConversations(this.currentWarehouseId);
        }
      });
    }
  }

  /**
   * استخراج دقیق شناسه کاربر لاگین‌شده از پروفایل ذخیره‌شده یا توکن JWT (پشتیبانی کامل از شناسه عددی و رشته‌ای در موبایل)
   */
  public getCurrentUserId(): number | null {
    try {
      const raw = sessionStorage.getItem('wh_user_profile') || localStorage.getItem('wh_user_profile');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed) {
          const rawId = parsed.id ?? parsed.user_id;
          if (rawId !== undefined && rawId !== null && !isNaN(Number(rawId))) {
            return Number(rawId);
          }
        }
      }
    } catch {}

    try {
      const token = sessionStorage.getItem('wh_access_token') || localStorage.getItem('wh_access_token');
      if (token) {
        const parts = token.split('.');
        if (parts.length === 3) {
          const payload = JSON.parse(atob(parts[1]));
          if (payload) {
            const rawId = payload.user_id ?? payload.id;
            if (rawId !== undefined && rawId !== null && !isNaN(Number(rawId))) {
              return Number(rawId);
            }
          }
        }
      }
    } catch {}

    return null;
  }

  /**
   * بررسی آنلاین بودن کاربر بر اساس شناسه
   */
  public isUserOnline(userId?: number | string | null): boolean {
    if (userId === undefined || userId === null) return false;
    const idNum = Number(userId);
    if (isNaN(idNum)) return false;
    return this.onlineUsers().has(idNum);
  }

  /**
   * دریافت زمان آخرین مشاهده کاربر بر اساس شناسه (ISO)
   */
  public getLastSeen(userId?: number | string | null): string | null {
    if (userId === undefined || userId === null) return null;
    const idNum = Number(userId);
    if (isNaN(idNum)) return null;
    return this.lastSeenUsers().get(idNum) ?? null;
  }

  /**
   * تنظیم یا بروزرسانی زمان آخرین مشاهده کاربر (ISO)
   */
  public setLastSeen(userId: number, isoStr: string): void {
    if (!userId || !isoStr) return;
    const map = new Map(this.lastSeenUsers());
    map.set(userId, isoStr);
    this.lastSeenUsers.set(map);
  }

  /**
   * ارسال درخواست استعلام حضور برای همگام‌سازی لیست کاربران آنلاین
   */
  public refreshPresence(): void {
    this.chatSocket.send({ type: 'get_online_users' });
  }

  ngOnDestroy(): void {
    this.isDestroyed = true;
    this.disconnect();
  }

  // ─── مدیریت اتصال سوکت و Reconnect هوشمند ───

  /**
   * اتصال تک‌نقطه‌ای و Idempotent به وب‌سوکت‌ها
   */
  public ensureConnected(warehouseId?: number): void {
    if (!this.isChatEnabled()) return;

    // اگر سوکت‌ها از قبل باز یا در حال اتصال باشند و شناسه انبار تغییری نکرده باشد، نیازی به اتصال مجدد نیست
    const isChatAlive = this.chatSocket.isActive;
    const isCommentAlive = this.commentSocket.isActive;

    // اگر کاربر لاگین‌شده با کاربری که سوکت برایش باز شده فرق دارد (دستگاه مشترک)، حالت قبلی پاک و اتصال تازه ساخته می‌شود
    const currentUserId = this.getCurrentUserId();
    const userChanged = this.connectedUserId !== null && currentUserId !== this.connectedUserId;
    if (userChanged) {
      this.disconnect();
      this.resetInMemoryState(false, false);
    }
    // پیام‌های ارسال‌نشدهٔ کاربر دیگر (مثلاً پس از خروج اجباری) فقط در صورت تغییر کاربر پاک می‌شوند
    this.guardOutgoingOwner();

    if (!userChanged && isChatAlive && isCommentAlive && this.currentWarehouseId === warehouseId) {
      return;
    }

    this.connectSockets(warehouseId);
  }

  public connectSockets(warehouseId?: number): void {
    if (this.isDestroyed || !this.isChatEnabled()) return;

    if (!this.socketToken()) return;

    this.currentWarehouseId = warehouseId;

    // بستن سوکت‌های قبلی پیش از ایجاد کانکشن جدید (بدون فعال شدن onclose و حلقهٔ اتصال دوباره)
    this.chatSocket.close();
    this.commentSocket.close();
    this.connectedUserId = this.getCurrentUserId();
    if (this.chatAccessUserId !== this.connectedUserId) {
      this.chatAccessUserId = this.connectedUserId;
      this.chatAllowed.set(true);
    }
    void this.restoreOutbox();

    let chatPath = '/ws/chat/';
    if (warehouseId) {
      chatPath += `?warehouse_id=${warehouseId}`;
    }
    this.chatSocketUrl = wsUrl(chatPath);
    this.commentSocketUrl = wsUrl('/ws/comments/');

    // کاربر بسته‌شده سوکت چت ندارد؛ سوکت کامنت‌ها (بیرون از پیام‌رسان) می‌ماند
    if (this.chatAllowed()) this.chatSocket.connect();
    this.commentSocket.connect();
    this.startHeartbeat();
    void this.refreshChatAccess();
  }

  /**
   * دسترسی کاربر فعلی به پیام‌رسان از سرور (capabilities). بسته شدن هیچ داده‌ای را پاک نمی‌کند:
   * گفتگوها، پیام‌ها و صندوق خروجی می‌مانند؛ فقط کشو بسته و سوکت چت قطع می‌شود و صف فرستاده نمی‌شود.
   * خطای شبکه وضعیت قبلی را نگه می‌دارد.
   */
  public refreshChatAccess(): Promise<boolean> {
    if (this.chatAccessCheck) return this.chatAccessCheck;
    const uid = this.getCurrentUserId();
    this.chatAccessCheck = this.getCapabilities()
      .then(c => {
        if (this.getCurrentUserId() !== uid) return this.chatAllowed();
        this.applyChatAccess(c?.chat_allowed !== false);
        return this.chatAllowed();
      })
      .catch(() => this.chatAllowed())
      .finally(() => { this.chatAccessCheck = null; });
    return this.chatAccessCheck;
  }

  private applyChatAccess(allowed: boolean): void {
    const wasAllowed = this.chatAllowed();
    this.chatAccessUserId = this.getCurrentUserId();
    this.chatAllowed.set(allowed);
    if (!allowed) {
      this.isChatDrawerOpen.set(false);
      this.chatSocket.close();
      this.onlineUsers.set(new Set());
    } else if (!wasAllowed && !this.isDestroyed && this.isChatEnabled()) {
      // دوباره باز شد: سوکت چت وصل می‌شود و صندوق خروجی پس از احراز هویت فرستاده می‌شود
      this.connectSockets(this.currentWarehouseId);
      void this.loadConversations(this.currentWarehouseId);
    }
  }

  /** توکن فعلی برای پیام اول سوکت (پس از تازه‌سازی توکن، اتصال دوباره با توکن تازه احراز می‌شود) */
  private socketToken(): string | null {
    try {
      return sessionStorage.getItem('wh_access_token') || localStorage.getItem('wh_access_token');
    } catch {
      return null;
    }
  }

  /** پیام اول هر اتصال: توکن در بدنه، نه در نشانی (نشت نکند در لاگ‌ها) */
  private authenticateSocket(ws: WebSocket): void {
    const token = this.socketToken();
    if (!token || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify({ type: 'authenticate', token }));
    } catch {}
  }

  /**
   * پیام‌های سوکت چت. پس از هر احراز: حضور، پیوستن به گفتگوی باز، در اتصال دوباره گرفتن پیام‌های جاافتاده
   * (since_id) و سپس فرستادن صندوق خروجی به ترتیب.
   */
  private handleChatPayload(payload: any): void {
    try {
      if (payload?.type === 'authenticated') {
        this.refreshPresence();
        const active = this.activeConversation$.value;
        if (active) this.chatSocket.send({ type: 'join_conversation', conversation_id: active.id });
        // در اتصال دوباره (نه اولین اتصال)، پیام‌های جاافتادهٔ زمان قطع گرفته می‌شوند
        if (this.chatAuthenticatedOnce) {
          void this.syncMissedMessages();
        }
        this.chatAuthenticatedOnce = true;
        // سرور در دسترس است: پیام‌های صندوق خروجی به ترتیب فرستاده می‌شوند
        void this.flushOutbox();
        return;
      }
      if (payload.event === 'chat.message.new') {
        const msg: ChatMessage = payload.data;
        this.handleNewMessage(msg);
      } else if (payload.event === 'chat.message.updated') {
        const msg: ChatMessage = payload.data;
        this.handleUpdatedMessage(msg);
      } else if (payload.event === 'chat.message.deleted') {
        const mid = payload.data?.id;
        const cid = payload.data?.conversation;
        if (mid !== undefined && mid !== null) this.handleDeletedMessage(String(mid), cid !== undefined && cid !== null ? String(cid) : null);
      } else if (payload.event === 'chat.message_reaction' || payload.event === 'message_reaction') {
        this.handleMessageReaction(payload.data);
      } else if (payload.event === 'chat.message_pinned' || payload.event === 'message_pinned' ||
                 payload.event === 'chat.message_unpinned' || payload.event === 'message_unpinned') {
        this.handleMessagePinnedEvent(payload.data);
      } else if (payload.event === 'chat.conversation.removed') {
        const cid = payload.data?.conversation_id;
        if (cid !== undefined && cid !== null) this.handleConversationRemoved(String(cid));
      } else if (payload.event === 'chat.conversation.updated') {
        const cid = payload.data?.conversation_id;
        if (cid !== undefined && cid !== null) void this.handleConversationUpdated(String(cid));
      } else if (payload.event === 'chat.message_delivered' || payload.event === 'message_delivered') {
        this.handleMessageDelivered(payload.data);
      } else if (payload.event === 'chat.read_receipt') {
        this.handleReadReceipt(payload.data);
      } else if (payload.event === 'chat.typing') {
        this.typingUser$.next(payload.data);
      } else if (payload.event === 'chat.presence') {
        const { user_id, status, last_seen_at } = payload.data || {};
        if (user_id !== undefined && user_id !== null) {
          const current = new Set(this.onlineUsers());
          const idNum = Number(user_id);
          if (status === 'online') {
            current.add(idNum);
          } else if (status === 'offline') {
            current.delete(idNum);
            if (last_seen_at) {
              this.setLastSeen(idNum, last_seen_at);
            }
          }
          this.onlineUsers.set(current);
        }
      } else if (payload.event === 'chat.online_users') {
        const userIds: any[] = payload.data?.user_ids || [];
        const set = new Set<number>(userIds.map(id => Number(id)).filter(id => !isNaN(id)));
        this.onlineUsers.set(set);
      }
    } catch (e) {
      console.debug('[ChatSocket] handler error', e);
    }
  }

  /** پیام‌های سوکت کامنت‌ها؛ پس از احراز، اشتراک همهٔ روم‌های فعال کامنت دوباره فرستاده می‌شود */
  private handleCommentPayload(payload: any): void {
    try {
      if (payload?.type === 'authenticated') {
        for (const sub of this.activeCommentSubscriptions) {
          const [modelName, objectId] = sub.split(':');
          if (modelName && objectId) {
            this.commentSocket.send({ type: 'subscribe_comments', content_type: modelName, model: modelName, object_id: objectId });
          }
        }
        return;
      }
      if (payload.event === 'comment.new') {
        this.incomingComment$.next(payload.data);
      } else if (payload.event === 'comment.mention') {
        this.playNotificationSound();
        this.showBrowserNotification('شما منشن شدید!', payload.data.text || '');
      }
    } catch (e) {
      console.debug('[CommentSocket] handler error', e);
    }
  }

  /**
   * قطع عمدی اتصال: هیچ اتصال دوباره‌ای زمان‌بندی نمی‌شود
   */
  public disconnect(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    this.chatSocket.close();
    this.commentSocket.close();
    this.chatAuthenticatedOnce = false;
    this.onlineUsers.set(new Set());
  }

  /**
   * خروج از حساب: بستن هر دو سوکت بدون اتصال دوباره، پاک کردن زمان‌سنج‌ها و همهٔ حالت حافظهٔ کاربر قبلی.
   * هرگز خطا پرتاب نمی‌کند.
   */
  public resetForLogout(): void {
    try { this.disconnect(); } catch {}
    try { this.resetInMemoryState(true, true); } catch {}
  }

  /**
   * خروج اجباری (مثلاً رد شدن رفرش توکن): سوکت‌ها بسته و حالت گرفته‌شده از سرور پاک می‌شود،
   * ولی پیام‌ها و فایل‌های ارسال‌نشدهٔ کاربر نگه داشته می‌شوند تا پس از ورود دوبارهٔ همان کاربر قابل ارسال باشند.
   * اگر کاربر دیگری وارد شود، guardOutgoingOwner آن‌ها را پاک می‌کند. هرگز خطا پرتاب نمی‌کند.
   */
  public resetForForcedLogout(): void {
    try { this.disconnect(); } catch {}
    try { this.resetInMemoryState(true, false); } catch {}
  }

  private resetInMemoryState(closeDrawer: boolean, dropOutgoing: boolean): void {
    for (const t of this.markReadDebounceTimers.values()) {
      try { clearTimeout(t); } catch {}
    }
    this.markReadDebounceTimers.clear();
    this.connectedUserId = null;
    this.currentWarehouseId = undefined;
    this.chatAuthenticatedOnce = false;
    this.conversations$.next([]);
    this.activeConversation$.next(null);
    this.activeMessages$.next([]);
    this.onlineUsers.set(new Set());
    this.totalUnreadCount.set(0);
    this.totalUnreadCount$.next(0);
    this.hasNewIncomingPulse.set(false);
    this.processedIncomingMessageIds.clear();
    this.playedMessageIds.clear();
    this.activeCommentSubscriptions.clear();
    // پیام‌ها و فایل‌های ارسال‌نشده متعلق به کاربر قبلی‌اند و نباید به کاربر بعدی روی همین دستگاه برسند
    // ردیف‌های صندوق خروجی در IndexedDB می‌مانند (فقط به همان کاربر نشان داده می‌شوند)؛ پاک کردنشان فقط با discardOutboxForLogout
    if (dropOutgoing) {
      this.clearOutgoingFiles();
      this.outgoingMessages.clear();
      this.outgoingOwnerId = null;
      this.forgetOutboxMemory();
    }
    if (closeDrawer) {
      this.isChatDrawerOpen.set(false);
    }
  }

  /** ping و مهلت pong را ReliableSocket می‌گرداند؛ این زمان‌سنج فقط دسترسی کاربر بسته‌شده را هر ۵ دقیقه می‌پرسد */
  private startHeartbeat(): void {
    if (this.pingInterval) clearInterval(this.pingInterval);
    this.pingInterval = setInterval(() => {
      if (!this.chatAllowed() && ++this.blockedHeartbeats % BLOCKED_ACCESS_CHECK_BEATS === 0) void this.refreshChatAccess();
    }, SOCKET_PING_INTERVAL_MS);
  }

  // ─── عملیات پیام‌رسان (Chat API) ───
  public async loadConversations(warehouseId?: number): Promise<void> {
    if (!this.isChatAvailable()) return;
    let token: string | null = null;
    try {
      token = (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('wh_access_token')) ||
              (typeof localStorage !== 'undefined' && localStorage.getItem('wh_access_token')) || null;
    } catch {}
    if (!token) return;

    let params = new HttpParams();
    if (warehouseId) params = params.set('warehouse_id', warehouseId.toString());

    const uid = this.getCurrentUserId();
    const loadSeq = ++this.conversationsLoadSeq;
    // فهرست خالی: اول نسخهٔ محلی نشان داده می‌شود (بدون تأخیر در درخواست)؛ پاسخ سرور جای آن را می‌گیرد
    if (uid !== null && this.conversations$.value.length === 0) void this.paintConversationsFromStore(uid, loadSeq);

    try {
      const res: any = await firstValueFrom(
        this.http.get<any>('/api/communications/conversations/', {
          params,
          context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
        })
      );
      const convs: Conversation[] = Array.isArray(res) ? res : (res?.results || []);
      const myId = this.getCurrentUserId();
      for (const c of convs) {
        if (c.conv_type === 'direct') {
          const other = c.participants_details?.find(p => p.id !== myId);
          const lastSeen = c.other_user_last_seen_at || c.last_seen_at || other?.last_seen_at;
          if (other?.id && lastSeen) {
            this.setLastSeen(other.id, lastSeen);
          }
        }
      }
      this.conversationsServerSeq = Math.max(this.conversationsServerSeq, loadSeq);
      this.conversations$.next(convs);

      const totalUnread = convs.reduce((acc, curr) => acc + (curr.unread_count || 0), 0);
      this.totalUnreadCount.set(totalUnread);
      this.totalUnreadCount$.next(totalUnread);
      this.chatStoreWrite(u => putChatConversations(u, convs as any[]), uid);
    } catch (err) {
      // خطا، آفلاین، 5xx یا 520–530: آنچه نشان داده شده (از جمله نسخهٔ محلی) می‌ماند و چیزی پاک نمی‌شود
      console.debug('[CommunicationService] Failed to load conversations', err);
    }
  }

  /**
   * نوشتن در انبار محلی چت (فقط برای همان کاربر)؛ همیشه بی‌خطر: خطای IndexedDB فقط ثبت می‌شود و مسیر سرور
   * و رابط کاربری را نمی‌بندد.
   */
  private chatStoreWrite(write: (uid: number) => Promise<unknown>, uid: number | null = this.getCurrentUserId()): void {
    if (uid === null || this.getCurrentUserId() !== uid) return;
    try {
      void write(uid).catch(e => console.debug('[CommunicationService] Chat local store write failed', e));
    } catch (e) {
      console.debug('[CommunicationService] Chat local store write failed', e);
    }
  }

  /** نقاشی اول فهرست گفتگوها و شمار خوانده‌نشده از نسخهٔ محلی، فقط اگر هنوز پاسخی از سرور نرسیده باشد */
  private async paintConversationsFromStore(uid: number, loadSeq: number): Promise<void> {
    try {
      const stored = (await listChatConversations(uid)) as unknown as Conversation[];
      if (!stored.length) return;
      if (this.getCurrentUserId() !== uid || this.conversationsServerSeq >= loadSeq) return;
      if (this.conversations$.value.length) return;
      this.conversations$.next(stored);
      this.recomputeUnread(stored);
    } catch (e) {
      console.debug('[CommunicationService] Chat local conversations read failed', e);
    }
  }

  public async createConversation(payload: { conv_type: string; warehouse?: number; target_user_id?: number; title?: string }): Promise<Conversation> {
    return await firstValueFrom(
      this.http.post<Conversation>('/api/communications/conversations/', payload, {
        context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
      })
    );
  }

  private chatCtx(): HttpContext {
    return new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true);
  }

  private recomputeUnread(convs: Conversation[]): void {
    const total = convs.reduce((acc, c) => acc + (c.unread_count || 0), 0);
    this.totalUnreadCount.set(total);
    this.totalUnreadCount$.next(total);
  }

  /** گفتگو را از فهرست برمی‌دارد و اگر باز بود می‌بندد؛ پیام‌های در صف ارسال حفظ می‌شوند */
  private removeConversationFromState(conversationId: string): void {
    // فقط با نشانهٔ صریح سرور صدا زده می‌شود (حذف/ترک گفتگو یا 403/404 همان گفتگو)؛ پیش‌نویس و صندوق خروجی می‌مانند
    this.chatStoreWrite(u => deleteChatConversationLocal(u, conversationId));
    const convs = this.conversations$.value.filter(c => String(c.id) !== conversationId);
    this.conversations$.next(convs);
    this.recomputeUnread(convs);
    const active = this.activeConversation$.value;
    if (active && String(active.id) === conversationId) {
      this.leaveConversation(active.id);
      this.activeConversation$.next(null);
      this.activeMessages$.next([]);
    }
  }

  private mergeConversationIntoState(conv: Conversation): void {
    const id = String(conv.id);
    const list = this.conversations$.value;
    const exists = list.some(c => String(c.id) === id);
    const convs = exists
      ? list.map(c => (String(c.id) === id ? { ...c, ...conv } : c))
      : [conv, ...list];
    this.conversations$.next(convs);
    this.recomputeUnread(convs);
    const merged = convs.find(c => String(c.id) === id);
    if (merged) this.chatStoreWrite(u => putChatConversations(u, [merged]));
    const active = this.activeConversation$.value;
    if (active && String(active.id) === id) {
      this.activeConversation$.next({ ...active, ...conv });
    }
  }

  private handleConversationRemoved(conversationId: string): void {
    this.removeConversationFromState(conversationId);
    this.membershipEvents$.next({ type: 'removed', conversationId });
  }

  private async handleConversationUpdated(conversationId: string): Promise<void> {
    try {
      const conv = await firstValueFrom(
        this.http.get<Conversation>(`/api/communications/conversations/${conversationId}/`, { context: this.chatCtx() })
      );
      this.mergeConversationIntoState(conv);
      this.membershipEvents$.next({ type: 'updated', conversationId });
    } catch (err: any) {
      if (err?.status === 403 || err?.status === 404) {
        this.handleConversationRemoved(conversationId);
      } else {
        console.debug('[CommunicationService] Failed to refetch conversation', err);
      }
    }
  }

  // ─── گروه‌ها ───
  public async getCapabilities(): Promise<ChatCapabilities> {
    return await firstValueFrom(
      this.http.get<ChatCapabilities>('/api/communications/capabilities/', { context: this.chatCtx() })
    );
  }

  public async createGroup(title: string, memberIds: number[]): Promise<Conversation> {
    const conv = await firstValueFrom(
      this.http.post<Conversation>('/api/communications/conversations/',
        { conv_type: 'group', title, member_ids: memberIds }, { context: this.chatCtx() })
    );
    this.mergeConversationIntoState(conv);
    return conv;
  }

  public async getMembers(conversationId: string): Promise<ConversationMember[]> {
    return await firstValueFrom(
      this.http.get<ConversationMember[]>(`/api/communications/conversations/${conversationId}/members/`, { context: this.chatCtx() })
    );
  }

  public async addMembers(conversationId: string, userIds: number[]): Promise<{ added: any[] }> {
    const res = await firstValueFrom(
      this.http.post<{ added: any[] }>(`/api/communications/conversations/${conversationId}/members/`,
        { user_ids: userIds }, { context: this.chatCtx() })
    );
    void this.handleConversationUpdated(String(conversationId));
    return res;
  }

  public async removeMember(conversationId: string, userId: number): Promise<void> {
    await firstValueFrom(
      this.http.delete<void>(`/api/communications/conversations/${conversationId}/members/${userId}/`, { context: this.chatCtx() })
    );
  }

  public async setMemberRole(conversationId: string, userId: number, role: 'admin' | 'member'): Promise<any> {
    return await firstValueFrom(
      this.http.patch<any>(`/api/communications/conversations/${conversationId}/members/${userId}/`,
        { role }, { context: this.chatCtx() })
    );
  }

  public async leaveGroup(conversationId: string): Promise<{ status: string; conversation_id: string; new_owner_id: number | null }> {
    const res = await firstValueFrom(
      this.http.post<{ status: string; conversation_id: string; new_owner_id: number | null }>(
        `/api/communications/conversations/${conversationId}/leave/`, {}, { context: this.chatCtx() })
    );
    this.removeConversationFromState(String(conversationId));
    return res;
  }

  public async renameGroup(conversationId: string, title: string): Promise<Conversation> {
    const conv = await firstValueFrom(
      this.http.patch<Conversation>(`/api/communications/conversations/${conversationId}/`, { title }, { context: this.chatCtx() })
    );
    this.mergeConversationIntoState({ ...conv, id: conv?.id ?? conversationId, title: conv?.title ?? title } as Conversation);
    return conv;
  }

  public async muteConversation(conversationId: string, muted: boolean): Promise<any> {
    const res = await firstValueFrom(
      this.http.post<any>(`/api/communications/conversations/${conversationId}/mute/`, { muted }, { context: this.chatCtx() })
    );
    const existing = this.conversations$.value.find(c => String(c.id) === String(conversationId));
    if (existing) this.mergeConversationIntoState({ ...existing, is_muted: muted } as Conversation);
    return res;
  }

  public leaveConversation(conversationId: string): void {
    if (conversationId) this.chatSocket.send({
        type: 'leave_conversation',
        conversation_id: conversationId
      });
  }

  public closeActiveConversation(): void {
    const active = this.activeConversation$.value;
    if (active) {
      this.leaveConversation(active.id);
      this.activeConversation$.next(null);
    }
  }

  /** باز/بسته کردن کشوی چت از هدر یا نوار تب‌های پایین؛ با باز شدن، گفت‌وگوی باز خوانده می‌شود */
  public toggleChatDrawer(): void {
    const nextState = !this.isChatDrawerOpen();
    this.isChatDrawerOpen.set(nextState);
    if (nextState) {
      this.hasNewIncomingPulse.set(false);
      const active = this.activeConversation$.value;
      if (active) {
        this.markAsRead(active.id);
      }
    } else {
      this.closeActiveConversation();
    }
  }

  public async openConversation(conv: Conversation): Promise<void> {
    const prev = this.activeConversation$.value;
    if (prev && String(prev.id) !== String(conv.id)) {
      this.leaveConversation(prev.id);
    }
    this.activeConversation$.next(conv);
    this.loadMessages(conv.id);
    this.markAsRead(conv.id);

    this.chatSocket.send({
        type: 'join_conversation',
        conversation_id: conv.id
      });
  }

  public async loadMessages(conversationId: string): Promise<void> {
    const seq = ++this.loadMessagesSeq;
    const uid = this.getCurrentUserId();
    // نقاشی اول از نسخهٔ محلی (ناهمگام، بدون تأخیر در درخواست)؛ پاسخ سرور جای آن را می‌گیرد
    if (uid !== null) void this.paintMessagesFromStore(uid, conversationId, seq);
    try {
      const params = new HttpParams()
        .set('conversation_id', conversationId)
        .set('limit', String(CHAT_MESSAGES_PAGE));

      const res: any = await firstValueFrom(
        this.http.get<any>('/api/communications/messages/', {
          params,
          context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
        })
      );
      const rawMessages: ChatMessage[] = res.results || res || [];
      const currentUserId = this.getCurrentUserId();
      const messages = rawMessages.map(m => ({
        ...m,
        is_me: currentUserId !== null ? Number(m.sender) === currentUserId : !!m.is_me
      }));
      // پاسخ سرور (حتی اگر دیگر نمایش داده نشود) در نسخهٔ محلی همان کاربر نوشته می‌شود
      this.chatStoreWrite(u => putChatMessages(u, conversationId, messages, { latestPageLimit: CHAT_MESSAGES_PAGE }), uid);
      // پاسخ کهنه (درخواست جدیدتری فرستاده شده، یا گفتگوی دیگری باز است) نادیده گرفته می‌شود
      if (seq !== this.loadMessagesSeq) return;
      const active = this.activeConversation$.value;
      if (active && String(active.id) !== String(conversationId)) return;
      this.messagesServerSeq = seq;
      // ادغام، نه جایگزینی: پیام‌های «در انتظار»/«ناموفق» محلی و پیام‌های تازه‌تر از این پاسخ حفظ می‌شوند
      this.activeMessages$.next(this.mergeWithLocalOutgoing(conversationId, messages.reverse()));
    } catch (err: any) {
      // فقط 403/404 همین گفتگو نسخهٔ محلی آن را پاک می‌کند؛ خطا، آفلاین، 5xx و 520–530 هیچ چیز را پاک نمی‌کنند
      if (err?.status === 403 || err?.status === 404) {
        this.chatStoreWrite(u => deleteChatConversationLocal(u, conversationId), uid);
      }
      console.debug('[CommunicationService] Failed to load messages', err);
    }
  }

  /** نقاشی اول پیام‌های گفتگو از نسخهٔ محلی، فقط اگر هنوز پیام سروری از همین گفتگو روی صفحه نیست */
  private async paintMessagesFromStore(uid: number, conversationId: string, seq: number): Promise<void> {
    try {
      const stored = (await listChatMessages(uid, conversationId)) as unknown as ChatMessage[];
      if (!stored.length) return;
      if (seq !== this.loadMessagesSeq || this.messagesServerSeq === seq || this.getCurrentUserId() !== uid) return;
      const active = this.activeConversation$.value;
      if (active && String(active.id) !== String(conversationId)) return;
      const shown = this.activeMessages$.value.some(m =>
        String(m.conversation) === String(conversationId) && !this.isLocalOutgoing(m) && !String(m.id).startsWith('temp-'));
      if (shown) return;
      this.activeMessages$.next(this.mergeWithLocalOutgoing(conversationId, stored, true));
    } catch (e) {
      console.debug('[CommunicationService] Chat local messages read failed', e);
    }
  }

  private isLocalOutgoing(m: ChatMessage): boolean {
    return m.delivery_status === 'pending' || m.delivery_status === 'failed';
  }

  /**
   * ادغام فهرست سرور (به ترتیب زمانی) با پیام‌های ارسالی محلی که هنوز «در انتظار» یا «ناموفق»اند.
   * - اگر پیام محلی روی سرور هست (با client_temp_id) ولی فایلش هنوز آپلود نشده، نسخهٔ سرور با وضعیت محلی نشان داده می‌شود.
   * - اگر پیام محلی روی سرور هست و فایلی در انتظار ندارد، سرور آن را پذیرفته و نسخهٔ سرور جایگزین می‌شود.
   * - بقیهٔ پیام‌های محلی بعد از پیام‌های سرور می‌آیند.
   */
  private mergeWithLocalOutgoing(conversationId: string, serverMessages: ChatMessage[], fromStore = false): ChatMessage[] {
    this.guardOutgoingOwner();
    const local = new Map<string, ChatMessage>();
    for (const m of this.outgoingMessages.values()) {
      if (String(m.conversation) === String(conversationId) && m.client_temp_id) local.set(m.client_temp_id, m);
    }
    for (const m of this.activeMessages$.value) {
      if (String(m.conversation) === String(conversationId) && m.client_temp_id && this.isLocalOutgoing(m) && !local.has(m.client_temp_id)) {
        local.set(m.client_temp_id, m);
      }
    }

    const result: ChatMessage[] = [];
    const seenIds = new Set<string>();
    for (const s of serverMessages) {
      const sid = String(s.id);
      if (seenIds.has(sid)) continue;
      seenIds.add(sid);
      const tid = s.client_temp_id;
      const l = tid ? local.get(tid) : undefined;
      if (tid && l) {
        // نسخهٔ محلی ذخیره‌شده پذیرش سرور را تأیید نمی‌کند: پیام صندوق خروجی همان‌طور می‌ماند و هرگز پاک نمی‌شود
        if (fromStore) continue;
        local.delete(tid);
        if (this.pendingFiles.has(tid)) {
          result.push({ ...s, client_temp_id: tid, is_me: true, is_pending: l.is_pending, delivery_status: l.delivery_status });
          continue;
        }
        this.outgoingMessages.delete(tid);
        // سرور پیام را پذیرفته و فایلی در انتظار ندارد
        this.outboxDelete(tid);
      }
      result.push(s);
    }

    // پیام‌هایی که همین حالا روی صفحه‌اند و تازه‌تر از جدیدترین پیام این پاسخ‌اند (مثلاً پیامی که در حین درخواست
    // ارسال شد یا زنده رسید) حفظ می‌شوند تا پاسخ دیرتر رسیده آن‌ها را حذف نکند
    const serverTempIds = new Set(serverMessages.map(s => s.client_temp_id).filter((t): t is string => !!t));
    const newestServerTime = serverMessages.reduce((acc, s) => {
      const t = Date.parse(s.created_at);
      return isNaN(t) ? acc : Math.max(acc, t);
    }, -Infinity);
    for (const m of this.activeMessages$.value) {
      if (String(m.conversation) !== String(conversationId) || this.isLocalOutgoing(m)) continue;
      if (seenIds.has(String(m.id)) || (m.client_temp_id && serverTempIds.has(m.client_temp_id))) continue;
      if (String(m.id).startsWith('temp-')) continue;
      const t = Date.parse(m.created_at);
      if (!isNaN(t) && t > newestServerTime) {
        seenIds.add(String(m.id));
        result.push(m);
      }
    }

    for (const l of local.values()) {
      result.push(l);
    }
    return result;
  }

  /**
   * پیام‌ها و فایل‌های ارسال‌نشده فقط به کاربری تعلق دارند که آن‌ها را نوشته است؛
   * اگر کاربر دیگری روی همین دستگاه وارد شده باشد، پاک می‌شوند (حریم خصوصی دستگاه مشترک).
   */
  private guardOutgoingOwner(): void {
    const uid = this.getCurrentUserId();
    if (this.outgoingOwnerId !== null && uid !== null && uid !== this.outgoingOwnerId) {
      this.clearOutgoingFiles();
      this.outgoingMessages.clear();
      this.outgoingOwnerId = null;
      this.forgetOutboxMemory();
    }
  }

  private forgetOutboxMemory(): void {
    this.outboxRows.clear();
    this.outboxAutoRetry.clear();
    this.restoredOutboxIds.clear();
    this.outboxRestore = null;
  }

  /** اجرای نوشتن‌های صندوق خروجی به ترتیب؛ خطای IndexedDB فقط گزارش می‌شود و ارسال را نمی‌شکند */
  private queueOutbox(op: () => Promise<unknown>): Promise<void> {
    this.outboxChain = this.outboxChain.then(op).then(() => undefined, (e) => {
      console.warn('[CommunicationService] Chat outbox write failed', e);
    });
    return this.outboxChain;
  }

  /** نسخهٔ قابل ذخیرهٔ حباب (بدون پیشرفت آپلود) */
  private outboxSnapshot(m: ChatMessage): Record<string, unknown> {
    const { upload_progress, upload_index, ...rest } = m;
    return { ...rest };
  }

  /**
   * نوشتن حالت فعلی پیام ارسالی در صندوق خروجی. فقط وقتی پیام هنوز در حافظه هست نوشته می‌شود؛
   * پاک کردن ردیف هرگز از نبودن در حافظه نتیجه گرفته نمی‌شود (فقط outboxDelete).
   */
  private outboxSync(tempId: string): Promise<void> {
    const msg = this.outgoingMessages.get(tempId);
    const userId = this.outgoingOwnerId;
    if (!msg || userId === null || !this.isLocalOutgoing(msg)) return this.outboxChain;
    const autoRetry = this.outboxAutoRetry.get(tempId) ?? true;
    const uploadedCount = this.uploadedCounts.get(tempId) ?? 0;
    const snapshot = this.outboxSnapshot(msg);
    const row: ChatOutboxRow = {
      tempId, userId, conversation: String(msg.conversation), message: snapshot,
      files: toOutboxFiles(this.pendingFiles.get(tempId) || []),
      uploadedCount, autoRetry, createdAt: msg.created_at || new Date().toISOString(),
      fileUploads: this.fileUploadsSnapshot(tempId)
    };
    const put = async () => {
      try {
        await putChatOutbox(row);
      } catch (e) {
        // نوشتن نشد (مثلاً فضای دستگاه پر است): دفعهٔ بعد دوباره کامل نوشته می‌شود
        this.outboxRows.delete(tempId);
        throw e;
      }
    };
    if (this.outboxRows.has(tempId)) {
      return this.queueOutbox(async () => {
        const n = await updateChatOutbox(tempId, { message: snapshot, uploadedCount, autoRetry, fileUploads: this.fileUploadsSnapshot(tempId) });
        // ردیف نیست (نوشتن قبلی شکست خورده بود) ولی پیام هنوز ارسال نشده: دوباره کامل نوشته می‌شود
        if (!n && this.outgoingMessages.has(tempId)) await put();
      });
    }
    this.outboxRows.add(tempId);
    return this.queueOutbox(put);
  }

  /** پاک کردن ردیف صندوق خروجی؛ فقط پس از پذیرش سرور یا کنار گذاشتن عمدی کاربر */
  private outboxDelete(tempId: string): void {
    this.outboxRows.delete(tempId);
    this.outboxAutoRetry.delete(tempId);
    this.restoredOutboxIds.delete(tempId);
    void this.queueOutbox(() => deleteChatOutbox(tempId));
  }

  /** بازیابی پیام‌ها و فایل‌های ارسال‌نشدهٔ کاربر فعلی پس از بارگذاری دوبارهٔ برنامه (فقط ردیف‌های همین کاربر) */
  private restoreOutbox(): Promise<void> {
    const uid = this.getCurrentUserId();
    if (uid === null) return Promise.resolve();
    this.guardOutgoingOwner();
    if (this.outboxRestore && this.outboxRestore.userId === uid) return this.outboxRestore.done;
    const done = (async () => {
      let rows: ChatOutboxRow[] = [];
      try {
        rows = await listChatOutbox(uid);
      } catch (e) {
        console.warn('[CommunicationService] Chat outbox read failed', e);
        return;
      }
      if (this.getCurrentUserId() !== uid) return;
      for (const row of rows) {
        if (this.outgoingMessages.has(row.tempId) || this.outboxRows.has(row.tempId)) continue;
        const files = fromOutboxFiles(row.files);
        const base = row.message as unknown as ChatMessage;
        const msg: ChatMessage = {
          ...base, client_temp_id: row.tempId, conversation: row.conversation, is_me: true,
          is_pending: base.delivery_status !== 'failed', delivery_status: base.delivery_status === 'failed' ? 'failed' : 'pending',
          upload_progress: undefined, upload_index: undefined
        };
        this.outgoingOwnerId = uid;
        this.outboxRows.add(row.tempId);
        this.restoredOutboxIds.add(row.tempId);
        this.outboxAutoRetry.set(row.tempId, row.autoRetry !== false);
        if (files.length) {
          this.pendingFiles.set(row.tempId, files);
          this.uploadedCounts.set(row.tempId, row.uploadedCount || 0);
          // بارگذاری تکه‌ای نیمه‌کاره از همان شناسه و همان بایت ادامه می‌یابد
          if (Array.isArray(row.fileUploads)) this.fileUploads.set(row.tempId, row.fileUploads.map(u => ({ ...(u || {}) })));
        }
        this.outgoingMessages.set(row.tempId, msg);
        const active = this.activeConversation$.value;
        if (active && String(active.id) === row.conversation
          && !this.activeMessages$.value.some(m => m.client_temp_id === row.tempId)) {
          this.activeMessages$.next([...this.activeMessages$.value, msg]);
        }
      }
    })();
    this.outboxRestore = { userId: uid, done };
    return done;
  }

  /**
   * ارسال پیام‌های صندوق خروجی به ترتیب ساخت، از همان فایلی که ماند (uploadedCount).
   * پیام ردشدهٔ قطعی سرور یا لغوشده به دست کاربر خودکار فرستاده نمی‌شود (کاربر «تلاش مجدد» یا حذف را می‌زند).
   */
  public async flushOutbox(): Promise<void> {
    if (this.outboxFlushing) {
      this.outboxFlushAgain = true;
      return;
    }
    // کاربر بسته‌شده: صف دست نمی‌خورد تا پس از باز شدن دوباره خودکار فرستاده شود
    if (!this.chatAllowed()) return;
    this.outboxFlushing = true;
    try {
      await this.restoreOutbox();
      const uid = this.getCurrentUserId();
      const queue = [...this.outgoingMessages.values()]
        .filter(m => !!m.client_temp_id && this.isLocalOutgoing(m) && this.outboxAutoRetry.get(m.client_temp_id) !== false)
        .sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
      for (const m of queue) {
        if (this.getCurrentUserId() !== uid) return;
        const tid = m.client_temp_id as string;
        if (!this.outgoingMessages.has(tid) || this.retrying.has(tid)) continue;
        await this.retryMessage(tid);
        // اگر سرور باز هم در دسترس نبود، بقیه همان‌جا در صف می‌مانند تا اتصال بعدی
        if (this.outgoingMessages.get(tid)?.waiting_network) return;
      }
    } finally {
      this.outboxFlushing = false;
      if (this.outboxFlushAgain) {
        this.outboxFlushAgain = false;
        void this.flushOutbox();
      }
    }
  }

  /** تعداد پیام‌های ارسال‌نشدهٔ کاربر فعلی در این دستگاه (برای هشدار خروج) */
  public async unsentOutboxCount(): Promise<number> {
    const uid = this.getCurrentUserId();
    if (uid === null) return 0;
    try {
      const stored = await countChatOutbox(uid);
      return Math.max(stored, [...this.outgoingMessages.values()].filter(m => this.isLocalOutgoing(m)).length);
    } catch {
      return [...this.outgoingMessages.values()].filter(m => this.isLocalOutgoing(m)).length;
    }
  }

  /** پاک کردن پیام‌های ارسال‌نشدهٔ کاربر فعلی؛ فقط پس از تأیید صریح خروج در رابط کاربری */
  public async discardOutboxForLogout(): Promise<void> {
    this.openReminders.set([]);
    const uid = this.getCurrentUserId();
    if (uid === null) return;
    this.clearOutgoingFiles();
    this.outgoingMessages.clear();
    this.outgoingOwnerId = null;
    this.forgetOutboxMemory();
    await this.queueOutbox(() => deleteChatOutboxForUser(uid));
    // همراه صندوق خروجی و پس از همان تأیید: نسخهٔ محلی گفتگوها، پیام‌ها و پیش‌نویس‌های همین کاربر
    try {
      await deleteChatLocalForUser(uid);
    } catch (e) {
      console.debug('[CommunicationService] Chat local store clear failed', e);
    }
  }

  /**
   * حذف عمدی یک پیام ارسال‌نشده توسط خود کاربر (پس از تأیید او): متن و فایل محلی آن کنار گذاشته می‌شود
   */
  public discardOutgoing(tempId: string): void {
    const msg = this.activeMessages$.value.find(m => m.client_temp_id === tempId || m.id === tempId)
      || this.outgoingMessages.get(tempId);
    if (!msg || !this.isLocalOutgoing(msg)) return;
    const tid = msg.client_temp_id || tempId;
    this.uploadAborts.get(tid)?.();
    this.forgetFiles(tid);
    this.outgoingMessages.delete(tid);
    this.outboxDelete(tid);
    this.activeMessages$.next(this.activeMessages$.value.filter(m => m.client_temp_id !== tid && m.id !== tid));
  }

  /** لغو آپلود در حال اجرای یک پیام؛ پیام «ناموفق» می‌ماند و فایل‌هایش برای تلاش مجدد نگه داشته می‌شوند */
  public cancelUpload(tempId: string): void {
    this.uploadAborts.get(tempId)?.();
  }

  private forgetFiles(tempId: string): void {
    this.pendingFiles.delete(tempId);
    this.uploadedCounts.delete(tempId);
    this.uploadAborts.delete(tempId);
    this.fileUploads.delete(tempId);
  }

  /** نگه داشتن پیش‌نویس گفتگو (فایل‌ها و متن)؛ پیش‌نویس خالی، پیش‌نویس قبلی را پاک می‌کند */
  public stashComposerDraft(conversationId: string, files: File[], text: string): void {
    if (!conversationId) return;
    if (files.length || text.trim()) this.composerDrafts.set(conversationId, { files: [...files], text });
    else this.composerDrafts.delete(conversationId);
  }

  /**
   * گام ۱۱-ب: فایل‌های نوار نوشتن هر گفتگو روی دستگاه هم می‌مانند تا با بارگذاری دوبارهٔ برنامه گم نشوند.
   * نوشتن‌ها به ترتیب اجرا می‌شوند (فهرست خالی پس از ارسال، بعد از نوشتن قبلی می‌رسد). خطای IndexedDB فقط گزارش می‌شود.
   */
  public saveComposerFiles(conversationId: string, files: File[]): Promise<void> {
    const uid = this.getCurrentUserId();
    if (!conversationId || uid === null) return this.draftFilesChain;
    const rows = toOutboxFiles(files);
    this.draftFilesChain = this.draftFilesChain
      .then(() => putChatDraftFiles(uid, conversationId, rows))
      .catch(e => console.warn('[CommunicationService] Chat draft files write failed', e));
    return this.draftFilesChain;
  }

  /** فایل‌های پیش‌نویس ماندگار یک گفتگو (پس از بارگذاری دوباره، وقتی نسخهٔ حافظه نیست) */
  public async loadComposerFiles(conversationId: string): Promise<File[]> {
    const uid = this.getCurrentUserId();
    if (!conversationId || uid === null) return [];
    await this.draftFilesChain;
    try {
      return fromOutboxFiles(await getChatDraftFiles(uid, conversationId));
    } catch (e) {
      console.warn('[CommunicationService] Chat draft files read failed', e);
      return [];
    }
  }

  /** برداشتن پیش‌نویس گفتگو (یک بار؛ بعد از برداشتن در سرویس نمی‌ماند) */
  public takeComposerDraft(conversationId: string): { files: File[]; text: string } | null {
    const d = this.composerDrafts.get(conversationId) || null;
    this.composerDrafts.delete(conversationId);
    return d;
  }

  private clearOutgoingFiles(): void {
    this.uploadAborts.forEach(abort => abort());
    this.pendingFiles.clear();
    this.composerDrafts.clear();
    this.retrying.clear();
    this.uploadedCounts.clear();
    this.uploadAborts.clear();
    this.fileUploads.clear();
  }

  /** متن خطای سرور برای رد قطعی (4xx به‌جز 401/408/429)؛ برای خطای موقت null */
  private permanentRejectionText(err: any): string | null {
    const status = typeof err?.status === 'number' ? err.status : 0;
    const isClientError = status >= 400 && status <= 499;
    if (!isClientError || isServerUnreachable(status) || status === 401 || status === 408 || status === 429) return null;
    const body = err?.error;
    let text = '';
    if (typeof body === 'string') {
      text = body;
    } else if (body && typeof body === 'object') {
      const first = body.detail ?? body.error ?? body.message ?? Object.values(body)[0];
      text = Array.isArray(first) ? String(first[0] ?? '') : (typeof first === 'string' ? first : '');
    }
    text = (text || '').trim();
    if (!text || text.length > 200 || /<[a-z!]/i.test(text)) {
      text = 'سرور این پیام را نپذیرفت.';
    }
    return text;
  }

  /**
   * تغییر وضعیت یک پیام ارسالی در فهرست نمایش و در نگه‌دارندهٔ پیام‌های ارسال‌نشده
   */
  private applyOutgoingUpdate(tempId: string, next: (m: ChatMessage) => ChatMessage): void {
    const stored = this.outgoingMessages.get(tempId);
    let latest: ChatMessage | null = stored ? next(stored) : null;
    let changed = false;
    const updated = this.activeMessages$.value.map(m => {
      if (m.client_temp_id === tempId || m.id === tempId) {
        changed = true;
        const n = next(m);
        if (!latest) latest = n;
        return n;
      }
      return m;
    });
    if (changed) this.activeMessages$.next(updated);
    const finalMsg = latest as ChatMessage | null;
    if (finalMsg) {
      if (this.isLocalOutgoing(finalMsg)) {
        this.outgoingMessages.set(tempId, { ...finalMsg, client_temp_id: tempId });
      } else {
        this.outgoingMessages.delete(tempId);
      }
    }
  }

  /**
   * پس از اتصال دوباره: پیام‌های جاافتادهٔ گفتگوی فعال با since_id گرفته و بدون تکرار ادغام می‌شوند؛ فهرست گفتگوها هم تازه می‌شود
   */
  private async syncMissedMessages(): Promise<void> {
    const active = this.activeConversation$.value;
    const conversationId = active ? String(active.id) : '';
    if (conversationId && !conversationId.startsWith('draft_')) {
      const lastServer = [...this.activeMessages$.value].reverse().find(m =>
        String(m.conversation) === conversationId && !this.isLocalOutgoing(m) && m.id && !String(m.id).startsWith('temp-')
      );
      if (!lastServer) {
        await this.loadMessages(conversationId);
      } else {
        try {
          const params = new HttpParams()
            .set('conversation_id', conversationId)
            .set('since_id', String(lastServer.id))
            .set('limit', '100');
          const res: any = await firstValueFrom(
            this.http.get<any>('/api/communications/messages/', {
              params,
              context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
            })
          );
          const raw: ChatMessage[] = res?.results || res || [];
          // بیش از یک صفحه پیام جامانده: سرور تازه‌ترین‌ها را می‌دهد و ادغام، شکافی میان پیام‌ها می‌گذاشت؛
          // پس آخرین پیام‌ها کامل دوباره گرفته می‌شوند (قدیمی‌ترها با پیمایش به بالا)
          if (res?.next || raw.length >= 100) {
            await this.loadMessages(conversationId);
            await this.loadConversations(this.currentWarehouseId);
            return;
          }
          const currentUserId = this.getCurrentUserId();
          const newer = raw.map(m => ({
            ...m,
            is_me: currentUserId !== null ? Number(m.sender) === currentUserId : !!m.is_me
          })).reverse();
          const stillActive = this.activeConversation$.value;
          if (newer.length > 0 && stillActive && String(stillActive.id) === conversationId) {
            const current = this.activeMessages$.value;
            const ids = new Set(current.map(m => String(m.id)));
            const tempIds = new Set(current.map(m => m.client_temp_id).filter((t): t is string => !!t));
            const fresh = newer.filter(m => !ids.has(String(m.id)) && !(m.client_temp_id && tempIds.has(m.client_temp_id)));
            if (fresh.length > 0) {
              for (const m of fresh) this.processedIncomingMessageIds.add(String(m.id));
              // پیام‌های سرور پیش از پیام‌های محلیِ ارسال‌نشده قرار می‌گیرند
              const serverPart = current.filter(m => !this.isLocalOutgoing(m));
              const localPart = current.filter(m => this.isLocalOutgoing(m));
              this.activeMessages$.next([...serverPart, ...fresh, ...localPart]);
              if (this.isChatViewOpen() && this.isPageVisible()) {
                this.markAsRead(conversationId);
              }
            }
          }
        } catch (err) {
          console.debug('[CommunicationService] Failed to sync missed messages', err);
        }
      }
    }
    await this.loadConversations(this.currentWarehouseId);
  }

  private isPageVisible(): boolean {
    return typeof document === 'undefined' || document.visibilityState === 'visible';
  }

  /**
   * بارگذاری پیام‌های قدیمی‌تر (Infinite Scroll)
   */
  public async loadOlderMessages(conversationId: string, beforeId: string | number, limit = 30): Promise<ChatMessage[]> {
    try {
      const params = new HttpParams()
        .set('conversation_id', conversationId)
        .set('limit', limit.toString())
        .set('before_id', String(beforeId));

      const res: any = await firstValueFrom(
        this.http.get<any>('/api/communications/messages/', {
          params,
          context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
        })
      );
      const rawOlder: ChatMessage[] = res.results || res || [];
      const currentUserId = this.getCurrentUserId();
      const older = rawOlder.map(m => ({
        ...m,
        is_me: currentUserId !== null ? Number(m.sender) === currentUserId : !!m.is_me
      })).reverse();

      if (older.length > 0) {
        const current = this.activeMessages$.value;
        const currentIds = new Set(current.map(m => m.id));
        const filteredOlder = older.filter((m: ChatMessage) => !currentIds.has(m.id));
        this.activeMessages$.next([...filteredOlder, ...current]);
      }
      return older;
    } catch (err) {
      console.debug('[CommunicationService] Failed to load older messages', err);
      return [];
    }
  }

  /** شناسهٔ قدیمی‌ترین پیام واقعی (سرور) در فهرست؛ پیام‌های محلی «در انتظار/ناموفق» نادیده گرفته می‌شوند */
  public oldestServerMessageId(): string | null {
    const real = this.activeMessages$.value.filter(m =>
      m.delivery_status !== 'pending' && m.delivery_status !== 'failed' && !m.is_pending
      && !String(m.id).startsWith('temp-') && Number.isFinite(Number(m.id)));
    if (real.length === 0) return null;
    return String(real.reduce((a, b) => (Number(b.id) < Number(a.id) ? b : a)).id);
  }

  /** ویرایش متن پیام خودم؛ نیازمند اتصال است و وارد صف آفلاین نمی‌شود */
  public async editMessage(messageId: string, text: string): Promise<ChatMessage> {
    const res = await firstValueFrom(
      this.http.patch<ChatMessage>(`/api/communications/messages/${messageId}/`, { text }, {
        context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
      })
    );
    this.handleUpdatedMessage(res);
    return res;
  }

  /** حذف پیام؛ نیازمند اتصال است و وارد صف آفلاین نمی‌شود */
  public async deleteMessage(messageId: string): Promise<void> {
    const conv = this.activeMessages$.value.find(m => String(m.id) === String(messageId))?.conversation ?? null;
    await firstValueFrom(
      this.http.delete(`/api/communications/messages/${messageId}/`, {
        context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
      })
    );
    this.handleDeletedMessage(String(messageId), conv !== null ? String(conv) : null);
  }

  /** ثبت یا تغییر واکنش به پیام (فاز ۴) */
  public reactToMessage(messageId: string | number, emoji: string): Observable<{ message_id: number; conversation_id: number; reactions: MessageReactionSummary[] }> {
    return this.http.post<{ message_id: number; conversation_id: number; reactions: MessageReactionSummary[] }>(
      `/api/communications/messages/${messageId}/react/`,
      { emoji },
      { context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true) }
    );
  }

  /** دریافت فهرست افراد واکنش‌دهنده به پیام (فاز ۴) */
  public getMessageReactions(messageId: string | number): Observable<ReactorItem[]> {
    return this.http.get<ReactorItem[]>(
      `/api/communications/messages/${messageId}/reactions/`,
      { context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true) }
    );
  }

  /** بازارسال پیام‌ها به یک یا چند گفتگو (فاز ۵) */
  public forwardMessages(messageIds: (string | number)[], conversationIds: (string | number)[]): Observable<{ status: string; count: number; conversation_ids: (string | number)[] }> {
    return this.http.post<{ status: string; count: number; conversation_ids: (string | number)[] }>(
      '/api/communications/messages/forward/',
      {
        message_ids: messageIds.map(id => typeof id === 'string' ? parseInt(id, 10) : id),
        conversation_ids: conversationIds.map(id => typeof id === 'string' ? parseInt(id, 10) : id),
      },
      { context: this.chatCtx() }
    );
  }

  /** به‌روزرسانی زنده واکنش‌های پیام در نخ پیام‌های باز */
  public handleMessageReaction(data: any): void {
    if (!data) return;
    const convId = String(data.conversation_id);
    const msgId = String(data.message_id);
    const reactions: MessageReactionSummary[] = Array.isArray(data.reactions) ? data.reactions : [];

    const active = this.activeConversation$.value;
    if (active && String(active.id) === convId) {
      const current = this.activeMessages$.value;
      const index = current.findIndex(m => String(m.id) === msgId);
      if (index !== -1) {
        const currentUserId = this.getCurrentUserId();
        const mappedReactions = reactions.map(r => ({
          ...r,
          mine: r.user_ids && currentUserId !== null ? r.user_ids.includes(currentUserId) : !!r.mine,
        }));
        const updated = [...current];
        updated[index] = {
          ...updated[index],
          reactions: mappedReactions,
        };
        this.activeMessages$.next(updated);
      }
    }
  }

  /** سنجاق یا برداشتن سنجاق گفتگو برای کاربر جاری (فاز ۶) */
  public togglePinConversation(conversationId: string | number, pinned?: boolean): Observable<any> {
    const payload = pinned !== undefined ? { pinned } : {};
    return this.http.post<any>(
      `/api/communications/conversations/${conversationId}/pin/`,
      payload,
      { context: this.chatCtx() }
    ).pipe(
      tap((res) => {
        const convId = String(conversationId);
        const convs = this.conversations$.value.map(c => {
          if (String(c.id) === convId) {
            return {
              ...c,
              is_pinned: res.is_pinned,
              pinned_at: res.pinned_at,
            };
          }
          return c;
        });
        this.conversations$.next(convs);
        const active = this.activeConversation$.value;
        if (active && String(active.id) === convId) {
          this.activeConversation$.next({
            ...active,
            is_pinned: res.is_pinned,
            pinned_at: res.pinned_at,
          });
        }
      })
    );
  }

  /** سنجاق یا برداشتن سنجاق پیام در گفتگو (فاز ۶) */
  public togglePinMessage(messageId: string | number, pinned?: boolean): Observable<any> {
    const payload = pinned !== undefined ? { pinned } : {};
    return this.http.post<any>(
      `/api/communications/messages/${messageId}/pin/`,
      payload,
      { context: this.chatCtx() }
    ).pipe(
      tap((res) => {
        this.handleMessagePinnedEvent(res);
      })
    );
  }

  /** به‌روزرسانی زنده پیام‌های سنجاق‌شده در نخ پیام و اطلاعات گفتگو */
  public handleMessagePinnedEvent(data: any): void {
    if (!data) return;
    const convId = String(data.conversation_id);
    const pinnedMessages: PinnedMessageItem[] = Array.isArray(data.pinned_messages) ? data.pinned_messages : [];
    const pinnedIds = new Set(pinnedMessages.map(p => String(p.id)));

    // بروزرسانی گفتگوی فعال و پرچم is_pinned پیام‌ها
    const active = this.activeConversation$.value;
    if (active && String(active.id) === convId) {
      this.activeConversation$.next({
        ...active,
        pinned_messages: pinnedMessages,
      });

      const msgs = this.activeMessages$.value.map(m => ({
        ...m,
        is_pinned: pinnedIds.has(String(m.id)),
      }));
      this.activeMessages$.next(msgs);
    }

    // بروزرسانی در فهرست گفتگوها
    const convs = this.conversations$.value.map(c => {
      if (String(c.id) === convId) {
        return {
          ...c,
          pinned_messages: pinnedMessages,
        };
      }
      return c;
    });
    this.conversations$.next(convs);
  }

  /** حذف پیام از فهرست باز و تازه‌سازی پیش‌نمایش آخرین پیام گفتگو */
  private handleDeletedMessage(messageId: string, conversationId: string | null): void {
    // نشانهٔ صریح سرور (حذف یا پنهان شدن پیام): نسخهٔ محلی آن هم برداشته می‌شود
    this.chatStoreWrite(u => deleteChatMessageLocal(u, messageId));
    const current = this.activeMessages$.value;
    const target = current.find(m => String(m.id) === messageId);
    const convId = conversationId ?? (target ? String(target.conversation) : null);
    const active = this.activeConversation$.value;
    let remaining = current;
    if (target && (!convId || !active || String(active.id) === convId)) {
      remaining = current.filter(m => String(m.id) !== messageId);
      this.activeMessages$.next(remaining);
    }
    if (!convId) return;
    // پیام حذف‌شده (برای همه یا برای من) از نوار سنجاق هم برداشته می‌شود
    const dropPin = <T extends { id: any; pinned_messages?: PinnedMessageItem[] }>(c: T): T =>
      String(c.id) === convId && c.pinned_messages?.some(p => String(p.id) === messageId)
        ? { ...c, pinned_messages: c.pinned_messages.filter(p => String(p.id) !== messageId) }
        : c;
    if (active && String(active.id) === convId) {
      const next = dropPin(active);
      if (next !== active) this.activeConversation$.next(next);
    }
    if (this.conversations$.value.some(c => dropPin(c) !== c)) {
      this.conversations$.next(this.conversations$.value.map(dropPin));
    }
    const convs = this.conversations$.value;
    const hit = convs.find(c => String(c.id) === convId);
    if (!hit || !hit.last_message || String(hit.last_message.id) !== messageId) return;
    const inConv = remaining.filter(m => String(m.conversation) === convId && !m.is_system && !m.is_pending);
    const last = inConv[inConv.length - 1];
    if (last) {
      const has = !!(last.attachments && last.attachments.length > 0);
      const next = convs.map(c => String(c.id) === convId ? {
        ...c,
        last_message: { id: last.id, text: last.text || '', sender_name: last.sender_details?.full_name || '', created_at: last.created_at, has_attachment: has }
      } : c);
      this.conversations$.next(next);
      const updated = next.find(c => String(c.id) === convId);
      if (updated) this.chatStoreWrite(u => putChatConversations(u, [updated]));
    } else {
      // پیام قبلی در حافظه نیست؛ فهرست از سرور تازه می‌شود
      void this.loadConversations(this.currentWarehouseId);
    }
  }

  public async sendMessage(
    conversationId: string, text: string, replyTo?: string, fileOrFiles?: File | File[],
    opts?: { clearDraftFilesOf?: string }
  ): Promise<void> {
    const tempId = `temp-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const files = (Array.isArray(fileOrFiles) ? fileOrFiles : fileOrFiles ? [fileOrFiles] : []).filter(Boolean);
    const file = files[0];

    // Optimistic UI Message
    const optimisticMsg: ChatMessage = {
      id: tempId,
      client_temp_id: tempId,
      conversation: conversationId,
      sender: 0,
      text: text,
      reply_to: replyTo,
      created_at: new Date().toISOString(),
      is_me: true,
      is_pending: true,
      delivery_status: 'pending',
      pending_file_name: files.length ? this.pendingNames(files) : undefined,
      upload_total: files.length || undefined
    };

    // فایل‌ها تا تأیید 2xx آپلود در حافظه می‌مانند تا «تلاش مجدد» بتواند دوباره بفرستد
    this.guardOutgoingOwner();
    this.outgoingOwnerId = this.getCurrentUserId();
    if (files.length) {
      this.pendingFiles.set(tempId, files);
    }
    this.outgoingMessages.set(tempId, optimisticMsg);

    const currentMsgs = this.activeMessages$.value;
    this.activeMessages$.next([...currentMsgs, optimisticMsg]);

    // انتقال فوری گفتگو به صدر لیست با متن آخرین پیام ارسالی
    const convs = this.conversations$.value;
    const currentConv = convs.find(c => String(c.id) === String(conversationId));
    if (currentConv) {
      const otherConvs = convs.filter(c => String(c.id) !== String(conversationId));
      const nowIso = optimisticMsg.created_at || new Date().toISOString();
      const updatedConv: Conversation = {
        ...currentConv,
        updated_at: nowIso,
        last_message: {
          id: tempId,
          text: text || '',
          sender_name: 'شما',
          created_at: nowIso,
          has_attachment: !!file
        }
      };
      this.conversations$.next([updatedConv, ...otherConvs]);
    }

    // پیش از اولین درخواست شبکه، پیام و فایل‌ها در صندوق خروجی IndexedDB نوشته می‌شوند تا با بارگذاری دوباره گم نشوند
    // (نوشتن پیش از درخواست در زنجیرهٔ IndexedDB قرار می‌گیرد؛ منتظر آن نمی‌مانیم تا ارسال کند نشود)
    this.outboxAutoRetry.set(tempId, true);
    const written = this.outboxSync(tempId);
    // گام ۱۱-ب: نسخهٔ دستگاهِ فایل‌های پیش‌نویس فقط وقتی برداشته می‌شود که ردیف صندوق خروجی واقعاً نوشته شده باشد
    const draftKey = opts?.clearDraftFilesOf;
    if (draftKey && files.length) {
      void written.then(async () => {
        try {
          if (await getChatOutbox(tempId)) await this.saveComposerFiles(draftKey, []);
        } catch {}
      });
    }

    await this.deliverOutgoing(tempId, {
      conversation: conversationId,
      text: text,
      client_temp_id: tempId,
      reply_to: replyTo
    });
  }

  /**
   * تلاش مجدد برای پیام ناموفق؛ فایل پیوست (اگر بوده) از حافظهٔ سرویس برداشته می‌شود.
   * ارسال دوباره با همان client_temp_id است و سرور برای شناسهٔ تکراری همان پیام قبلی را برمی‌گرداند (idempotent).
   */
  public async retryMessage(tempId: string): Promise<void> {
    const msg = this.activeMessages$.value.find(m => m.client_temp_id === tempId || m.id === tempId)
      || this.outgoingMessages.get(tempId);
    if (!msg) return;
    const clientTempId = msg.client_temp_id || tempId;
    if (this.retrying.has(clientTempId)) return;
    this.retrying.add(clientTempId);

    this.outboxAutoRetry.set(clientTempId, true);
    this.applyOutgoingUpdate(clientTempId, m => ({ ...m, is_pending: true, delivery_status: 'pending' as const, failure_reason: undefined, waiting_network: undefined }));

    try {
      await this.deliverOutgoing(clientTempId, {
        conversation: msg.conversation,
        text: msg.text || '',
        client_temp_id: clientTempId,
        reply_to: msg.reply_to
      });
    } finally {
      this.retrying.delete(clientTempId);
    }
  }

  /**
   * ارسال متن و سپس فایل‌های پیوست یک پیام، یکی‌یکی و به ترتیب. هیچ متن یا فایلی بی‌صدا دور ریخته نمی‌شود:
   * - شکست ارسال متن یا آپلود هر فایل ⇒ وضعیت «ناموفق» با دکمهٔ تلاش مجدد؛ فایل‌های آپلودنشده در حافظه می‌مانند.
   * - لغو آپلود به دست کاربر هم همین‌طور: پیام «ناموفق» می‌ماند و فایل‌ها نگه داشته می‌شوند.
   * - پیام از صف آفلاین عمومی عبور نمی‌کند (SKIP_OFFLINE)؛ صف ماندگارش صندوق خروجی چت است.
   * - سرور در دسترس نیست (isServerUnreachable) ⇒ «در انتظار اینترنت» و ارسال خودکار پس از اتصال دوباره.
   * - رد قطعی 4xx یا لغو کاربر ⇒ «ناموفق» با دلیل؛ فقط با «تلاش مجدد» یا حذف کاربر تغییر می‌کند.
   * - ردیف صندوق خروجی فقط پس از 2xx پیام و همهٔ فایل‌ها پاک می‌شود.
   */
  private deliverOutgoing(tempId: string, payload: any): Promise<void> {
    // دو برگهٔ یک کاربر یک ردیف صندوق خروجی را هم‌زمان نمی‌فرستند (فایل تکراری آپلود نشود)؛
    // برگهٔ دوم پس از اولی می‌فرستد و سرور با همان client_temp_id پیام موجود و پیوست‌هایش را برمی‌گرداند
    const locks: any = typeof navigator !== 'undefined' ? (navigator as any).locks : undefined;
    if (locks && typeof locks.request === 'function') {
      return locks.request(`chat-outbox:${tempId}`, () => this.deliverOutgoingNow(tempId, payload));
    }
    return this.deliverOutgoingNow(tempId, payload);
  }

  /**
   * برگهٔ دیگری همین ردیف را فرستاده (2xx) یا کاربر آن‌جا کنارش گذاشته است: ردیف IndexedDB نیست ولی
   * این برگه پیش‌تر آن را نوشته بود. نسخهٔ حافظه کنار گذاشته می‌شود و فهرست از سرور تازه می‌شود؛ فرستاده نمی‌شود.
   * ردیف فقط وقتی «برداشته‌شده» حساب می‌شود که نوشتنش در این برگه تأیید شده باشد (نوشتن ناموفق یا
   * نبودن IndexedDB یا خطای خواندن ⇒ ارسال عادی، تا هیچ پیامی بی‌صدا دور ریخته نشود).
   */
  private async outboxRowRemovedElsewhere(tempId: string): Promise<boolean> {
    // فقط ردیف‌هایی که از IndexedDB بازیابی شده‌اند ممکن است در برگهٔ دیگری هم باشند؛ ارسال تازهٔ همین برگه منتظر نمی‌ماند
    if (!this.restoredOutboxIds.has(tempId)) return false;
    await this.outboxChain;
    if (!this.outboxRows.has(tempId) || !this.outgoingMessages.has(tempId)) return false;
    let row: ChatOutboxRow | undefined | null;
    try {
      row = await getChatOutbox(tempId);
    } catch {
      return false;
    }
    if (row !== undefined || !this.outboxRows.has(tempId) || !this.outgoingMessages.has(tempId)) return false;
    const conversation = String(this.outgoingMessages.get(tempId)?.conversation ?? '');
    this.forgetFiles(tempId);
    this.outgoingMessages.delete(tempId);
    this.outboxRows.delete(tempId);
    this.outboxAutoRetry.delete(tempId);
    this.restoredOutboxIds.delete(tempId);
    this.activeMessages$.next(this.activeMessages$.value.filter(m => m.client_temp_id !== tempId && m.id !== tempId));
    const active = this.activeConversation$.value;
    if (active && String(active.id) === conversation) void this.loadMessages(conversation);
    return true;
  }

  private async deliverOutgoingNow(tempId: string, payload: any): Promise<void> {
    // کاربر در حین انتظار برای قفل پیام را کنار گذاشته یا از حساب خارج شده است
    if (!this.outgoingMessages.has(tempId)) return;
    // ارسال تازهٔ همین برگه بی‌درنگ می‌رود (بدون await)؛ فقط ردیف بازیابی‌شده دوباره سنجیده می‌شود
    if (this.restoredOutboxIds.has(tempId) && await this.outboxRowRemovedElsewhere(tempId)) return;
    const files = this.pendingFiles.get(tempId);
    let savedMsg: ChatMessage | null = null;

    try {
      const options = { context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true) };
      const response: any = await firstValueFrom(
        this.http.post<ChatMessage>('/api/communications/messages/', payload, options)
      );

      // اگر آفلاین است و اینترسپتور پاسخ _offlinePending برگردانده باشد (فقط پیام بی‌فایل)
      if (response && response._offlinePending) {
        this.applyOutgoingUpdate(tempId, m => ({ ...m, is_pending: true, delivery_status: 'pending' as const, waiting_network: true }));
        void this.outboxSync(tempId);
        return;
      }
      savedMsg = response as ChatMessage;
    } catch (err: any) {
      const status = typeof err?.status === 'number' ? err.status : 0;
      // متن (و فایل) کاربر هرگز دور ریخته نمی‌شود
      if (isServerUnreachable(status)) {
        console.warn('[CommunicationService] Server unreachable; message waits in the chat outbox', status);
        this.applyOutgoingUpdate(tempId, m => ({ ...m, is_pending: true, delivery_status: 'pending' as const, failure_reason: undefined, waiting_network: true }));
      } else if (status === 403 && !(await this.refreshChatAccess())) {
        // کاربر بسته‌شده (ت۲): پیام با دلیل سرور در صف می‌ماند و پس از باز شدن دسترسی خودکار فرستاده می‌شود
        this.applyOutgoingUpdate(tempId, m => ({ ...m, is_pending: true, delivery_status: 'pending' as const, failure_reason: this.permanentRejectionText(err) ?? undefined, waiting_network: true }));
      } else {
        console.error('[CommunicationService] Failed to send message', err);
        const reason = this.permanentRejectionText(err) ?? undefined;
        if (reason) this.outboxAutoRetry.set(tempId, false);
        this.applyOutgoingUpdate(tempId, m => ({ ...m, is_pending: false, delivery_status: 'failed' as const, failure_reason: reason, waiting_network: undefined }));
      }
      void this.outboxSync(tempId);
      return;
    }

    if (files) {
      if (!savedMsg || !savedMsg.id) {
        this.applyOutgoingUpdate(tempId, m => ({ ...m, is_pending: false, delivery_status: 'failed' as const }));
        void this.outboxSync(tempId);
        return;
      }
      const base = savedMsg;
      // سرور پیوست‌ها را به ترتیب آپلود دارد؛ اگر پاسخ آپلودی به سرور رسیده ولی گم شده بود، آن فایل دوباره فرستاده نمی‌شود
      const atts: MessageAttachment[] = Array.isArray(base.attachments) ? [...base.attachments] : [];
      const start = Math.max(this.uploadedCounts.get(tempId) ?? 0, atts.length);
      for (let i = start; i < files.length; i++) {
        this.applyOutgoingUpdate(tempId, m => ({ ...m, upload_index: i + 1, upload_total: files.length, upload_progress: 0, waiting_network: undefined }));
        try {
          const uploadOpts = {
            onProgress: (pct: number) => this.applyOutgoingUpdate(tempId, m => ({ ...m, upload_progress: pct })),
            register: (abort: () => void) => this.uploadAborts.set(tempId, abort)
          };
          const att = isResumableChatFile(files[i])
            ? await this.uploadAttachmentResumable(tempId, i, files[i], base.id, uploadOpts)
            : await this.uploadAttachment(files[i], base.id, uploadOpts);
          this.uploadAborts.delete(tempId);
          atts.push(att);
          // فقط پس از پاسخ 2xx، این فایل آپلودشده حساب می‌شود
          this.uploadedCounts.set(tempId, i + 1);
          void this.outboxSync(tempId);
        } catch (e) {
          this.uploadAborts.delete(tempId);
          // کاربر پیام را پس از تأیید کنار گذاشته است
          if (!this.pendingFiles.has(tempId)) return;
          const cancelled = e instanceof UploadCancelledError;
          if (!cancelled) console.warn('[CommunicationService] Attachment upload failed; message kept for retry', e);
          const rest = files.slice(i);
          const errStatus = typeof (e as any)?.status === 'number' ? (e as any).status : -1;
          const waiting = !cancelled && isServerUnreachable(errStatus);
          const reason = cancelled ? 'ارسال فایل لغو شد؛ برای ارسال دوباره «تلاش مجدد» را بزنید.' : (this.permanentRejectionText(e) ?? undefined);
          if (cancelled || (reason && !waiting)) this.outboxAutoRetry.set(tempId, false);
          this.applyOutgoingUpdate(tempId, () => ({
            ...base, attachments: [...atts], client_temp_id: tempId, is_me: true,
            is_pending: waiting, delivery_status: waiting ? 'pending' as const : 'failed' as const,
            waiting_network: waiting || undefined,
            pending_file_name: this.pendingNames(rest),
            upload_progress: null, upload_index: undefined, upload_total: files.length,
            failure_reason: waiting ? undefined : reason
          }));
          void this.outboxSync(tempId);
          return;
        }
      }
      // فقط پس از تأیید همهٔ فایل‌ها، فایل‌ها از حافظه برداشته می‌شوند
      this.forgetFiles(tempId);
      this.outboxDelete(tempId);
      const sent: ChatMessage = { ...base, attachments: atts };
      this.applyOutgoingUpdate(tempId, () => ({
        ...sent, client_temp_id: tempId, is_me: true, is_pending: false, delivery_status: 'sent' as const,
        pending_file_name: undefined, failure_reason: undefined,
        upload_progress: undefined, upload_index: undefined, upload_total: undefined
      }));
      return;
    }

    const finalMsg = savedMsg;
    this.applyOutgoingUpdate(tempId, m => ({
      ...m, ...(finalMsg || {}), client_temp_id: tempId, is_me: true, is_pending: false, delivery_status: 'sent' as const,
      failure_reason: undefined, waiting_network: undefined
    }));
    this.outboxDelete(tempId);
  }

  /** نام فایل‌های آپلودنشده برای نمایش در حباب */
  private pendingNames(files: File[]): string {
    return files.map(f => f.name || 'فایل پیوست').join('، ');
  }

  /**
   * آپلود یک فایل برای پیام. `onProgress` درصد پیشرفت را می‌گیرد و `register` تابع لغو را؛
   * لغو، وعده را با UploadCancelledError رد می‌کند.
   */
  public async uploadAttachment(
    file: File,
    messageId: string,
    opts?: { onProgress?: (percent: number) => void; register?: (abort: () => void) => void }
  ): Promise<MessageAttachment> {
    let uploadFile = file;
    // لغو در حین فشرده‌سازی هم پذیرفته می‌شود (پیش از شروع درخواست)
    let cancelledEarly = false;
    opts?.register?.(() => { cancelledEarly = true; });

    // اگر تصویر است، فشرده‌سازی در کلاینت به فرمت WebP
    if (file.type.startsWith('image/')) {
      try {
        const compressed = await this.imageCompressor.compressImage(file, {
          maxWidth: 1920,
          maxHeight: 1920,
          quality: 0.85,
          mimeType: 'image/webp'
        });
        uploadFile = compressed.file;
      } catch (e) {
        console.warn('[ImageCompressor] Fallback to original image', e);
      }
    }
    if (cancelledEarly) throw new UploadCancelledError();

    const formData = new FormData();
    formData.append('file', uploadFile);
    formData.append('message_id', messageId);

    // فایل از صف آفلاین عبور نمی‌کند؛ شکست آپلود به فراخواننده برمی‌گردد تا پیام «ناموفق» و فایل نگه داشته شود
    return new Promise<MessageAttachment>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => { if (!settled) { settled = true; fn(); } };
      const sub = this.http.post<MessageAttachment>('/api/communications/messages/upload/', formData, {
        context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true),
        reportProgress: true,
        observe: 'events'
      }).subscribe({
        next: (ev: HttpEvent<MessageAttachment>) => {
          if (ev.type === HttpEventType.UploadProgress) {
            if (ev.total) opts?.onProgress?.(Math.min(100, Math.round((100 * ev.loaded) / ev.total)));
          } else if (ev.type === HttpEventType.Response) {
            const body: any = ev.body;
            finish(() => (!body || body._offlinePending)
              ? reject(new Error('attachment upload not confirmed by server'))
              : resolve(body as MessageAttachment));
          }
        },
        error: (e) => finish(() => reject(e)),
        complete: () => finish(() => reject(new Error('attachment upload not confirmed by server')))
      });
      opts?.register?.(() => finish(() => { sub.unsubscribe(); reject(new UploadCancelledError()); }));
    });
  }

  /** نسخهٔ قابل ذخیرهٔ پیشرفت بارگذاری تکه‌ای فایل‌های یک پیام (undefined یعنی هیچ‌کدام تکه‌ای نرفته‌اند) */
  private fileUploadsSnapshot(tempId: string): ChatFileUploadState[] | undefined {
    const list = this.fileUploads.get(tempId);
    return list ? list.map(u => ({ ...(u || {}) })) : undefined;
  }

  /** ماندگار کردن پیشرفت بارگذاری تکه‌ای در صندوق خروجی، پیش از درخواست بعدی */
  private persistFileUploads(tempId: string): Promise<void> {
    if (!this.outboxRows.has(tempId)) return Promise.resolve();
    const fileUploads = this.fileUploadsSnapshot(tempId);
    return this.queueOutbox(() => updateChatOutbox(tempId, { fileUploads }));
  }

  /**
   * درخواست‌های موتور بارگذاری تکه‌ای از HttpClient می‌گذرند تا توکن، تازه‌سازی آن، شرکت فعال (X-Company-ID)
   * و شناسهٔ برگه را همان رهگیرهای همیشگی بگذارند. پاسخ HTTP (حتی خطا) به Response تبدیل می‌شود؛ قطعی شبکه
   * (status صفر) همان خطا را پرتاب می‌کند تا پیام «در انتظار اینترنت» بماند. لغو کاربر پیش از هر درخواست سنجیده می‌شود.
   */
  private chatUploadFetch(isCancelled: () => boolean): typeof fetch {
    const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (isCancelled()) throw new UploadCancelledError();
      // نشانی مطلق (اندروید) دوباره نسبی می‌شود تا رهگیرها مثل بقیهٔ درخواست‌های API عمل کنند
      const url = String(input).replace(/^https?:\/\/[^/]+(?=\/api\/)/, '');
      const headers = new HttpHeaders((init?.headers as Record<string, string>) || {});
      const toResponse = (status: number, body: unknown): Response => {
        const text = typeof body === 'string' ? body : JSON.stringify(body ?? null);
        return new Response([101, 204, 205, 304].includes(status) ? null : text, { status });
      };
      try {
        const res = await firstValueFrom(this.http.request(init?.method || 'GET', url, {
          body: init?.body ?? null, headers, observe: 'response', responseType: 'text',
          context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
        }));
        return toResponse(res.status, res.body ?? '');
      } catch (e: any) {
        const status = e?.status;
        if (typeof status !== 'number' || status < 200 || status > 599) throw e;
        return toResponse(status, e.error ?? '');
      }
    };
    return fn as typeof fetch;
  }

  /**
   * آپلود ادامه‌پذیر یک فایل بزرگ غیرتصویری چت (گام ۱۱-ج): فایل تکه‌تکه به انبار موقت سرور می‌رود و پیشرفتش
   * (شناسه، چکیده، بایت رسیده) در صندوق خروجی ماندگار است؛ پس از قطعی یا بستن برنامه از همان بایت ادامه می‌یابد.
   * سپس پیوست با `file_upload_id` و کلید یکتایی ثابت همان (پیام، فایل) ساخته می‌شود تا پاسخ گم‌شده دوباره پیوست نسازد.
   * خطاها به همان شکل خطای HttpClient پرتاب می‌شوند تا مسیر «ناموفق» / «در انتظار اینترنت» یکی بماند؛ فایل هرگز پاک نمی‌شود.
   */
  private async uploadAttachmentResumable(
    tempId: string,
    index: number,
    file: File,
    messageId: string,
    opts?: { onProgress?: (percent: number) => void; register?: (abort: () => void) => void }
  ): Promise<MessageAttachment> {
    let cancelled = false;
    opts?.register?.(() => { cancelled = true; });
    const fetchFn = this.chatUploadFetch(() => cancelled);
    const list = this.fileUploads.get(tempId) || [];
    this.fileUploads.set(tempId, list);
    // یک بار از نو ساختن بارگذاری اگر سرور آن را پیدا نکرد یا ناقص دید
    for (let attempt = 0; attempt < 2; attempt++) {
      const state: ChatFileUploadState = list[index] || (list[index] = {});
      const row = { blob: file as Blob, name: file.name, ...state };
      const outcome = await uploadResumableFile(row, async (changes) => {
        Object.assign(state, changes);
        await this.persistFileUploads(tempId);
      }, {}, {
        fetchFn,
        onProgress: (_r, bytes) => opts?.onProgress?.(file.size ? Math.min(100, Math.round((100 * bytes) / file.size)) : 100)
      });
      if (cancelled) throw new UploadCancelledError();
      if (outcome.kind === 'retry') throw { status: outcome.unreachable ? 0 : 500, error: { detail: outcome.message } };
      if (outcome.kind === 'auth') throw { status: 401, error: null };
      if (outcome.kind === 'rejected') throw { status: outcome.status, error: outcome.body };
      try {
        const att = await firstValueFrom(this.http.post<MessageAttachment>(
          '/api/communications/messages/upload/',
          { file_upload_id: outcome.uploadId, message_id: messageId },
          {
            // کلید با شناسهٔ بارگذاری: پاسخ گم‌شده همان کلید را تکرار می‌کند، ولی بارگذاری ازنوساخته کلید تازه می‌گیرد
            // (وگرنه پاسخ ۴۰۰ ذخیره‌شدهٔ کلید قبلی با بدنهٔ تازه ۴۰۹ می‌داد و فایل برای همیشه می‌ماند)
            headers: new HttpHeaders({ 'Idempotency-Key': `chat-att-${tempId}-${index}-${outcome.uploadId}` }),
            context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
          }
        ));
        if (!att || (att as any)._offlinePending) throw new Error('attachment upload not confirmed by server');
        return att;
      } catch (e: any) {
        if (attempt === 0 && e?.status === 400 && isStagedUploadMissing(e?.error)) {
          // blob دست نمی‌خورد؛ فقط شناسه پاک می‌شود تا از نو بارگذاری شود
          state.uploadId = undefined;
          state.uploadedBytes = 0;
          await this.persistFileUploads(tempId);
          continue;
        }
        throw e;
      }
    }
    throw { status: 500, error: { detail: 'بارگذاری فایل کامل نشد — دوباره تلاش می‌شود' } };
  }

  /**
   * علامت‌گذاری خوانده‌شدن پیام‌ها با اعمال مکانیزم Debounce جهت کاهش بار سرور
   */
  public async markAsRead(conversationId: string, untilMessageId?: string): Promise<void> {
    if (!conversationId || String(conversationId).startsWith('draft_')) return;
    if (this.markReadDebounceTimers.has(conversationId)) {
      clearTimeout(this.markReadDebounceTimers.get(conversationId));
    }

    const timer = setTimeout(async () => {
      this.markReadDebounceTimers.delete(conversationId);
      try {
        const payload = untilMessageId ? { until_message_id: untilMessageId } : {};
        await firstValueFrom(
          this.http.post(`/api/communications/conversations/${conversationId}/mark-read/`, payload, {
            context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
          })
        );
        // آپدیت تعداد خوانده‌نشده
        const convs = this.conversations$.value.map(c => {
          if (c.id === conversationId) return { ...c, unread_count: 0 };
          return c;
        });
        this.conversations$.next(convs);
        const totalUnread = convs.reduce((acc, curr) => acc + (curr.unread_count || 0), 0);
        this.totalUnreadCount.set(totalUnread);
        this.totalUnreadCount$.next(totalUnread);
        if (totalUnread === 0) {
          this.hasNewIncomingPulse.set(false);
        }
      } catch (e) {}
    }, 300);

    this.markReadDebounceTimers.set(conversationId, timer);
  }

  private lastTypingSentAt = 0;

  public sendTypingStatus(conversationId: string, isTyping: boolean): void {
    if (!conversationId || String(conversationId).startsWith('draft_')) return;
    if (isTyping) {
      // رویداد «در حال نوشتن» حداکثر هر ۳ ثانیه یک بار
      const now = Date.now();
      if (now - this.lastTypingSentAt < 3000) return;
      this.lastTypingSentAt = now;
    }
    this.chatSocket.send({
        type: 'typing',
        conversation_id: conversationId,
        is_typing: isTyping
      });
  }

  /** وضعیت خواندن اعضای یک گفتگو (برای پنل «خوانده‌شده توسط») */
  public getReadStatus(conversationId: string): Promise<ReadStatus> {
    return firstValueFrom(
      this.http.get<ReadStatus>(`/api/communications/conversations/${conversationId}/read_status/`, {
        context: new HttpContext().set(SKIP_GLOBAL_ERROR_TOAST, true)
      })
    );
  }

  private handleReadReceipt(data: { conversation_id: string; reader_id: number; reader_name?: string; last_read_message_id?: string | null }): void {
    const currentUserId = this.getCurrentUserId();
    // خواندنِ خودِ من (از دستگاه دیگر): فقط شمارندهٔ خوانده‌نشدهٔ آن گفتگو صفر می‌شود، پیامی علامت نمی‌خورد
    if (currentUserId !== null && Number(data.reader_id) === currentUserId) {
      const convs = this.conversations$.value.map(c =>
        String(c.id) === String(data.conversation_id) ? { ...c, unread_count: 0 } : c
      );
      this.conversations$.next(convs);
      const totalUnread = convs.reduce((acc, curr) => acc + (curr.unread_count || 0), 0);
      this.totalUnreadCount.set(totalUnread);
      this.totalUnreadCount$.next(totalUnread);
      if (totalUnread === 0) {
        this.hasNewIncomingPulse.set(false);
      }
      return;
    }

    const lastRead = data.last_read_message_id;
    if (lastRead === null || lastRead === undefined || lastRead === '') return;
    const limit = Number(lastRead);
    if (!Number.isFinite(limit)) return;

    const active = this.activeConversation$.value;
    if (active && String(active.id) === String(data.conversation_id)) {
      const currentMsgs = this.activeMessages$.value;
      const updated = currentMsgs.map(m => {
        const mid = Number(m.id);
        if (m.is_me && Number.isFinite(mid) && mid <= limit) {
          return {
            ...m,
            read_by_count: Math.max(m.read_by_count || 0, 1)
          };
        }
        return m;
      });
      this.activeMessages$.next(updated);
    }
  }

  public sendDeliveryAck(conversationId: string | number, messageId: string | number): void {
    this.chatSocket.send({
        action: 'delivery_ack',
        type: 'delivery_ack',
        conversation_id: String(conversationId),
        message_id: Number(messageId)
      });
  }

  private handleMessageDelivered(data: { conversation_id: string; user_id: number; last_delivered_message_id?: string | number | null }): void {
    const currentUserId = this.getCurrentUserId();
    if (currentUserId !== null && Number(data.user_id) === currentUserId) {
      return;
    }
    const lastDelivered = data.last_delivered_message_id;
    if (lastDelivered === null || lastDelivered === undefined || lastDelivered === '') return;
    const limit = Number(lastDelivered);
    if (!Number.isFinite(limit)) return;

    const active = this.activeConversation$.value;
    if (active && String(active.id) === String(data.conversation_id)) {
      const currentMsgs = this.activeMessages$.value;
      const updated = currentMsgs.map(m => {
        const mid = Number(m.id);
        if (m.is_me && Number.isFinite(mid) && mid <= limit) {
          return {
            ...m,
            is_delivered: true,
            delivered_count: Math.max(m.delivered_count || 0, 1)
          };
        }
        return m;
      });
      this.activeMessages$.next(updated);
    }
  }

  /** حذف برای همه (چند پیام) */
  public bulkDeleteMessages(messageIds: (string | number)[]): Promise<any> {
    return this.removeMessagesOnServer('/api/communications/messages/bulk-delete/', messageIds);
  }

  /** «حذف برای من» (چ۳): پیام فقط برای همین کاربر پنهان می‌شود و بی اثر از گفتگو برداشته می‌شود */
  public hideMessages(messageIds: (string | number)[]): Promise<any> {
    return this.removeMessagesOnServer('/api/communications/messages/hide/', messageIds);
  }

  /** یادآوری‌های باز کاربر (مرتب بر پایهٔ زمان)؛ فقط آنلاین */
  public async listReminders(conversationId?: number | string): Promise<ChatReminder[]> {
    let params = new HttpParams();
    if (conversationId !== undefined && conversationId !== null) params = params.set('conversation_id', String(conversationId));
    const list = await firstValueFrom(
      this.http.get<ChatReminder[]>('/api/communications/reminders/', { params, context: this.chatCtx() })
    );
    if (conversationId === undefined || conversationId === null) {
      this.openReminders.set(list);
    } else {
      // فهرست یک گفتگو فقط ردیف‌های همان گفتگو را جایگزین می‌کند
      this.openReminders.update(cur => [...cur.filter(r => String(r.conversation_id) !== String(conversationId)), ...list]
        .sort((a, b) => a.remind_at.localeCompare(b.remind_at)));
    }
    return list;
  }

  public async createReminder(messageId: number | string, remindAt: Date, note?: string): Promise<ChatReminder> {
    const body: Record<string, unknown> = { message_id: Number(messageId), remind_at: toIsoWithOffset(remindAt) };
    if (note && note.trim()) body['note'] = note.trim();
    const created = await firstValueFrom(
      this.http.post<ChatReminder>('/api/communications/reminders/', body, { context: this.chatCtx() })
    );
    this.openReminders.update(list => [...list.filter(r => r.id !== created.id), created]
      .sort((a, b) => a.remind_at.localeCompare(b.remind_at)));
    return created;
  }

  /** تعویق (زمان تازه)؛ یادآوری فرستاده‌شده دوباره باز می‌شود */
  public async snoozeReminder(id: number, remindAt: Date): Promise<ChatReminder> {
    const updated = await firstValueFrom(
      this.http.patch<ChatReminder>(`/api/communications/reminders/${id}/`,
        { remind_at: toIsoWithOffset(remindAt) }, { context: this.chatCtx() })
    );
    this.openReminders.update(list => [...list.filter(r => r.id !== updated.id), updated]
      .sort((a, b) => a.remind_at.localeCompare(b.remind_at)));
    return updated;
  }

  public async cancelReminder(id: number): Promise<void> {
    await firstValueFrom(
      this.http.post<ChatReminder>(`/api/communications/reminders/${id}/cancel/`, {}, { context: this.chatCtx() })
    );
    this.openReminders.update(list => list.filter(r => r.id !== id));
  }

  /**
   * باز کردن گفتگو از روی اعلان یا فهرست یادآوری‌ها؛ اگر شناسهٔ پیام داده شود پس از بارگذاری به آن می‌پرد.
   * اگر گفتگو پیدا نشود فقط کشو باز می‌شود.
   */
  public async openConversationFromNotification(
    conversationId: number | string | null | undefined, messageId?: number | string | null
  ): Promise<void> {
    this.isChatDrawerOpen.set(true);
    const cid = Number(conversationId);
    if (conversationId === null || conversationId === undefined || conversationId === '' || !Number.isFinite(cid)) return;
    const find = () => this.conversations$.value.find(c => Number(c.id) === cid);
    let conv = find();
    if (!conv) {
      await this.loadConversations(this.currentWarehouseId);
      conv = find();
    }
    if (!conv) return;
    const mid = Number(messageId);
    this.pendingJumpMessageId.set(messageId !== null && messageId !== undefined && messageId !== '' && Number.isFinite(mid) ? String(mid) : null);
    await this.openConversation(conv);
  }

  private async removeMessagesOnServer(url: string, messageIds: (string | number)[]): Promise<any> {
    const ids = messageIds.map(id => Number(id)).filter(id => !isNaN(id));
    const convId = this.activeConversation$.value ? String(this.activeConversation$.value.id) : null;
    const res = await firstValueFrom(
      // فقط آنلاین: در آفلاین وارد صف عمومی نمی‌شود تا پیام‌ها بی‌خبر و دیرتر حذف نشوند
      this.http.post<any>(url, { message_ids: ids }, { context: this.chatCtx() })
    );
    for (const id of ids) {
      this.handleDeletedMessage(String(id), convId);
    }
    return res;
  }

  private handleNewMessage(rawMsg: ChatMessage): void {
    const msgId = String(rawMsg.id || rawMsg.client_temp_id || '');
    const isDuplicate = msgId ? this.processedIncomingMessageIds.has(msgId) : false;
    if (msgId) {
      this.processedIncomingMessageIds.add(msgId);
      if (this.processedIncomingMessageIds.size > 500) {
        const first = this.processedIncomingMessageIds.values().next().value;
        if (first) this.processedIncomingMessageIds.delete(first);
      }
    }

    const active = this.activeConversation$.value;
    const currentUserId = this.getCurrentUserId();
    const isMe = currentUserId !== null ? Number(rawMsg.sender) === currentUserId : !!rawMsg.is_me;
    const msg: ChatMessage = {
      ...rawMsg,
      is_me: isMe
    };

    // به محض دریافت پیام جدید برای کاربر، اعلان تحویل پیام (دو تیک خاکستری) ارسال می‌شود
    if (!isMe && rawMsg.id && rawMsg.conversation) {
      this.sendDeliveryAck(rawMsg.conversation, rawMsg.id);
    }

    const msgConvId = String(msg.conversation);
    // فقط وقتی کشو یا صفحهٔ کامل چت باز است و صفحه واقعاً دیده می‌شود (تب پنهان یا گوشی قفل نیست) پیام خوانده‌شده حساب می‌شود
    const isCurrentlyViewing = this.isChatViewOpen() && this.isPageVisible() && active && String(active.id) === msgConvId;

    if (isCurrentlyViewing) {
      const current = this.activeMessages$.value;
      if (!current.some(m => String(m.id) === msgId || (m.client_temp_id && m.client_temp_id === msg.client_temp_id))) {
        this.activeMessages$.next([...current, msg]);
        this.markAsRead(active!.id);
      }
    } else {
      if (active && String(active.id) === msgConvId) {
        const current = this.activeMessages$.value;
        if (!current.some(m => String(m.id) === msgId || (m.client_temp_id && m.client_temp_id === msg.client_temp_id))) {
          this.activeMessages$.next([...current, msg]);
        }
      }
    }
    // فقط پیام گفتگوی باز (که پیام‌هایش از سرور آمده) نوشته می‌شود تا نسخهٔ محلی گفتگوهای دیگر شکاف پنهان نگیرد
    if (active && String(active.id) === msgConvId) {
      this.chatStoreWrite(u => putChatMessages(u, msgConvId, [msg]), currentUserId);
    }

    // به‌روزرسانی زنده آخرین پیام در لیست مکالمات، انتقال گفتگو به صدر لیست و محاسبه دقیق شمارنده خوانده‌نشده
    let convFound = false;
    const shouldIncrementUnread = !isCurrentlyViewing && !isMe && !isDuplicate;
    const currentConvs = this.conversations$.value;

    let targetConv: Conversation | null = null;
    const remainingConvs: Conversation[] = [];

    for (const c of currentConvs) {
      if (String(c.id) === msgConvId) {
        convFound = true;
        targetConv = {
          ...c,
          updated_at: msg.created_at || new Date().toISOString(),
          last_message: {
            id: msg.id,
            text: msg.text || '',
            sender_name: msg.sender_details?.full_name || '',
            created_at: msg.created_at,
            has_attachment: (msg.attachments && msg.attachments.length > 0) || false
          },
          unread_count: isCurrentlyViewing ? 0 : ((c.unread_count || 0) + (shouldIncrementUnread ? 1 : 0))
        };
      } else {
        remainingConvs.push(c);
      }
    }

    if (convFound && targetConv) {
      // قرار دادن گفتگوی به‌روزشده در صدر لیست (اندیس ۰)
      const updatedConvs = [targetConv, ...remainingConvs];
      this.conversations$.next(updatedConvs);
      const storedConv = targetConv;
      this.chatStoreWrite(u => putChatConversations(u, [storedConv]), currentUserId);
      const totalUnread = updatedConvs.reduce((acc, curr) => acc + (curr.unread_count || 0), 0);
      this.totalUnreadCount.set(totalUnread);
      this.totalUnreadCount$.next(totalUnread);
      if (shouldIncrementUnread) {
        this.hasNewIncomingPulse.set(true);
      }
    } else {
      // در صورتی که گفتگو هنوز در لیست محلی نباشد، لیست از سرور بازخوانی می‌شود
      this.loadConversations(this.currentWarehouseId);
      if (shouldIncrementUnread) {
        const newTotal = this.totalUnreadCount() + 1;
        this.totalUnreadCount.set(newTotal);
        this.totalUnreadCount$.next(newTotal);
        this.hasNewIncomingPulse.set(true);
      }
    }

    this.incomingMessage$.next(msg);

    // مشروط‌سازی پخش صدا تنها برای پیام دیگران، در صورت عدم تکرار و در صورت بی‌صدا نبودن گفتگو (با سقف ۵۰۰ تایی حافظه)
    if (!msg.is_me && !this.playedMessageIds.has(msgId) && !isDuplicate) {
      if (this.playedMessageIds.size >= 500) {
        const oldest = this.playedMessageIds.values().next().value;
        if (oldest) this.playedMessageIds.delete(oldest);
      }
      this.playedMessageIds.add(msgId);
      const conv = this.conversations$.value.find(c => String(c.id) === msgConvId)
        || (this.activeConversation$.value && String(this.activeConversation$.value.id) === msgConvId ? this.activeConversation$.value : null);
      const isConvMuted = conv?.is_muted ?? (msg as any).conversation_is_muted ?? false;
      if (!isConvMuted) {
        this.playNotificationSound();
      }
    }
  }

  private handleUpdatedMessage(rawMsg: ChatMessage): void {
    const active = this.activeConversation$.value;
    const currentUserId = this.getCurrentUserId();
    const isMe = currentUserId !== null ? Number(rawMsg.sender) === currentUserId : !!rawMsg.is_me;
    const msg: ChatMessage = {
      ...rawMsg,
      is_me: isMe
    };
    // نسخهٔ سرور پیامی که در نسخهٔ محلی هست جایگزین می‌شود (پیام تازه این‌جا اضافه نمی‌شود)
    this.chatStoreWrite(u => updateChatMessageIfPresent(u, msg), currentUserId);

    const msgConvId = String(msg.conversation);

    if (active && String(active.id) === msgConvId) {
      const current = this.activeMessages$.value;
      const index = current.findIndex(m => String(m.id) === String(msg.id) || (m.client_temp_id && m.client_temp_id === msg.client_temp_id));
      if (index !== -1) {
        const updated = [...current];
        const existing = updated[index];
        const tid = existing.client_temp_id || msg.client_temp_id;
        if (tid && this.pendingFiles.has(tid)) {
          // فایل این پیام هنوز آپلود نشده: وضعیت «ناموفق/در انتظار» و دکمهٔ تلاش مجدد حفظ می‌شود
          const kept: ChatMessage = {
            ...existing, ...msg, client_temp_id: tid, is_me: existing.is_me ?? msg.is_me,
            is_pending: existing.is_pending, delivery_status: existing.delivery_status,
            pending_file_name: existing.pending_file_name, failure_reason: existing.failure_reason
          };
          updated[index] = kept;
          if (this.outgoingMessages.has(tid) && this.isLocalOutgoing(kept)) {
            this.outgoingMessages.set(tid, kept);
          }
        } else {
          updated[index] = { ...existing, ...msg, is_me: existing.is_me ?? msg.is_me, is_pending: false, delivery_status: 'sent' };
          if (tid) {
            this.outgoingMessages.delete(tid);
            // سرور پیام را پذیرفته (رسیدن زنده از سرور) و فایلی در انتظار ندارد
            this.outboxDelete(tid);
          }
        }
        this.activeMessages$.next(updated);
      }
    }

    // به‌روزرسانی زنده آخرین پیام در لیست مکالمات
    const updatedConvs = this.conversations$.value.map(c => {
      if (String(c.id) === msgConvId && c.last_message && String(c.last_message.id) === String(msg.id)) {
        return {
          ...c,
          last_message: {
            ...c.last_message,
            text: msg.text || '',
            has_attachment: (msg.attachments && msg.attachments.length > 0) || false
          }
        };
      }
      return c;
    });
    this.conversations$.next(updatedConvs);
  }

  // ─── عملیات کامنت‌های تعاملی اسناد و کالاها (Contextual Comments) ───

  public subscribeComments(modelName: string, objectId: string): void {
    const key = `${modelName}:${objectId}`;
    this.activeCommentSubscriptions.add(key);

    this.commentSocket.send({
        type: 'subscribe_comments',
        content_type: modelName,
        model: modelName,
        object_id: objectId
      });
  }

  public unsubscribeComments(modelName: string, objectId: string): void {
    const key = `${modelName}:${objectId}`;
    this.activeCommentSubscriptions.delete(key);

    this.commentSocket.send({
        type: 'unsubscribe_comments',
        content_type: modelName,
        model: modelName,
        object_id: objectId
      });
  }

  public async getComments(modelName: string, objectId: string): Promise<GenericComment[]> {
    const params = new HttpParams()
      .set('model_name', modelName)
      .set('object_id', objectId);

    try {
      const res: any = await firstValueFrom(
        this.http.get<any>('/api/communications/comments/', {
          params,
          context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
        })
      );
      return res.results || res || [];
    } catch {
      return [];
    }
  }

  public async postComment(
    modelName: string,
    objectId: string,
    text: string,
    mentionedUserIds: number[] = [],
    parent?: string,
    appLabel: string = 'inventory',
    clientTempId?: string
  ): Promise<GenericComment> {
    const payload = {
      content_type_str: `${appLabel}.${modelName}`,
      object_id: objectId,
      text: text,
      mentioned_user_ids: mentionedUserIds,
      parent: parent,
      client_temp_id: clientTempId
    };

    return await firstValueFrom(
      this.http.post<GenericComment>('/api/communications/comments/', payload)
    );
  }

  public async getContacts(warehouseId?: number): Promise<UserShort[]> {
    let params = new HttpParams();
    if (warehouseId) params = params.set('warehouse_id', warehouseId.toString());

    try {
      return await firstValueFrom(
        this.http.get<UserShort[]>('/api/communications/contacts/', {
          params,
          context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
        })
      );
    } catch {
      return [];
    }
  }

  // ─── امکانات اعلان‌ها و صوت ───
  public toggleMute(): void {
    const newMuted = !this.isMuted();
    this.isMuted.set(newMuted);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('wh_chat_muted', String(newMuted));
    }
  }

  private audioCtx: AudioContext | null = null;
  private initAudio(): void {
    try {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioContextClass && !this.audioCtx) {
        this.audioCtx = new AudioContextClass();
      }

      // باز کردن قفل ساسپند مرورگر با اولین کلیک یا لمس صفحه
      const unlockAudio = () => {
        if (this.audioCtx && this.audioCtx.state === 'suspended') {
          this.audioCtx.resume();
        }
        if (typeof window !== 'undefined') {
          window.removeEventListener('click', unlockAudio);
          window.removeEventListener('keydown', unlockAudio);
          window.removeEventListener('touchstart', unlockAudio);
        }
      };

      if (typeof window !== 'undefined') {
        window.addEventListener('click', unlockAudio, { passive: true, once: true });
        window.addEventListener('keydown', unlockAudio, { passive: true, once: true });
        window.addEventListener('touchstart', unlockAudio, { passive: true, once: true });
      }
    } catch (e) {}
  }

  public playNotificationSound(convId?: string | number): void {
    if (this.isMuted()) return;
    if (convId !== undefined) {
      const conv = this.conversations$.value.find(c => String(c.id) === String(convId))
        || (this.activeConversation$.value && String(this.activeConversation$.value.id) === String(convId) ? this.activeConversation$.value : null);
      if (conv?.is_muted) return;
    }

    // روش ۱: استفاده از Web Audio API با ملودی سه‌گانه واضح
    try {
      if (!this.audioCtx) this.initAudio();
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }
      if (this.audioCtx && this.audioCtx.state === 'running') {
        const now = this.audioCtx.currentTime;
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(659.25, now); // E5
        osc.frequency.exponentialRampToValueAtTime(880, now + 0.1); // A5
        osc.frequency.exponentialRampToValueAtTime(1046.50, now + 0.22); // C6

        gain.gain.setValueAtTime(0.4, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.4);

        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.4);
        return;
      }
    } catch (e) {}

    // روش ۲ (Fallback): پخش با آبجکت صوتی مرورگر
    try {
      const audio = new Audio("data:audio/wav;base64,UklGRnoGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoGAACBhYqFbF1fdJivrJBhNjVgodDbqWE1MV2U2/DCiFcxK12c5vfVpFw0LVmN4PLm1Lp9UDcsV3/b8evhwG09MEl73fLz7OG4akEvUGrV8vj17NmwYDYtT23M7/n8+Pfy361kPS9McsPt+Pn69+/er2E4LlVywOz3+fv58NmsZDsuTHG/6/X1+Pn0469bNCxSbb/m7/b19fLYqF8yKlBt");
      audio.volume = 0.5;
      audio.play().catch(() => {});
    } catch (e) {}
  }

  public async requestNotificationPermission(): Promise<void> {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'default') {
        await Notification.requestPermission();
      }
    }
  }

  private showBrowserNotification(title: string, body: string): void {
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(title, {
          body: body,
          icon: '/favicon.ico'
        });
      } catch (e) {}
    }
  }
}
