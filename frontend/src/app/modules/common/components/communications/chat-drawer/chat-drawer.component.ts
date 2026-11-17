import { Component, OnInit, OnDestroy, inject, input, signal, computed, effect, ViewChild, ElementRef, AfterViewChecked, HostListener, Injector, afterNextRender, untracked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule, FormControl } from '@angular/forms';
import { NgPersianDatepickerModule } from 'ng-persian-datepicker';
import { Router, ActivatedRoute, NavigationEnd } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { Subscription, firstValueFrom } from 'rxjs';
import { reminderPresets, ReminderPreset, pickedDateTime } from './chat-reminder-presets';
import { ChatTaskFormComponent } from '../chat-task-form/chat-task-form.component';
import { ChatTask, ChatTasksService, chatTaskLabel } from '../../../../../core/services/chat-tasks.service';
import { ChatReminder, CommunicationService, Conversation, ChatMessage, UserShort, ConversationMember, ReadStatus, MessageAttachment, MessageReactionSummary, ReactorItem, chatOnlineOnlyText } from '../../../../../core/services/communication.service';
import { DocumentPreviewComponent, DocumentPreviewSource } from '../../../../../shared/components/document-preview/document-preview.component';
import { StateService } from '../../../../../core/services/state.service';
import { AuthService } from '../../../../../core/auth/auth.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { ChatEmojiPickerComponent } from '../chat-emoji-picker/chat-emoji-picker.component';
import { ChatMessageMenuComponent } from '../chat-message-menu/chat-message-menu.component';
import { ChatForwardModalComponent } from '../chat-forward-modal/chat-forward-modal.component';
import { ChatPinnedBarComponent } from '../chat-pinned-bar/chat-pinned-bar.component';
import { ApiService } from '../../../../../core/api/api.service';
import { saveBlob, FileOutputService } from '../../../../../core/platform/file-output';
import { ConfigApiService } from '../../../../../core/api/config-api.service';
import { HttpContext } from '@angular/common/http';
import { getChatThumb, putChatThumb } from './chat-thumb-cache';
import { getChatAudio, putChatAudio } from './chat-audio-cache';
import { viewedFiles } from '../../../../../core/services/offline/viewed-file-cache';
import { SKIP_OFFLINE } from '../../../../../core/interceptors/offline.interceptor';
import { SKIP_GLOBAL_ERROR_TOAST } from '../../../../../core/error/error.interceptor';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';
import { isServerUnreachable } from '../../../../../core/services/server-reachability';
import { isNativePlatform } from '../../../../../core/platform/platform';
import { formatFileSizeFa } from '../../../../../core/utils/file-size';

/** بخشی از متن پیام: متن ساده یا نشانی http/https */
export interface TextSegment { url: boolean; text: string }

/** عنصر فهرست پیام‌ها: جداکنندهٔ روز یا پیام */
export type ChatItem =
  | { kind: 'sep'; key: string; label: string }
  | { kind: 'msg'; key: string; msg: ChatMessage };

/** نوع نمایشی پیوست */
export type AttachmentKind = 'image' | 'pdf' | 'word' | 'excel' | 'text' | 'audio' | 'file';

/** فایل انتخاب‌شده پیش از ارسال */
export interface PickedFile {
  key: string;
  file: File;
  kind: 'image' | 'pdf' | 'audio' | 'file';
  /** blob عکس یا data URL صفحهٔ اول PDF؛ null یعنی کارت فایل */
  previewUrl: string | null;
}

/** پیوست همراه پیام مبدأش (برای گالری و تب «رسانه و فایل‌ها») */
export interface MediaEntry { msg: ChatMessage; att: MessageAttachment }

/** پسوندهای مجاز؛ باید با accept ورودی فایل و ALLOWED_EXTENSIONS در backend/core/communications/previews.py یکی بماند */
export const CHAT_ALLOWED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf', '.xlsx', '.xls', '.doc', '.docx', '.txt', '.csv', '.webm', '.ogg', '.m4a'];
/** بیشترین تعداد فایل در یک پیام */
export const CHAT_MAX_FILES = 10;
/** سقف پیش‌فرض حجم هر فایل (مگابایت)؛ تا رسیدن تنظیم سرور (chat_max_upload_mb) یا در حالت آفلاین */
export const CHAT_DEFAULT_MAX_FILE_MB = 100;
/** Same as DELETE_FOR_EVERYONE_WINDOW in backend communications/access.py (48 h) */
export const DELETE_FOR_EVERYONE_WINDOW_MS = 48 * 60 * 60 * 1000;

/**
 * قالب‌بندی زمان آخرین بازدید به صورت تقریبی و فارسی (فاز ۷، تصمیم ۶ طرح):
 * ۱. آنلاین
 * ۲. آخرین بازدید اخیراً (< ۲ دقیقه یا بدون تاریخ)
 * ۳. آخرین بازدید امروز ساعت HH:MM (ارقام فارسی fa-IR)
 * ۴. آخرین بازدید دیروز
 * ۵. آخرین بازدید این هفته (< ۷ روز)
 * ۶. آخرین بازدید مدتی پیش (>= ۷ روز)
 */
export function formatLastSeen(isOnline: boolean, lastSeenIso?: string | null, nowMs?: number): string {
  if (isOnline) {
    return 'آنلاین';
  }
  if (!lastSeenIso) {
    return 'آخرین بازدید اخیراً';
  }
  const now = new Date(nowMs ?? Date.now());
  const target = new Date(lastSeenIso);
  if (isNaN(target.getTime())) {
    return 'آخرین بازدید اخیراً';
  }
  const diffSec = (now.getTime() - target.getTime()) / 1000;
  if (diffSec < 120) {
    return 'آخرین بازدید اخیراً';
  }

  // بررسی همان روز تقویمی (به وقت محلی/ایران)
  const isSameDay =
    now.getFullYear() === target.getFullYear() &&
    now.getMonth() === target.getMonth() &&
    now.getDate() === target.getDate();

  if (isSameDay) {
    const timeStr = target.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
    return `آخرین بازدید امروز ساعت ${timeStr}`;
  }

  // بررسی روز قبل (دیروز تقویمی)
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYesterday =
    yesterday.getFullYear() === target.getFullYear() &&
    yesterday.getMonth() === target.getMonth() &&
    yesterday.getDate() === target.getDate();

  if (isYesterday) {
    return 'آخرین بازدید دیروز';
  }

  // درون ۷ روز اخیر
  if (diffSec < 7 * 86400) {
    return 'آخرین بازدید این هفته';
  }

  // بیش از ۷ روز
  return 'آخرین بازدید مدتی پیش';
}

@Component({
  selector: 'app-chat-drawer',
  standalone: true,
  imports: [CommonModule, FormsModule, ReactiveFormsModule, NgPersianDatepickerModule, SvgIconDirective, ActionButtonComponent, DocumentPreviewComponent, ChatEmojiPickerComponent, ChatMessageMenuComponent, ChatForwardModalComponent, ChatPinnedBarComponent, ChatTaskFormComponent],
  templateUrl: './chat-drawer.component.html',
  styleUrls: ['./chat-drawer.component.css']
})
export class ChatDrawerComponent implements OnInit, OnDestroy, AfterViewChecked {
  public readonly mode = input<'drawer' | 'page'>('drawer');

  /** صفحهٔ «همکاران» (شروع گفتگو و ساخت گروه) از دکمهٔ کنار صافی گفتگوها باز می‌شود */
  openContacts(): void {
    this.searchQuery.set('');
    this.searchOpen.set(false);
    this.activeTab.set('contacts');
  }

  /** جستجوی فهرست گفتگوها فقط با دکمهٔ جستجو باز می‌شود تا بالای فهرست یک ردیف بماند */
  toggleSearch(): void {
    const open = !this.searchOpen();
    this.searchOpen.set(open);
    if (!open) this.searchQuery.set('');
  }
  private readonly fileOutput = inject(FileOutputService);
  public readonly canShare = this.fileOutput.canShareFiles();
  /** «اشتراک» در منوی پیام: فقط وقتی دستگاه پشتیبانی کند */
  public readonly canShareText = this.fileOutput.canShareText();
  /** صفحهٔ لمسی یا اپ گوشی: «انتخاب متن» در منو، چون نگه داشتن انگشت منو را باز می‌کند */
  public readonly isTouchDevice = isNativePlatform()
    || (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches);
  /** متن انتخاب‌شده درون حباب پیامی که منویش باز است */
  public readonly menuSelection = signal<string>('');
  /** پیامی که برگهٔ «انتخاب متن» برایش باز است */
  public readonly selectTextMsg = signal<ChatMessage | null>(null);
  public commService = inject(CommunicationService);
  private state = inject(StateService);
  private auth = inject(AuthService);
  private toast = inject(ToastService);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private api = inject(ApiService);
  private configApi = inject(ConfigApiService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private http = inject(HttpClient);
  private injector = inject(Injector);
  public pendingRouteConvId: string | null = null;
  /** سقف مؤثر حجم هر فایل به مگابایت (تنظیم سرور، پیش‌فرض ۱۰۰) */
  public maxUploadMb = signal<number>(CHAT_DEFAULT_MAX_FILE_MB);
  /** زمان فعلی برای بروزرسانی برچسب آخرین بازدید تقریبی (هر ۱ دقیقه) */
  public lastSeenNow = signal<number>(Date.now());
  public previewVersion = signal<number>(0);
  private lastSeenTimer: ReturnType<typeof setInterval> | null = null;
  private sub = new Subscription();
  /** پیش‌نمایش عکس پیوست‌ها (blob با توکن، چون <img> هدر Authorization نمی‌فرستد) */
  private attachmentPreviews = new Map<string, string | null>();

  @ViewChild('messagesScrollContainer') private messagesScrollContainer!: ElementRef;

  public activeTab = signal<'conversations' | 'contacts' | 'chat'>('conversations');
  public conversations = signal<Conversation[]>([]);
  public activeConv = signal<Conversation | null>(null);
  /** پوسته‌ها می‌دانند کاربر داخل گفت‌وگوست یا فهرست؛ نوار تب‌های پایین موبایل داخل گفت‌وگو پنهان می‌شود */
  private readonly syncActiveConversation = effect(() => {
    this.commService.hasActiveConversation.set(
      (this.mode() === 'page' || this.commService.isChatDrawerOpen()) &&
      this.activeTab() === 'chat' &&
      this.activeConv() !== null
    );
  });
  public messages = signal<ChatMessage[]>([]);
  public contacts = signal<UserShort[]>([]);
  
  public searchQuery = signal<string>('');
  public searchOpen = signal<boolean>(false);
  /** صافی فهرست گفتگوها: همه، شخصی یا گروه */
  public convFilter = signal<'all' | 'direct' | 'group'>('all');
  readonly convFilters: { id: 'all' | 'direct' | 'group'; label: string }[] = [
    { id: 'all', label: 'همه' },
    { id: 'direct', label: 'شخصی' },
    { id: 'group', label: 'گروه' },
  ];
  public messageInputText: string = '';
  public isSending = signal<boolean>(false);
  public isTyping = signal<boolean>(false);
  public typingUserText = signal<string>('');
  /** فایل‌های انتخاب‌شده پیش از ارسال، با پیش‌نمایش (عکس واقعی یا صفحهٔ اول PDF) */
  public pickedFiles = signal<PickedFile[]>([]);
  /** فایلی روی کشو کشیده شده و هنوز رها نشده است */
  public dragOver = signal<boolean>(false);
  private pickSeq = 0;
  /** نشانی blob فایل کامل پیوست‌ها برای لایت‌باکس (با توکن دریافت می‌شود) */
  private attachmentFull = new Map<string, Promise<string>>();
  private fullBlobUrls: string[] = [];

  @ViewChild('docPreview') private docPreview?: DocumentPreviewComponent;
  public isLoadingOlder = signal<boolean>(false);
  public hasMoreMessages = signal<boolean>(true);

  // ─── گروه‌ها ───
  public canCreateGroup = signal<boolean>(false);
  public createOpen = signal<boolean>(false);
  public groupTitle = signal<string>('');
  public pickerSearch = signal<string>('');
  public pickedIds = signal<number[]>([]);
  public groupBusy = signal<boolean>(false);
  public groupError = signal<string>('');
  public infoOpen = signal<boolean>(false);
  public members = signal<ConversationMember[]>([]);
  public membersLoading = signal<boolean>(false);
  public membersError = signal<boolean>(false);
  public renaming = signal<boolean>(false);
  public renameText = signal<string>('');
  public addOpen = signal<boolean>(false);
  /** تأیید دومرحله‌ای: حذف عضو یا ترک گروه */
  public confirmAction = signal<{ kind: 'remove'; member: ConversationMember } | { kind: 'leave' } | null>(null);

  // ─── واکنش‌ها (فاز ۴) ───
  public readonly reactorsModalMsg = signal<ChatMessage | null>(null);
  public readonly reactorsList = signal<ReactorItem[]>([]);
  public readonly isLoadingReactors = signal<boolean>(false);
  public readonly selectedReactorEmojiFilter = signal<string | null>(null);

  public readonly filteredReactors = computed(() => {
    const list = this.reactorsList();
    const filter = this.selectedReactorEmojiFilter();
    if (!filter) return list;
    return list.filter(item => item.emoji === filter);
  });

  private infoReturnFocus: HTMLElement | null = null;

  private static readonly SENDER_COLORS = [
    'text-rose-600',
    'text-emerald-700',
    'text-amber-700',
    'text-sky-700',
    'text-violet-600',
    'text-teal-600',
  ];

  private typingTimeout: any = null;
  private typingIndicatorClearTimer: any = null;

  // ─── منوی پیام، پاسخ، ویرایش، حذف ───
  /** شناسهٔ پیامی که منویش باز است */
  public menuFor = signal<string | null>(null);
  /** جهت باز شدن منوی پیام تا کامل درون کادر پیام‌ها دیده شود */
  public menuPlacement = signal<{ up: boolean; flipX: boolean }>({ up: false, flipX: false });
  public replyTo = signal<ChatMessage | null>(null);
  public editing = signal<ChatMessage | null>(null);
  public deleteTarget = signal<ChatMessage | null>(null);
  public deleteBusy = signal<boolean>(false);

  // ─── فاز ۳: تعاملات تلگرامی، انتخاب چندتایی، پیش‌نویس، شکلک‌ها ───
  public emojiPickerOpen = signal<boolean>(false);
  public selectedMessageIds = signal<string[]>([]);
  public isSelectionMode = computed(() => this.selectedMessageIds().length > 0);
  public selectedMessageCount = computed(() => this.selectedMessageIds().length);
  public isBulkDeleteOpen = signal<boolean>(false);
  public canDeleteSelectedMessages = computed(() => {
    if (!this.isOnline()) return false;
    const selectedIds = this.selectedMessageIds();
    if (!selectedIds.length || selectedIds.length > 20) return false;
    const allMsgs = this.messages();
    const selectedMsgs = allMsgs.filter(m => selectedIds.includes(String(m.id)));
    if (selectedMsgs.length !== selectedIds.length) return false;
    return selectedMsgs.every(m => this.canDelete(m));
  });
  /** «حذف برای همه» در حذف گروهی فقط وقتی که برای همهٔ پیام‌های انتخاب‌شده مجاز باشد */
  public canDeleteSelectedForEveryone = computed(() => {
    const selectedIds = this.selectedMessageIds();
    const selectedMsgs = this.messages().filter(m => selectedIds.includes(String(m.id)));
    return selectedMsgs.length > 0 && selectedMsgs.every(m => this.canDeleteForEveryone(m));
  });
  public highlightedMessageId = signal<string | null>(null);
  private highlightTimer: any = null;
  public swipingMsgId = signal<string | null>(null);
  public swipeDelta = signal<number>(0);
  public draftVersion = signal<number>(0);

  // ─── بازارسال (فاز ۵) ───
  public isForwardModalOpen = signal<boolean>(false);
  public messagesToForward = signal<ChatMessage[]>([]);

  private pointerStartX = 0;
  private pointerStartY = 0;
  private pointerActive = false;
  private pointerDirectionLocked = false;
  private pointerIsHorizontalSwipe = false;
  private pointerCancelled = false;
  private longPressTimer: any = null;
  private longPressTriggered = false;
  private hapticTriggered = false;

  // ─── اسکرول ───
  /** نمایش دکمهٔ شناور «پیام جدید» وقتی کاربر بالاتر است */
  public showNewBtn = signal<boolean>(false);
  /** تا رسیدن اولین پیام‌های گفتگوی تازه باز شده، به پایین می‌رود */
  private openedFresh = false;
  private lastMsgKey = '';
  private restoreScroll: { height: number; top: number } | null = null;

  /** فهرست نمایشی: پیام‌ها همراه جداکنندهٔ روز */
  public items = computed<ChatItem[]>(() => {
    const out: ChatItem[] = [];
    let lastDay = '';
    for (const m of this.messages()) {
      const day = this.dayKey(m.created_at);
      if (day && day !== lastDay) {
        out.push({ kind: 'sep', key: 'sep-' + day, label: this.dayLabel(m.created_at) });
        lastDay = day;
      }
      out.push({ kind: 'msg', key: m.id || m.client_temp_id || '', msg: m });
    }
    return out;
  });

  private linkCache = new Map<string, TextSegment[]>();

  ngOnInit(): void {
    const whId = this.state.appState.activeWarehouseId === 'ALL' ? undefined : Number(this.state.appState.activeWarehouseId);
    this.commService.ensureConnected(whId);
    this.commService.refreshPresence();
    this.commService.loadConversations(whId);
    this.loadContacts(whId);
    this.lastSeenTimer = setInterval(() => {
      this.lastSeenNow.set(Date.now());
    }, 60000);
    this.commService.getCapabilities()
      .then(c => this.canCreateGroup.set(!!c?.can_create_group))
      .catch(() => this.canCreateGroup.set(false));
    // سقف حجم فایل از تنظیم سرور؛ بدون پاسخ (آفلاین) همان ۱۰۰ مگابایت می‌ماند
    this.sub.add(this.configApi.getPublicConfig().subscribe({
      next: (cfg) => {
        const mb = Number(cfg?.chat_max_upload_mb);
        if (Number.isFinite(mb) && mb >= 1 && mb <= 100) this.maxUploadMb.set(Math.floor(mb));
      },
      error: () => { /* سقف پیش‌فرض می‌ماند */ }
    }));

    // رویدادهای عضویت گروه
    this.sub.add(
      this.commService.membershipEvents$.subscribe(ev => {
        const active = this.activeConv();
        if (!active || String(active.id) !== String(ev.conversationId)) return;
        if (ev.type === 'removed') {
          this.infoOpen.set(false);
          this.confirmAction.set(null);
          this.activeConv.set(null);
          this.activeTab.set('conversations');
          this.toast.show('warning', 'شما از گروه حذف شدید');
        } else if (this.infoOpen()) {
          void this.loadMembers();
        }
      })
    );

    // بستن کشوی شناور در مسیر /app/chat
    if (this.mode() === 'drawer') {
      if (this.isOnChatPage()) {
        this.commService.isChatDrawerOpen.set(false);
      }
      this.sub.add(
        this.router.events.subscribe(ev => {
          if (ev instanceof NavigationEnd && this.isOnChatPage()) {
            this.commService.isChatDrawerOpen.set(false);
          }
        })
      );
    }

    // اشتراک در مکالمات
    this.sub.add(
      this.commService.conversations$.subscribe(convs => {
        this.conversations.set(convs);
        if (this.mode() === 'page' && this.pendingRouteConvId) {
          const found = convs.find(c => String(c.id) === String(this.pendingRouteConvId));
          if (found) {
            this.pendingRouteConvId = null;
            this.hasMoreMessages.set(true);
            void this.commService.openConversation(found);
          }
        }
      })
    );

    // اشتراک در مکالمه فعال
    this.sub.add(
      this.commService.activeConversation$.subscribe(conv => {
        this.activeConv.set(conv);
        if (conv) {
          this.activeTab.set('chat');
          if (!this.lastConvId || this.lastConvId !== String(conv.id)) {
            this.stashDraft();
            this.openedFresh = true;
            this.lastMsgKey = '';
            this.showNewBtn.set(false);
            this.replyTo.set(null);
            this.editing.set(null);
            this.menuFor.set(null);
            this.messageInputText = '';
            this.restoreDraft(String(conv.id));
          }
          this.lastConvId = String(conv.id);
        } else {
          this.stashDraft();
          this.lastConvId = '';
        }
      })
    );

    // هماهنگی شناسهٔ گفتگوی فعال با نشانی اینترنتی در حالت صفحه
    if (this.mode() === 'page') {
      this.commService.isChatDrawerOpen.set(false);
      this.sub.add(
        this.route.paramMap.subscribe(params => {
          const id = params.get('id');
          if (id) {
            void this.handleRouteConversationId(id);
          } else {
            this.pendingRouteConvId = null;
            const cur = this.activeConv() || this.commService.activeConversation$.value;
            if (cur) {
              this.commService.leaveConversation(cur.id);
              this.commService.activeConversation$.next(null);
              this.activeConv.set(null);
              this.activeTab.set('conversations');
            }
          }
        })
      );
    }

    // اشتراک در پیام‌های پیام‌رسان
    this.sub.add(
      this.commService.activeMessages$.subscribe(msgs => {
        this.onMessagesChanged(msgs);
      })
    );

    // اشتراک در وضعیت در حال تایپ با تایم‌اوت خودکار ۳ ثانیه‌ای
    this.sub.add(
      this.commService.typingUser$.subscribe(data => {
        const active = this.activeConv();
        if (active && String(active.id) === String(data.conversation_id)) {
          if (data.is_typing) {
            this.typingUserText.set(`${data.username} در حال نوشتن...`);
            if (this.typingIndicatorClearTimer) clearTimeout(this.typingIndicatorClearTimer);
            this.typingIndicatorClearTimer = setTimeout(() => {
              this.typingUserText.set('');
            }, 3000);
          } else {
            if (this.typingIndicatorClearTimer) clearTimeout(this.typingIndicatorClearTimer);
            this.typingUserText.set('');
          }
        }
      })
    );
  }

  private lastConvId = '';

  /** تغییر فهرست پیام‌ها: فقط وقتی کاربر پایین است (یا پیام از خودش است) به پایین می‌رود */
  private onMessagesChanged(msgs: ChatMessage[]): void {
    this.messages.set(msgs);
    this.prefetchAudios(msgs);
    if (this.isLoadingOlder()) return; // بعد از افزودن پیام‌های قدیمی، جای اسکرول حفظ می‌شود
    const last = msgs.length ? msgs[msgs.length - 1] : null;
    const key = last ? String(last.id || last.client_temp_id || '') : '';
    const changedTail = key !== this.lastMsgKey;
    this.lastMsgKey = key;
    if (this.openedFresh && msgs.length > 0) {
      this.openedFresh = false;
      this.requestScrollBottom(true);
      return;
    }
    if (!changedTail || !last) return;
    if (last.is_me || this.isNearBottom()) {
      this.requestScrollBottom();
    } else if (!last.is_system) {
      this.showNewBtn.set(true);
    }
  }

  /** پیش‌دریافت آرام پیام‌های صوتی در پس‌زمینه تا در صورت قطع شبکه در انبار یا اندروید، آماده پخش باشند */
  private prefetchAudios(msgs: ChatMessage[]): void {
    if (!NetworkStatusService.getInstance().isOnline) return;
    const uid = this.currentUserId();
    if (!uid) return;
    for (const msg of msgs) {
      for (const att of msg.attachments || []) {
        if (this.attachmentKind(att) === 'audio' && att.id && att.download_url) {
          const id = String(att.id);
          if (this.attachmentFull.has(id)) continue;
          void getChatAudio(uid, id).then((cached) => {
            if (!cached && NetworkStatusService.getInstance().isOnline) {
              const context = new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true);
              firstValueFrom(this.api.download(this.apiPath(att.download_url || ''), undefined, { context }))
                .then((blob) => {
                  void putChatAudio(uid, id, blob);
                })
                .catch(() => {});
            }
          });
        }
      }
    }
  }

  private isNearBottom(): boolean {
    const el = this.messagesScrollContainer?.nativeElement as HTMLElement | undefined;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= 120;
  }

  public onThreadScroll(): void {
    const el = this.messagesScrollContainer?.nativeElement as HTMLElement | undefined;
    if (!el || this.activeTab() !== 'chat') return;
    if (this.isNearBottom()) this.showNewBtn.set(false);
    if (el.scrollTop < 40 && this.hasMoreMessages() && !this.isLoadingOlder() && this.messages().length >= 30) {
      void this.loadOlder();
    }
  }

  public jumpToNew(): void {
    this.showNewBtn.set(false);
    this.scrollToBottom();
  }

  ngAfterViewChecked(): void {
    if (this.restoreScroll) {
      const el = this.messagesScrollContainer?.nativeElement as HTMLElement | undefined;
      if (el) el.scrollTop = this.restoreScroll.top + (el.scrollHeight - this.restoreScroll.height);
      this.restoreScroll = null;
    }
  }

  private isExpandingToPage = false;

  ngOnDestroy(): void {
    this.stashDraft();
    // پیش از خالی کردن گفتگوی فعال: وگرنه اشتراک گفتگو دوباره پیش‌نویس را بی فایل ذخیره می‌کند و فایل‌های انتخاب‌شده گم می‌شوند
    this.sub.unsubscribe();
    const preserveActiveConv =
      this.isExpandingToPage ||
      (this.mode() === 'page' && this.commService.isChatDrawerOpen());
    if (!preserveActiveConv) {
      this.commService.hasActiveConversation.set(false);
      const cur = this.activeConv();
      if (cur) {
        this.commService.leaveConversation(cur.id);
        this.commService.activeConversation$.next(null);
      }
    }
    this.attachmentPreviews.forEach((u) => { if (u) URL.revokeObjectURL(u); });
    this.attachmentPreviews.clear();
    this.fullBlobUrls.forEach((u) => URL.revokeObjectURL(u));
    this.fullBlobUrls = [];
    this.attachmentFull.clear();
    if (this.typingTimeout) clearTimeout(this.typingTimeout);
    if (this.typingIndicatorClearTimer) clearTimeout(this.typingIndicatorClearTimer);
    if (this.lastSeenTimer) {
      clearInterval(this.lastSeenTimer);
      this.lastSeenTimer = null;
    }
    if (this.audioEl) { this.audioEl.pause(); this.audioEl.removeAttribute('src'); this.audioEl = null; }
  }

  private scrollToBottom(instant = false): void {
    try {
      if (this.messagesScrollContainer) {
        const el = this.messagesScrollContainer.nativeElement;
        el.scrollTo({
          top: el.scrollHeight,
          behavior: instant ? 'auto' : 'smooth'
        });
      }
    } catch (err) {}
  }

  /**
   * پایین رفتن بعد از رندر بعدی، وقتی پیام‌ها واقعاً در DOM هستند.
   * ngAfterViewChecked برای این کار قابل اتکا نیست: تغییر سیگنال پیام‌ها فقط نمای همین کامپوننت را تازه می‌کند
   * و هوک تا رویداد بعدی (مثلاً یک کلیک) اجرا نمی‌شد. باز کردن گفتگو بی‌انیمیشن است؛ اسکرول نرم روی رشتهٔ بلند
   * با تغییر ارتفاع محتوا وسط راه قطع می‌شد.
   */
  private requestScrollBottom(instant = false): void {
    afterNextRender(() => this.scrollToBottom(instant), { injector: this.injector });
  }

  private async loadContacts(warehouseId?: number): Promise<void> {
    try {
      const users = await this.commService.getContacts(warehouseId);
      this.contacts.set(users);
    } catch (e) {}
  }

  public selectConversation(conv: Conversation): void {
    this.hasMoreMessages.set(true);
    this.commService.openConversation(conv);
    if (this.mode() === 'page') {
      this.router.navigate(['/app/chat', conv.id]);
    }
  }

  public async loadOlder(): Promise<void> {
    const conv = this.activeConv();
    if (!conv || this.isLoadingOlder() || !this.hasMoreMessages()) return;

    // پیام‌های محلیِ «در انتظار»/«ناموفق» روی سرور نیستند؛ قدیمی‌ترین پیام واقعی مرجع است
    const beforeId = this.commService.oldestServerMessageId();
    if (beforeId === null) return;
    this.isLoadingOlder.set(true);
    const el = this.messagesScrollContainer?.nativeElement as HTMLElement | undefined;
    if (el) this.restoreScroll = { height: el.scrollHeight, top: el.scrollTop };
    let addedCount = 0;
    try {
      const older = await this.commService.loadOlderMessages(conv.id, beforeId, 30);
      addedCount = older.length;
      if (older.length < 30) {
        this.hasMoreMessages.set(false);
      }
    } finally {
      this.isLoadingOlder.set(false);
      // فقط در صورتی که پیامی اضافه نشده باشد، restoreScroll باطل می‌شود؛ در غیر اینصورت تا ngAfterViewChecked حفظ می‌شود
      if (addedCount === 0) this.restoreScroll = null;
    }
  }

  // ─── متن پیام: لینک‌ها بدون innerHTML ───
  public segments(text?: string | null): TextSegment[] {
    const t = text || '';
    const hit = this.linkCache.get(t);
    if (hit) return hit;
    const out: TextSegment[] = [];
    const re = /https?:\/\/[^\s<>"']+/gi;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(t)) !== null) {
      let url = m[0];
      // نشانه‌گذاری انتهای جمله جزو نشانی نیست
      const trimmed = url.replace(/[.,;:!?)\]}،؛؟]+$/u, '');
      url = trimmed;
      let ok = false;
      try { const u = new URL(url); ok = u.protocol === 'http:' || u.protocol === 'https:'; } catch { ok = false; }
      if (!ok) continue;
      if (m.index > last) out.push({ url: false, text: t.slice(last, m.index) });
      out.push({ url: true, text: url });
      last = m.index + url.length;
      re.lastIndex = last;
    }
    if (last < t.length) out.push({ url: false, text: t.slice(last) });
    if (this.linkCache.size > 300) this.linkCache.clear();
    this.linkCache.set(t, out);
    return out;
  }

  // ─── جداکنندهٔ روز ───
  public dayKey(iso?: string): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  }

  public dayLabel(iso?: string): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const now = new Date();
    if (this.dayKey(iso) === this.dayKey(now.toISOString())) return 'امروز';
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (this.dayKey(iso) === this.dayKey(y.toISOString())) return 'دیروز';
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { year: 'numeric', month: 'long', day: 'numeric' }).format(d);
  }

  // ─── فاز ۲: ارزیابی پیام خودی، آخرین پیام و دسته‌بندی پیام‌های پشت سر هم ───
  public isOwnMessage(msg: ChatMessage): boolean {
    return !!msg.is_me;
  }

  public isLastMessageMine(conv: Conversation): boolean {
    const lm = conv.last_message;
    if (!lm) return false;
    if (lm.sender_name === 'شما') return true;
    const user = this.auth.user();
    if (!user) return false;
    const myName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username;
    return lm.sender_name === myName || lm.sender_name === user.username;
  }

  private extractMsg(item: ChatItem | ChatMessage | undefined): ChatMessage | null {
    if (!item) return null;
    if ('kind' in item) {
      return item.kind === 'msg' ? item.msg : null;
    }
    return item as ChatMessage;
  }

  /** پیام اول در یک گروه از پیام‌های پیاپی فرستنده (فاصله زمانی کمتر از ۵ دقیقه در همان روز) */
  public isFirstInGroup(list: (ChatItem | ChatMessage)[], index: number): boolean {
    if (!list || index < 0 || index >= list.length) return false;
    const current = this.extractMsg(list[index]);
    if (!current || current.is_system) return false;

    if (index === 0) return true;
    const prev = this.extractMsg(list[index - 1]);
    if (!prev || prev.is_system) return true;

    const currSender = current.sender !== undefined ? String(current.sender) : (current.is_me ? 'me' : '');
    const prevSender = prev.sender !== undefined ? String(prev.sender) : (prev.is_me ? 'me' : '');
    if (!currSender || currSender !== prevSender) return true;
    if (!!current.is_me !== !!prev.is_me) return true;

    if (this.dayKey(current.created_at) !== this.dayKey(prev.created_at)) return true;

    const tCurr = new Date(current.created_at).getTime();
    const tPrev = new Date(prev.created_at).getTime();
    if (isNaN(tCurr) || isNaN(tPrev)) return true;
    return Math.abs(tCurr - tPrev) >= 5 * 60 * 1000;
  }

  /** پیام آخر در یک گروه از پیام‌های پیاپی فرستنده (حباب دم‌دار و آواتار) */
  public isLastInGroup(list: (ChatItem | ChatMessage)[], index: number): boolean {
    if (!list || index < 0 || index >= list.length) return false;
    const current = this.extractMsg(list[index]);
    if (!current || current.is_system) return false;

    if (index === list.length - 1) return true;
    const next = this.extractMsg(list[index + 1]);
    if (!next || next.is_system) return true;

    const currSender = current.sender !== undefined ? String(current.sender) : (current.is_me ? 'me' : '');
    const nextSender = next.sender !== undefined ? String(next.sender) : (next.is_me ? 'me' : '');
    if (!currSender || currSender !== nextSender) return true;
    if (!!current.is_me !== !!next.is_me) return true;

    if (this.dayKey(current.created_at) !== this.dayKey(next.created_at)) return true;

    const tCurr = new Date(current.created_at).getTime();
    const tNext = new Date(next.created_at).getTime();
    if (isNaN(tCurr) || isNaN(tNext)) return true;
    return Math.abs(tNext - tCurr) >= 5 * 60 * 1000;
  }

  // ─── منوی پیام ───
  public isOnline(): boolean {
    return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  }

  /** فقط پیام‌های واقعی (نه موقت/ناموفق/سیستمی) منو دارند */
  public hasMenu(msg: ChatMessage): boolean {
    return !msg.is_system && !msg.is_pending && msg.delivery_status !== 'failed' && Number.isFinite(Number(msg.id)) && !String(msg.id).startsWith('temp-');
  }

  public canReply(): boolean {
    return this.activeConv()?.can_post !== false;
  }

  public canEdit(msg: ChatMessage): boolean {
    if (!msg.is_me || !msg.text || !msg.editable_until) return false;
    const until = Date.parse(msg.editable_until);
    return Number.isFinite(until) && Date.now() < until;
  }

  /** «حذف برای من» همیشه و برای هر پیام ثبت‌شده ممکن است (چ۳)؛ پنجرهٔ حذف دکمه‌ها را می‌چیند */
  public canDelete(msg: ChatMessage): boolean {
    return !msg.is_pending && !String(msg.id).startsWith('temp-');
  }

  private isSentByMe(msg: ChatMessage): boolean {
    const uid = this.currentUserId();
    return !!msg.is_me || (uid !== null && msg.sender !== undefined && Number(msg.sender) === uid);
  }

  /** همان قاعدهٔ سرور (access.py): مالک/مدیر گروه بی مهلت، فرستنده تا ۴۸ ساعت، مدیر کل در گفتگوی غیرخصوصی */
  public canDeleteForEveryone(msg: ChatMessage): boolean {
    if (!this.canDelete(msg)) return false;
    if (this.isGroup() && this.canManage()) return true;
    if (this.isSentByMe(msg)) {
      const sent = Date.parse(msg.created_at);
      if (Number.isFinite(sent) && Date.now() - sent <= DELETE_FOR_EVERYONE_WINDOW_MS) return true;
    }
    return this.auth.user()?.is_superuser === true && this.activeConv()?.conv_type !== 'direct';
  }

  public toggleMenu(msg: ChatMessage, ev?: Event): void {
    ev?.stopPropagation();
    const id = String(msg.id);
    if (this.menuFor() === id) { this.menuFor.set(null); return; }
    this.menuSelection.set(this.selectionInBubble(id));
    this.menuPlacement.set({ up: false, flipX: false });
    this.menuFor.set(id);
    setTimeout(() => this.fitMenu(id), 0);
  }

  /** اگر منو از پایین یا کنار کادر پیام‌ها بیرون بزند، به بالا یا سوی دیگر برمی‌گردد و در دید می‌آید */
  private fitMenu(id: string): void {
    if (this.menuFor() !== id) return;
    const box = this.messagesScrollContainer?.nativeElement as HTMLElement | undefined;
    const menu = box?.querySelector(`[data-msg-menu-root="${id.replace(/[^0-9a-zA-Z_-]/g, '')}"] [data-testid="msg-menu"]`) as HTMLElement | null;
    if (!box || !menu?.getBoundingClientRect) return;
    const b = box.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    const trigger = (menu.parentElement as HTMLElement).getBoundingClientRect();
    const up = m.bottom > b.bottom && trigger.top - b.top > b.bottom - trigger.bottom;
    const flipX = m.left < b.left || m.right > b.right;
    this.menuPlacement.set({ up, flipX });
    setTimeout(() => {
      if (this.menuFor() !== id) return;
      (box.querySelector(`[data-msg-menu-root="${id.replace(/[^0-9a-zA-Z_-]/g, '')}"] [data-testid="msg-menu"]`) as HTMLElement | null)
        ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }, 0);
  }

  @HostListener('document:click', ['$event'])
  onDocClick(ev: Event): void {
    const t = ev.target as HTMLElement | null;
    if (this.menuFor() !== null) {
      const root = t?.closest?.('[data-msg-menu-root]');
      if (!root || root.getAttribute('data-msg-menu-root') !== this.menuFor()) {
        this.menuFor.set(null);
      }
    }
    if (this.emojiPickerOpen()) {
      if (!t?.closest('[data-testid="emoji-picker-container"]') && !t?.closest('[data-testid="emoji-picker-btn"]')) {
        this.closeEmojiPicker();
      }
    }
  }

  public isMenuOpen(msg: ChatMessage): boolean {
    return this.menuFor() === String(msg.id);
  }

  public closeMenu(): void {
    this.menuFor.set(null);
  }

  /** Escape و دکمهٔ بازگشت گوشی: لایه‌بندی بسته شدن مدال‌ها، منوها، حالت انتخاب و ناوبری چت */
  @HostListener('document:keydown.escape', ['$event'])
  onEscapeKey(ev?: Event): void {
    if (this.selectTextMsg()) {
      ev?.preventDefault();
      this.closeSelectText();
      return;
    }
    if (this.reactorsModalMsg()) {
      ev?.preventDefault();
      this.closeReactorsModal();
      return;
    }
    if (this.isForwardModalOpen()) {
      ev?.preventDefault();
      this.isForwardModalOpen.set(false);
      return;
    }
    if (this.confirmAction()) {
      ev?.preventDefault();
      this.cancelConfirm();
      return;
    }
    if (this.infoOpen()) {
      ev?.preventDefault();
      this.closeInfo();
      return;
    }
    if (this.createOpen()) {
      ev?.preventDefault();
      this.closeCreate();
      return;
    }
    if (this.readByMsg()) {
      ev?.preventDefault();
      this.closeReadBy();
      return;
    }
    if (this.deleteTarget() || this.isBulkDeleteOpen()) {
      ev?.preventDefault();
      this.cancelRemoveMsg();
      return;
    }
    if (this.isSelectionMode()) {
      ev?.preventDefault();
      this.clearSelection();
      return;
    }
    const open = this.menuFor();
    if (open !== null) {
      ev?.preventDefault();
      this.menuFor.set(null);
      const sel = `[data-msg-menu-root="${open.replace(/"/g, '')}"] [data-testid="msg-menu-btn"]`;
      (this.host.nativeElement.querySelector(sel) as HTMLElement | null)?.focus();
      return;
    }
    if (this.emojiPickerOpen()) {
      ev?.preventDefault();
      this.closeEmojiPicker();
      return;
    }
    if (this.replyTo() || this.editing()) {
      ev?.preventDefault();
      this.cancelCompose();
      return;
    }
    if (this.activeTab() === 'chat' && this.activeConv()) {
      if (this.mode() === 'drawer' || (typeof window !== 'undefined' && window.innerWidth < 768)) {
        ev?.preventDefault();
        this.backToList();
        return;
      }
    }
    if (this.activeTab() === 'contacts') {
      ev?.preventDefault();
      this.activeTab.set('conversations');
      return;
    }
    if (this.mode() === 'drawer' && this.commService.isChatDrawerOpen()) {
      ev?.preventDefault();
      this.closeDrawer();
      return;
    }
  }

  public onReaction(emoji: string, msg: ChatMessage): void {
    this.menuFor.set(null);
    if (!this.requireOnline('ثبت واکنش')) return;
    this.commService.reactToMessage(msg.id, emoji).subscribe({
      next: (res) => {
        const current = this.commService.activeMessages$.value;
        const idx = current.findIndex(m => String(m.id) === String(msg.id));
        if (idx !== -1) {
          const updated = [...current];
          updated[idx] = { ...updated[idx], reactions: res.reactions };
          this.commService.activeMessages$.next(updated);
        }
      },
      error: (err) => {
        const errorText = err?.error?.error || this.onlineActionError(err, 'ثبت واکنش', 'خطا در ثبت واکنش');
        this.toast.show('error', errorText);
      }
    });
  }

  public onReactionPillClick(r: MessageReactionSummary, msg: ChatMessage, ev: MouseEvent): void {
    ev.stopPropagation();
    this.onReaction(r.emoji, msg);
  }

  public openReactorsModal(msg: ChatMessage, ev?: MouseEvent): void {
    if (ev) ev.stopPropagation();
    this.menuFor.set(null);
    this.reactorsModalMsg.set(msg);
    this.selectedReactorEmojiFilter.set(null);
    this.isLoadingReactors.set(true);
    this.commService.getMessageReactions(msg.id).subscribe({
      next: (list) => {
        this.reactorsList.set(list || []);
        this.isLoadingReactors.set(false);
      },
      error: () => {
        this.reactorsList.set([]);
        this.isLoadingReactors.set(false);
      }
    });
  }

  public closeReactorsModal(): void {
    this.reactorsModalMsg.set(null);
    this.reactorsList.set([]);
    this.selectedReactorEmojiFilter.set(null);
  }

  public setReactorEmojiFilter(emoji: string | null): void {
    this.selectedReactorEmojiFilter.set(emoji);
  }

  public showReadReceipts(msg: ChatMessage): void {
    this.menuFor.set(null);
    this.toast.show('info', 'وضعیت مطالعه: پیام شما به اعضا تحویل داده شده است');
  }

  // ─── انتخاب چندتایی (Multi-Select) ───
  public startSelection(msg: ChatMessage): void {
    this.menuFor.set(null);
    this.selectedMessageIds.set([String(msg.id)]);
  }

  public toggleMessageSelection(msg: ChatMessage): void {
    const id = String(msg.id);
    const cur = this.selectedMessageIds();
    if (cur.includes(id)) {
      this.selectedMessageIds.set(cur.filter(x => x !== id));
    } else {
      this.selectedMessageIds.set([...cur, id]);
    }
  }

  public isMessageSelected(msg: ChatMessage): boolean {
    return this.selectedMessageIds().includes(String(msg.id));
  }

  public clearSelection(): void {
    this.selectedMessageIds.set([]);
  }

  public async copySelectedMessages(): Promise<void> {
    const sel = new Set(this.selectedMessageIds());
    const ordered = this.messages().filter(m => sel.has(String(m.id)));
    if (ordered.length === 0) return;
    const lines = ordered.map(m => {
      const author = m.sender_details?.full_name || (m.is_me ? 'من' : 'کاربر');
      return `${author}: ${m.text || '[فایل]'}`;
    }).join('\n\n');
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(lines);
        this.toast.success(`${ordered.length.toLocaleString('fa-IR')} پیام کپی شد`);
      } else {
        this.toast.error('کپی در این دستگاه پشتیبانی نمی‌شود');
      }
    } catch {
      this.toast.error('کپی انجام نشد');
    }
    this.clearSelection();
  }

  // ─── بازارسال (فاز ۵) ───
  public openForwardModal(msgs: ChatMessage[]): void {
    if (!this.requireOnline('بازارسال پیام')) return;
    if (!msgs || msgs.length === 0) return;
    if (msgs.length > 20) {
      this.toast.show('warning', 'حداکثر ۲۰ پیام را می‌توانید بازارسال کنید');
      return;
    }
    this.closeMenu();
    this.messagesToForward.set(msgs);
    this.isForwardModalOpen.set(true);
  }

  public openForwardModalForSelected(): void {
    const selected = Array.from(this.selectedMessageIds())
      .map(id => this.messages().find(m => String(m.id) === String(id)))
      .filter((m): m is ChatMessage => !!m);
    selected.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    this.openForwardModal(selected);
  }

  public onMessagesForwarded(ev: { count: number; conversationIds: (string | number)[] }): void {
    if (this.isSelectionMode()) {
      this.clearSelection();
    }
    if (ev.conversationIds.length === 1) {
      const destId = String(ev.conversationIds[0]);
      const found = this.conversations().find(c => String(c.id) === destId);
      if (found) {
        this.selectConversation(found);
      }
    }
  }

  // ─── شکلک‌ها (Emoji Picker) ───
  public toggleEmojiPicker(ev?: Event): void {
    ev?.stopPropagation();
    this.emojiPickerOpen.update(v => !v);
  }

  public closeEmojiPicker(): void {
    this.emojiPickerOpen.set(false);
  }

  public onEmojiSelected(emoji: string): void {
    const el = this.composer?.nativeElement as HTMLTextAreaElement | undefined;
    const isFocused = typeof document !== 'undefined' && document.activeElement === el;
    if (el && isFocused && typeof el.selectionStart === 'number') {
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const cur = this.messageInputText || '';
      this.messageInputText = cur.substring(0, start) + emoji + cur.substring(end);
      setTimeout(() => {
        el.focus();
        const newPos = start + emoji.length;
        el.setSelectionRange(newPos, newPos);
        this.autoGrow();
      }, 0);
    } else {
      this.messageInputText = (this.messageInputText || '') + emoji;
      setTimeout(() => {
        this.composer?.nativeElement?.focus();
        this.autoGrow();
      }, 0);
    }
    const conv = this.activeConv();
    if (conv) {
      this.saveDraft(conv.id, this.messageInputText);
    }
  }

  // ─── پیش‌نویس (Per-Conversation Drafts) ───
  private memoryDrafts = new Map<string, string>();

  private getStorage(): { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void } | null {
    try {
      if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
      if (typeof localStorage !== 'undefined') return localStorage;
    } catch {}
    return null;
  }

  public getDraftStorageKey(convId: string | number): string {
    const uid = this.auth.user()?.id ?? this.commService.getCurrentUserId?.() ?? 'anon';
    return `chat_draft_${uid}_${convId}`;
  }

  public getDraft(convId: string | number): string | null {
    this.draftVersion(); // trigger reactive tracking
    const key = this.getDraftStorageKey(convId);
    try {
      const s = this.getStorage();
      if (s) {
        const val = s.getItem(key);
        return val && val.trim() ? val : null;
      }
    } catch {}
    const mem = this.memoryDrafts.get(key);
    return mem && mem.trim() ? mem : null;
  }

  public saveDraft(convId: string | number, text: string): void {
    const key = this.getDraftStorageKey(convId);
    const trimmed = text.trim();
    try {
      const s = this.getStorage();
      if (s) {
        if (trimmed) s.setItem(key, text);
        else s.removeItem(key);
      }
    } catch {}
    if (trimmed) this.memoryDrafts.set(key, text);
    else this.memoryDrafts.delete(key);
    this.draftVersion.update(v => v + 1);
  }

  public clearDraft(convId: string | number): void {
    const key = this.getDraftStorageKey(convId);
    try {
      const s = this.getStorage();
      if (s) s.removeItem(key);
    } catch {}
    this.memoryDrafts.delete(key);
    this.draftVersion.update(v => v + 1);
  }

  // ─── کشیدن برای پاسخ (Swipe-to-Reply) و رویدادهای اشاره‌گر (Pointer Events) ───
  public getBubbleTransform(msg: ChatMessage): string {
    if (this.swipingMsgId() === String(msg.id)) {
      return `translateX(${this.swipeDelta()}px)`;
    }
    return 'none';
  }

  public isSwipingMsg(msg: ChatMessage): boolean {
    return this.swipingMsgId() === String(msg.id);
  }

  public getSwipeDelta(msg: ChatMessage): number {
    return this.swipingMsgId() === String(msg.id) ? this.swipeDelta() : 0;
  }

  public onBubblePointerDown(ev: PointerEvent, msg: ChatMessage): void {
    if ((ev.target as HTMLElement)?.closest('button, a, input, [data-prevent-swipe]')) return;
    if (this.isSelectionMode()) {
      ev.preventDefault();
      this.toggleMessageSelection(msg);
      return;
    }
    this.pointerActive = true;
    this.pointerStartX = ev.clientX;
    this.pointerStartY = ev.clientY;
    this.pointerDirectionLocked = false;
    this.pointerIsHorizontalSwipe = false;
    this.pointerCancelled = false;
    this.longPressTriggered = false;
    this.hapticTriggered = false;

    clearTimeout(this.longPressTimer);
    this.longPressTimer = setTimeout(() => {
      this.longPressTriggered = true;
      try { (navigator as any)?.vibrate?.(25); } catch {}
      this.toggleMenu(msg);
    }, 450);
  }

  public onBubblePointerMove(ev: PointerEvent, msg: ChatMessage): void {
    if (!this.pointerActive || this.pointerCancelled || this.longPressTriggered || this.isSelectionMode()) return;
    if (ev.pointerType === 'mouse' && ev.buttons === 0) {
      this.pointerActive = false;
      this.pointerCancelled = true;
      this.swipingMsgId.set(null);
      this.swipeDelta.set(0);
      return;
    }
    const dx = ev.clientX - this.pointerStartX;
    const dy = ev.clientY - this.pointerStartY;
    const dist = Math.hypot(dx, dy);

    if (dist > 8) {
      clearTimeout(this.longPressTimer);
    }

    if (!this.pointerDirectionLocked && dist >= 10) {
      this.pointerDirectionLocked = true;
      // In RTL layout, swiping rightwards has positive deltaX > 0
      if (Math.abs(dy) > Math.abs(dx) || dx <= 0) {
        this.pointerCancelled = true;
        this.swipingMsgId.set(null);
        this.swipeDelta.set(0);
        return;
      } else {
        this.pointerIsHorizontalSwipe = true;
      }
    }

    if (this.pointerIsHorizontalSwipe && !this.pointerCancelled) {
      const delta = Math.min(72, Math.max(0, dx));
      this.swipingMsgId.set(String(msg.id));
      this.swipeDelta.set(delta);
      if (delta >= 60 && !this.hapticTriggered) {
        this.hapticTriggered = true;
        try { (navigator as any)?.vibrate?.(15); } catch {}
      }
    }
  }

  public onBubblePointerUp(ev: PointerEvent, msg: ChatMessage): void {
    clearTimeout(this.longPressTimer);
    this.pointerActive = false;
    if (this.pointerIsHorizontalSwipe && this.swipeDelta() >= 60 && !this.longPressTriggered) {
      this.startReply(msg);
    }
    this.swipingMsgId.set(null);
    this.swipeDelta.set(0);
    this.pointerIsHorizontalSwipe = false;
  }

  public onBubblePointerCancel(ev: PointerEvent, msg: ChatMessage): void {
    clearTimeout(this.longPressTimer);
    this.pointerActive = false;
    this.swipingMsgId.set(null);
    this.swipeDelta.set(0);
    this.pointerIsHorizontalSwipe = false;
  }

  public onBubbleClick(ev: MouseEvent, msg: ChatMessage): void {
    if (this.isSelectionMode()) {
      this.toggleMessageSelection(msg);
      return;
    }

    // اگر کلیک روی دکمه، لینک، ورودی یا نوار صوت بود، مانع کپی شود
    const target = ev.target as HTMLElement | null;
    if (target?.closest('button, a, input, [data-prevent-swipe], .accent-current')) {
      return;
    }

    // اگر کاربر متنی را هایلایت و انتخاب کرده باشد، کپی کل پیام لغو می‌شود
    const selection = typeof window !== 'undefined' ? window.getSelection()?.toString() : null;
    if (selection && selection.trim().length > 0) {
      return;
    }

    // اگر کشیدن برای پاسخ فعال بوده، کپی نشود
    if (this.pointerIsHorizontalSwipe && this.swipeDelta() > 10) {
      return;
    }

    // کپی متن پیام در کلیپ‌بورد همراه با توست
    if (msg.text && msg.text.trim()) {
      void this.copyText(msg);
    }
  }

  public onBubbleContextMenu(ev: MouseEvent, msg: ChatMessage): void {
    clearTimeout(this.longPressTimer);
    // کلیک راست هوشمند: اگر متنی درون همین حباب انتخاب شده، منوی خود سیستم‌عامل باز شود
    if (this.selectionInBubble(String(msg.id))) return;
    ev.preventDefault();
    if (!this.hasMenu(msg)) return;
    this.toggleMenu(msg, ev);
  }

  /** متن انتخاب‌شده، اگر کامل درون حباب همان پیام باشد؛ وگرنه رشتهٔ خالی */
  private selectionInBubble(id: string): string {
    if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return '';
    const sel = window.getSelection();
    const text = sel?.toString() ?? '';
    if (!sel || sel.isCollapsed || !text.trim()) return '';
    const root = this.messagesScrollContainer?.nativeElement as HTMLElement | undefined;
    const safeId = id.replace(/[^0-9a-zA-Z_-]/g, '');
    const bubble = root?.querySelector(`[data-msg-menu-root="${safeId}"] [data-testid="msg-bubble"]`) as HTMLElement | null;
    if (!bubble || !sel.anchorNode || !sel.focusNode) return '';
    return bubble.contains(sel.anchorNode) && bubble.contains(sel.focusNode) ? text : '';
  }

  // ─── میانبرهای صفحه‌کلید (Keyboard Shortcuts) ───
  public onComposerArrowUp(ev: KeyboardEvent): void {
    if ((!this.messageInputText || this.messageInputText.trim() === '') && !this.editing()) {
      const target = this.getLastOwnEditableMessage();
      if (target) {
        ev.preventDefault();
        this.startEdit(target);
      }
    }
  }

  public getLastOwnEditableMessage(): ChatMessage | undefined {
    const msgs = this.messages();
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m && !m.is_system && this.canEdit(m)) {
        return m;
      }
    }
    return undefined;
  }

  public startReply(msg: ChatMessage): void {
    this.menuFor.set(null);
    this.editing.set(null);
    this.replyTo.set(msg);
    setTimeout(() => this.composer?.nativeElement?.focus(), 0);
  }

  public replyToMessage(msg: ChatMessage): void {
    this.startReply(msg);
  }

  public startEdit(msg: ChatMessage): void {
    this.menuFor.set(null);
    if (!this.requireOnline('ویرایش پیام')) return;
    this.replyTo.set(null);
    this.editing.set(msg);
    this.messageInputText = msg.text || '';
    setTimeout(() => { this.autoGrow(); this.composer?.nativeElement?.focus(); }, 0);
  }

  public cancelCompose(): void {
    if (this.editing()) this.messageInputText = '';
    this.editing.set(null);
    this.replyTo.set(null);
    setTimeout(() => this.autoGrow(), 0);
  }

  /** «کپی»: اگر بخشی از متن درون حباب انتخاب شده بود همان، وگرنه کل متن */
  public async copyText(msg: ChatMessage, selection?: string): Promise<void> {
    this.menuFor.set(null);
    const text = selection?.trim() ? selection : (msg.text || '');
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        this.toast.success('متن کپی شد');
      } else {
        this.toast.error('کپی در این دستگاه پشتیبانی نمی‌شود');
      }
    } catch {
      this.toast.error('کپی انجام نشد');
    }
  }

  /** کار فقط‌آنلاین: در آفلاین پیام یکسان «… نیاز به اتصال به اینترنت دارد» و false */
  private requireOnline(action: string): boolean {
    if (this.isOnline()) return true;
    this.toast.show('warning', chatOnlineOnlyText(action));
    return false;
  }

  /** متن خطای کار فقط‌آنلاین: سرور در دسترس نیست ⇒ همان پیام اتصال؛ وگرنه متن جایگزین */
  private onlineActionError(e: any, action: string, fallback: string): string {
    return typeof e?.status === 'number' && isServerUnreachable(e.status) ? chatOnlineOnlyText(action) : fallback;
  }

  public askRemoveMsg(msg: ChatMessage): void {
    this.menuFor.set(null);
    if (!this.requireOnline('حذف پیام')) return;
    this.deleteTarget.set(msg);
    setTimeout(() => document.getElementById('msg-delete-cancel')?.focus(), 0);
  }

  public cancelRemoveMsg(): void {
    this.deleteTarget.set(null);
    this.isBulkDeleteOpen.set(false);
  }

  public openBulkDeleteModal(): void {
    if (!this.canDeleteSelectedMessages()) return;
    if (!this.requireOnline('حذف پیام')) return;
    this.isBulkDeleteOpen.set(true);
    setTimeout(() => document.getElementById('msg-delete-cancel')?.focus(), 0);
  }

  /** forEveryone=false یعنی «حذف برای من» */
  public async runBulkDelete(forEveryone = true): Promise<void> {
    const ids = this.selectedMessageIds();
    if (!ids.length || this.deleteBusy()) {
      this.isBulkDeleteOpen.set(false);
      return;
    }
    this.deleteBusy.set(true);
    try {
      await (forEveryone ? this.commService.bulkDeleteMessages(ids) : this.commService.hideMessages(ids));
      const currentMsgs = this.commService.activeMessages$.value;
      const updated = currentMsgs.filter(m => !ids.includes(String(m.id)));
      this.commService.activeMessages$.next(updated);
      this.clearSelection();
      this.isBulkDeleteOpen.set(false);
      this.toast.success('پیام‌های انتخاب‌شده حذف شدند');
    } catch (e: any) {
      this.isBulkDeleteOpen.set(false);
      this.toast.error(e?.status === 403 ? 'اجازهٔ حذف برخی یا همه پیام‌های انتخاب‌شده را ندارید' : this.onlineActionError(e, 'حذف پیام', 'حذف پیام‌ها انجام نشد'));
    } finally {
      this.deleteBusy.set(false);
    }
  }

  /** forEveryone=false یعنی «حذف برای من» */
  public async runRemoveMsg(forEveryone = true): Promise<void> {
    const msg = this.deleteTarget();
    if (!msg || this.deleteBusy()) return;
    this.deleteBusy.set(true);
    try {
      await (forEveryone ? this.commService.deleteMessage(msg.id) : this.commService.hideMessages([msg.id]));
      if (this.replyTo()?.id === msg.id) this.replyTo.set(null);
      if (this.editing()?.id === msg.id) this.cancelCompose();
      this.deleteTarget.set(null);
    } catch (e: any) {
      this.deleteTarget.set(null);
      const denied = this.isSentByMe(msg) ? 'مهلت حذف برای همه گذشته است' : 'اجازهٔ حذف این پیام را ندارید';
      this.toast.error(e?.status === 403 ? denied : this.onlineActionError(e, 'حذف پیام', 'حذف پیام انجام نشد'));
    } finally {
      this.deleteBusy.set(false);
    }
  }

  public getAttachmentFallbackLabel(att?: MessageAttachment): string {
    if (!att) return '📎 فایل پیوست';
    const kind = this.attachmentKind(att);
    if (kind === 'image') return '📷 تصویر';
    if (kind === 'audio') return '🎤 پیام صوتی';
    return att.file_name ? `📎 ${att.file_name}` : '📎 فایل پیوست';
  }

  public getMessageAttachmentFallbackLabel(msg?: ChatMessage | null): string {
    if (!msg) return '';
    if (msg.text?.trim()) return msg.text;
    if (msg.attachments && msg.attachments.length > 0) {
      return this.getAttachmentFallbackLabel(msg.attachments[0]);
    }
    return '';
  }

  /** خلاصهٔ پیام اصلی برای پاسخ: از جزئیات سرور، وگرنه از پیام‌های بارگذاری‌شده */
  public replyInfo(msg: ChatMessage): { deleted: boolean; id: string; sender: string; text: string; hasAttachment: boolean } | null {
    if (!msg.reply_to && !msg.reply_to_details) return null;
    const d = msg.reply_to_details;
    const id = String(d?.id ?? msg.reply_to);
    if (d && d.deleted) return { deleted: true, id, sender: '', text: '', hasAttachment: false };
    const orig = this.messages().find(m => String(m.id) === id);
    if (d && !d.deleted) {
      let text = (d.text || '').trim();
      if (!text && d.has_attachment) {
        text = orig ? this.getMessageAttachmentFallbackLabel(orig) : '📎 فایل پیوست';
      }
      return { deleted: false, id, sender: d.sender_name, text, hasAttachment: d.has_attachment };
    }
    if (orig) {
      let text = (orig.text || '').trim();
      if (!text && orig.attachments?.length) {
        text = this.getMessageAttachmentFallbackLabel(orig);
      }
      return { deleted: false, id, sender: orig.sender_details?.full_name || '', text, hasAttachment: !!orig.attachments?.length };
    }
    return { deleted: false, id, sender: '', text: '', hasAttachment: false };
  }

  public goToQuoted(ri: { deleted: boolean; id: string }): void {
    if (!ri.deleted) this.scrollToMessage(ri.id);
  }

  public scrollToMessage(id: string | number): void {
    const idStr = String(id);
    this.highlightedMessageId.set(idStr);
    if (this.highlightTimer) clearTimeout(this.highlightTimer);
    this.highlightTimer = setTimeout(() => {
      if (this.highlightedMessageId() === idStr) {
        this.highlightedMessageId.set(null);
      }
    }, 1600);

    const root = this.messagesScrollContainer?.nativeElement as HTMLElement | undefined;
    const el = root?.querySelector(`[data-msg-id="${idStr.replace(/[^0-9a-zA-Z_-]/g, '')}"]`) as HTMLElement | null;
    el?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }

  // ─── کادر نوشتن ───
  @ViewChild('composer') private composer?: ElementRef<HTMLTextAreaElement>;

  public onComposerKey(ev: KeyboardEvent): void {
    if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing) return;
    ev.preventDefault();
    void this.sendMessage();
  }

  public autoGrow(): void {
    const el = this.composer?.nativeElement;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px';
  }

  public startDirectChat(user: UserShort): void {
    const list = Array.isArray(this.conversations()) ? this.conversations() : [];
    const targetUserIdStr = String(user.id);
    // جستجوی گفتگوی موجود با این کاربر
    const existing = list.find(c => 
      c.conv_type === 'direct' && (
        (c.participants && c.participants.map(String).includes(targetUserIdStr)) ||
        (c.participants_details && c.participants_details.some(p => String(p.id) === targetUserIdStr))
      )
    );

    if (existing) {
      this.selectConversation(existing);
      return;
    }

    // حالت گفتگوی موقت (Draft Mode): باز کردن پنجره چت بدون ایجاد رکورد در دیتابیس تا زمان ارسال اولین پیام
    const currentUserId = this.commService.getCurrentUserId() ?? this.auth.user()?.id ?? 0;
    const currentUserProfile = this.auth.user();
    const draftConv: Conversation = {
      id: `draft_${user.id}`,
      conv_type: 'direct',
      title: user.full_name || user.username,
      is_active: true,
      participants: [Number(currentUserId), user.id],
      participants_details: [
        {
          id: Number(currentUserId),
          username: currentUserProfile?.username || '',
          full_name: `${currentUserProfile?.first_name || ''} ${currentUserProfile?.last_name || ''}`.trim() || currentUserProfile?.username || ''
        },
        user
      ],
      unread_count: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    this.activeConv.set(draftConv);
    this.commService.activeConversation$.next(draftConv);
    this.commService.activeMessages$.next([]);
    this.activeTab.set('chat');
    this.hasMoreMessages.set(false);
  }

  public onInputTyping(): void {
    const conv = this.activeConv();
    if (conv && !this.editing()) {
      this.saveDraft(conv.id, this.messageInputText || '');
    }
    if (!conv || String(conv.id).startsWith('draft_')) return;

    this.commService.sendTypingStatus(conv.id, true);
    if (this.typingTimeout) clearTimeout(this.typingTimeout);
    this.typingTimeout = setTimeout(() => {
      this.commService.sendTypingStatus(conv.id, false);
    }, 2000);
  }

  public async sendMessage(): Promise<void> {
    const text = this.messageInputText.trim();
    const files = this.pickedFiles().map(p => p.file);
    let conv = this.activeConv();

    if ((!text && files.length === 0) || !conv || this.isSending()) return;

    // حالت ویرایش: PATCH متن؛ نیازمند اتصال، و هرگز وارد صف آفلاین نمی‌شود
    const editTarget = this.editing();
    if (editTarget) {
      if (!text) { this.toast.error('متن پیام نمی‌تواند خالی باشد'); return; }
      if (!this.requireOnline('ویرایش پیام')) return;
      this.isSending.set(true);
      try {
        await this.commService.editMessage(editTarget.id, text);
        this.editing.set(null);
        this.messageInputText = '';
        setTimeout(() => this.autoGrow(), 0);
      } catch (e: any) {
        this.toast.error(e?.status === 403 ? 'زمان ویرایش این پیام گذشته است' : this.onlineActionError(e, 'ویرایش پیام', 'ویرایش پیام انجام نشد'));
      } finally {
        this.isSending.set(false);
      }
      return;
    }

    const replyId = this.replyTo()?.id;
    this.isSending.set(true);
    this.messageInputText = '';
    this.replyTo.set(null);
    setTimeout(() => this.autoGrow(), 0);
    this.clearPicked();
    this.clearDraft(conv.id);
    // the device draft copy stays until the service has written these files to the chat outbox
    const draftFilesKey = String(conv.id);
    let handedToService = false;

    try {
      // در صورتی که چت در حالت پیش‌نویس (Draft) باشد، ابتدا آن را در سرور ذخیره می‌کنیم
      if (conv.id.toString().startsWith('draft_')) {
        const whId = this.state.appState.activeWarehouseId === 'ALL' ? undefined : Number(this.state.appState.activeWarehouseId);
        const currentUserId = this.commService.getCurrentUserId() ?? this.auth.user()?.id;
        const curStr = String(currentUserId);
        const targetParticipant = conv.participants_details?.find(p => String(p.id) !== curStr) || conv.participants_details?.[0];
        const targetUserId = targetParticipant ? targetParticipant.id : Number(conv.id.toString().replace('draft_', ''));

        const realConv = await this.commService.createConversation({
          conv_type: 'direct',
          warehouse: whId,
          target_user_id: targetUserId
        });

        conv = realConv;
        this.activeConv.set(realConv);
        await this.commService.openConversation(realConv);
        await this.commService.loadConversations(whId);
      }

      handedToService = true;
      if (files.length) await this.commService.sendMessage(conv.id, text, replyId, files, { clearDraftFilesOf: draftFilesKey });
      else await this.commService.sendMessage(conv.id, text, replyId, undefined);
    } catch (e) {
      console.error('Send error', e);
      // اگر ساخت گفتگو شکست خورد، متن و فایل کاربر به کادر ورود برمی‌گردند تا گم نشوند
      if (!handedToService) {
        if (!this.messageInputText) this.messageInputText = text;
        if (replyId && !this.replyTo()) this.replyTo.set(this.messages().find(m => String(m.id) === String(replyId)) ?? null);
        if (files.length && this.pickedFiles().length === 0) {
          this.restorePicked(files);
        }
        this.toast.show('error', 'ارسال پیام انجام نشد. متن و فایل شما حفظ شد؛ دوباره تلاش کنید.');
      }
    } finally {
      this.isSending.set(false);
      this.requestScrollBottom();
    }
  }

  public async retryMessage(msg: ChatMessage): Promise<void> {
    const tempId = msg.client_temp_id || msg.id;
    await this.commService.retryMessage(tempId);
  }

  /** کنار گذاشتن پیام ارسال‌نشده، فقط پس از تأیید صریح کاربر */
  public async discardMessage(msg: ChatMessage): Promise<void> {
    const tempId = msg.client_temp_id || msg.id;
    const hasFile = !!msg.pending_file_name;
    const question = hasFile
      ? 'این پیام ارسال‌نشده و فایل پیوستش حذف شود؟ این کار برگشت‌پذیر نیست.'
      : 'این پیام ارسال‌نشده حذف شود؟ این کار برگشت‌پذیر نیست.';
    const ok = await this.confirmDialog.open({
      title: 'حذف پیام ارسال‌نشده',
      message: question,
      confirmText: 'حذف',
      type: 'danger',
    });
    if (ok !== true) return;
    this.commService.discardOutgoing(tempId);
  }

  public onFileSelected(event: any): void {
    const input = event?.target as HTMLInputElement | null;
    const files: File[] = Array.from((input?.files ?? []) as ArrayLike<File>);
    this.addFiles(files);
    // تا انتخاب دوبارهٔ همان فایل هم رویداد change بدهد
    if (input) input.value = '';
  }

  /** افزودن فایل‌ها به نوار پیش از ارسال؛ فایل نامجاز یا بزرگ با پیام فارسی کنار گذاشته می‌شود */
  public addFiles(files: File[]): void {
    const accepted: File[] = [];
    for (const file of files) {
      if (!file) continue;
      const name = file.name || '';
      const ext = name.includes('.') ? name.substring(name.lastIndexOf('.')).toLowerCase() : '';
      if (!CHAT_ALLOWED_EXTENSIONS.includes(ext) || file.type === 'image/svg+xml') {
        this.toast.show('error', `نوع فایل «${name || 'بی‌نام'}» مجاز نیست. فقط عکس، PDF، Word، Excel، متن، CSV و صوت.`);
        continue;
      }
      if (file.size > this.maxUploadMb() * 1024 * 1024) {
        this.toast.show('error', `حجم فایل «${name}» نباید بیش از ${this.maxUploadMb().toLocaleString('fa-IR')} مگابایت باشد.`);
        continue;
      }
      accepted.push(file);
    }
    const room = CHAT_MAX_FILES - this.pickedFiles().length;
    if (accepted.length > room) {
      this.toast.show('warning', `در هر پیام حداکثر ${CHAT_MAX_FILES.toLocaleString('fa-IR')} فایل می‌شود فرستاد.`);
    }
    const take = accepted.slice(0, Math.max(0, room));
    if (take.length === 0) return;
    const added: PickedFile[] = take.map(file => {
      const kind = this.pickKind(file);
      return { key: `pick-${++this.pickSeq}`, file, kind, previewUrl: kind === 'image' ? URL.createObjectURL(file) : null };
    });
    this.pickedFiles.set([...this.pickedFiles(), ...added]);
    for (const p of added) {
      if (p.kind === 'pdf') void this.renderPdfThumb(p);
    }
    this.persistPicked();
  }

  public trackPick(_: number, p: PickedFile): string {
    return p.key;
  }

  public removePicked(key: string): void {
    const hit = this.pickedFiles().find(p => p.key === key);
    if (!hit) return;
    this.revokePick(hit);
    this.pickedFiles.set(this.pickedFiles().filter(p => p.key !== key));
    this.persistPicked();
  }

  /** step 11-b: the composer's picked files are mirrored on the device for this conversation */
  private persistPicked(convId: string = this.lastConvId, files: File[] = this.pickedFiles().map(p => p.file)): void {
    // while the device copy of this conversation is still being read, nothing overwrites it
    if (!convId || this.deviceRestoreConv === convId) return;
    void this.commService.saveComposerFiles(convId, files);
  }

  /** conversation whose device draft files are still being read after a reload */
  private deviceRestoreConv: string | null = null;

  /** همهٔ فایل‌های نوار پیش از ارسال (فقط پیش‌نمایش‌ها آزاد می‌شوند؛ خود فایل‌ها اگر ارسال شده باشند در سرویس می‌مانند) */
  public clearPicked(): void {
    this.pickedFiles().forEach(p => this.revokePick(p));
    this.pickedFiles.set([]);
  }

  /** پیش‌نویس گفتگوی فعلی (فایل‌های نوار و متن) در سرویس می‌ماند تا با بستن کشو یا عوض کردن گفتگو گم نشود یا به گفتگوی دیگری نرود */
  private stashDraft(): void {
    // ضبطِ در حال اجرا فرستاده نمی‌شود و گم هم نمی‌شود: به پیش‌نویس همان گفتگو می‌رود
    const voice = this.recording() ? this.takeRecordingNow() : null;
    if (this.lastConvId) {
      const files = this.pickedFiles().map(p => p.file);
      if (voice) files.push(voice);
      this.commService.stashComposerDraft(this.lastConvId, files, this.messageInputText || '');
      this.saveDraft(this.lastConvId, this.messageInputText || '');
      // the device copy already mirrors the picked files; only a recording taken now is added to it
      if (voice) this.persistPicked(this.lastConvId, files);
    }
    this.clearPicked();
  }

  // ─── پیام صوتی (U9) ───
  /** در حال ضبط پیام صوتی */
  public recording = signal<boolean>(false);
  /** مدت ضبط تا این لحظه (ثانیه) */
  public recordSeconds = signal<number>(0);
  private recorder: MediaRecorder | null = null;
  private recordStream: MediaStream | null = null;
  private recordChunks: Blob[] = [];
  private recordBytes = 0;
  private recordMime = '';
  private recordStartedAt = 0;
  private recordEndedAt = 0;
  private recordTimer: ReturnType<typeof setInterval> | null = null;
  /** پس از stop: فرستادن، رفتن به نوار پیش از ارسال برای گوش دادن، یا دور ریختن */
  private recordOnStop: 'send' | 'review' | 'discard' = 'discard';

  /** مرورگر ضبط صدا را پشتیبانی می‌کند (در jsdom و مرورگرهای قدیمی دکمه نشان داده نمی‌شود) */
  public canRecord(): boolean {
    return typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  }

  private pickRecordMime(): string {
    const options = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'];
    for (const m of options) {
      try { if (MediaRecorder.isTypeSupported(m)) return m; } catch { /* ادامه */ }
    }
    return '';
  }

  public async startRecording(): Promise<void> {
    if (this.recording() || this.editing() || !this.canRecord()) return;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err: any) {
      const name = err?.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        if (isNativePlatform()) {
          this.toast.error('اجازهٔ میکروفون داده نشده. از تنظیمات گوشی › برنامه‌ها › کومنیج › مجوزها، میکروفون را روشن کنید.');
        } else {
          this.toast.error('اجازهٔ میکروفون داده نشده. آن را از تنظیمات سایت در مرورگر روشن کنید.');
        }
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        this.toast.error('میکروفونی روی این دستگاه پیدا نشد.');
      } else if (name === 'NotReadableError' || name === 'AbortError') {
        this.toast.error('میکروفون در دست برنامهٔ دیگری است. آن را ببندید و دوباره تلاش کنید.');
      } else {
        this.toast.error('دسترسی به میکروفون داده نشد. اجازهٔ میکروفون را در تنظیمات مرورگر یا برنامه روشن کنید.');
      }
      return;
    }
    const mime = this.pickRecordMime();
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : { audioBitsPerSecond: 32000 });
    } catch {
      stream.getTracks().forEach(t => t.stop());
      this.toast.error('ضبط صدا در این دستگاه پشتیبانی نمی‌شود');
      return;
    }
    this.recorder = rec;
    this.recordStream = stream;
    this.recordChunks = [];
    this.recordBytes = 0;
    this.recordMime = (rec.mimeType || mime || 'audio/webm').split(';')[0];
    this.recordOnStop = 'discard';
    this.recordStartedAt = Date.now();
    this.recordEndedAt = 0;
    this.recordSeconds.set(0);
    // سقف مدت نداریم (کاربر)؛ فقط سقف حجم فایل چت که پیش از رسیدن به آن ضبط خودکار فرستاده می‌شود
    const limit = this.maxUploadMb() * 1024 * 1024 * 0.95;
    rec.ondataavailable = (ev: BlobEvent) => {
      if (!ev.data || ev.data.size === 0) return;
      this.recordChunks.push(ev.data);
      this.recordBytes += ev.data.size;
      if (this.recordBytes >= limit && this.recording()) {
        this.toast.show('warning', 'پیام صوتی به سقف حجم فایل رسید و فرستاده شد.');
        this.stopRecording(true);
      }
    };
    rec.onstop = () => this.onRecorderStopped();
    rec.start(1000);
    this.recording.set(true);
    // فوکوس به دکمهٔ فرستادن نوار ضبط (کادر نوشتن تا پایان ضبط برداشته می‌شود)
    setTimeout(() => this.host.nativeElement.querySelector<HTMLElement>('[data-testid="record-send"]')?.focus(), 0);
    this.recordTimer = setInterval(() => this.recordSeconds.set(Math.floor((Date.now() - this.recordStartedAt) / 1000)), 500);
  }

  /** پایان ضبط؛ true یعنی فرستادن، false یعنی لغو، 'review' یعنی رفتن به نوار پیش از ارسال تا کاربر پیش از فرستادن گوش دهد */
  public stopRecording(send: boolean | 'review'): void {
    if (!this.recorder || !this.recording()) return;
    this.recordOnStop = send === 'review' ? 'review' : send ? 'send' : 'discard';
    this.recordEndedAt = Date.now();
    this.recording.set(false);
    if (this.recordTimer) { clearInterval(this.recordTimer); this.recordTimer = null; }
    setTimeout(() => this.composer?.nativeElement?.focus(), 0);
    try { this.recorder.stop(); } catch { this.onRecorderStopped(); }
  }

  private onRecorderStopped(): void {
    const action = this.recordOnStop;
    const file = action !== 'discard' ? this.buildVoiceFile() : null;
    this.releaseRecorder();
    if (!file) return;
    if (file.size === 0 || this.voiceSeconds() < 1) {
      this.toast.show('warning', 'پیام صوتی خیلی کوتاه بود و فرستاده نشد.');
      return;
    }
    this.addFiles([file]);
    if (action === 'send' && this.pickedFiles().some(p => p.file === file)) void this.sendMessage();
  }

  private voiceSeconds(): number {
    return Math.max(0, Math.round(((this.recordEndedAt || Date.now()) - this.recordStartedAt) / 1000));
  }

  private buildVoiceFile(): File | null {
    if (this.recordChunks.length === 0) return null;
    const ext = this.recordMime.includes('ogg') ? 'ogg' : this.recordMime.includes('mp4') ? 'm4a' : 'webm';
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    // نام قراردادی: سرور مدت را از آن می‌خواند (backend/core/communications/previews.py VOICE_NAME_RE)
    const name = `voice_${stamp}_${Math.max(1, this.voiceSeconds())}s.${ext}`;
    return new File(this.recordChunks, name, { type: ext === 'm4a' ? 'audio/mp4' : `audio/${ext}` });
  }

  /** ضبط را همین حالا (هم‌زمان) به فایل تبدیل می‌کند؛ برای عوض شدن گفتگو یا بسته شدن کشو */
  private takeRecordingNow(): File | null {
    this.recordEndedAt = Date.now();
    const file = this.buildVoiceFile();
    this.recordOnStop = 'discard';
    this.recording.set(false);
    if (this.recordTimer) { clearInterval(this.recordTimer); this.recordTimer = null; }
    try { this.recorder?.stop(); } catch { /* آزادسازی در releaseRecorder */ }
    this.releaseRecorder();
    return file;
  }

  private releaseRecorder(): void {
    this.recordStream?.getTracks().forEach(t => t.stop());
    if (this.recorder) { this.recorder.ondataavailable = null; this.recorder.onstop = null; }
    this.recorder = null;
    this.recordStream = null;
    this.recordChunks = [];
    this.recordBytes = 0;
  }

  /** ۷۵ ثانیه → «۱:۱۵» با رقم فارسی */
  public durationFa(seconds?: number | null): string {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    const two = (n: number) => n.toLocaleString('fa-IR', { minimumIntegerDigits: 2, useGrouping: false });
    return h > 0 ? `${h.toLocaleString('fa-IR')}:${two(m)}:${two(r)}` : `${m.toLocaleString('fa-IR')}:${two(r)}`;
  }

  // پخش: یک پخش‌کنندهٔ مشترک؛ فایل با توکن گرفته می‌شود (مثل لایت‌باکس)
  private audioEl: HTMLAudioElement | null = null;
  public playingAudioId = signal<string | null>(null);
  public audioLoadingId = signal<string | null>(null);
  public audioPos = signal<number>(0);
  public audioDur = signal<number>(0);
  private audioPaused = signal<boolean>(true);

  public isPlaying(att: MessageAttachment): boolean {
    return this.playingAudioId() === String(att.id) && !this.audioPaused();
  }

  public async toggleAudio(att: MessageAttachment): Promise<void> {
    const id = String(att.id);
    if (this.playingAudioId() === id && this.audioEl) {
      if (this.audioEl.paused) { void this.audioEl.play().catch(() => undefined); } else { this.audioEl.pause(); }
      return;
    }
    if (!att.download_url) { this.toast.error('فایل هنوز آماده نیست؛ گفتگو را دوباره باز کنید'); return; }
    this.audioLoadingId.set(id);
    try {
      const url = await this.fullAttachmentUrl(att);
      await this.playUrl(id, url, att.duration || 0);
    } catch (err: any) {
      if (err?.name === 'NotAllowedError') {
        this.audioEl?.pause();
        this.toast.show('info', 'برای پخش، دوباره بزنید');
      } else {
        this.playingAudioId.set(null);
        if (err?.message === 'OFFLINE_AUDIO_NOT_CACHED') {
          this.toast.show('warning', 'این پیام صوتی هنوز روی دستگاه ذخیره نشده است. پس از برقراری اتصال دوباره تلاش کنید.');
        } else {
          this.toast.error('پخش پیام صوتی انجام نشد');
        }
      }
    } finally {
      this.audioLoadingId.set(null);
    }
  }

  /** پیام صوتیِ نوار پیش از ارسال: پخش و توقف از خودِ فایل محلی (بی شبکه) */
  public isPickPlaying(p: PickedFile): boolean {
    return this.playingAudioId() === `pick:${p.key}` && !this.audioPaused();
  }

  public async togglePickedAudio(p: PickedFile): Promise<void> {
    const id = `pick:${p.key}`;
    if (this.playingAudioId() === id && this.audioEl) {
      if (this.audioEl.paused) { void this.audioEl.play().catch(() => undefined); } else { this.audioEl.pause(); }
      return;
    }
    let url = this.pickAudioUrls.get(p.key);
    if (!url) { url = URL.createObjectURL(p.file); this.pickAudioUrls.set(p.key, url); }
    try {
      await this.playUrl(id, url, this.voiceNameSeconds(p.file.name));
    } catch (err: any) {
      if (err?.name === 'NotAllowedError') {
        this.audioEl?.pause();
        this.toast.show('info', 'برای پخش، دوباره بزنید');
      } else {
        this.playingAudioId.set(null);
        this.toast.error('پخش پیام صوتی انجام نشد');
      }
    }
  }

  /** مدت از نام قراردادی voice_<زمان>_<ثانیه>s.<پسوند> */
  public voiceNameSeconds(name?: string): number {
    const m = /_(\d+)s\.[a-z0-9]+$/i.exec(name || '');
    return m ? Number(m[1]) : 0;
  }

  private pickAudioUrls = new Map<string, string>();

  private ensureAudioEl(): HTMLAudioElement {
    if (!this.audioEl) {
      this.audioEl = new Audio();
      this.audioEl.ontimeupdate = () => this.audioPos.set(this.audioEl?.currentTime || 0);
      this.audioEl.onloadedmetadata = () => {
        const d = this.audioEl?.duration;
        if (d && Number.isFinite(d)) this.audioDur.set(d);
      };
      this.audioEl.onended = () => { this.audioPos.set(0); this.playingAudioId.set(null); this.audioPaused.set(true); };
      this.audioEl.onpause = () => this.audioPaused.set(true);
      this.audioEl.onplay = () => this.audioPaused.set(false);
    }
    return this.audioEl;
  }

  private async playUrl(id: string, url: string, duration: number): Promise<void> {
    const el = this.ensureAudioEl();
    el.pause();
    el.src = url;
    this.audioPos.set(0);
    this.audioDur.set(duration || 0);
    this.playingAudioId.set(id);
    await el.play();
  }

  public seekAudio(att: MessageAttachment, value: number): void {
    if (this.playingAudioId() !== String(att.id) || !this.audioEl || !Number.isFinite(value)) return;
    this.audioEl.currentTime = value;
    this.audioPos.set(value);
  }

  private restoreDraft(convId: string): void {
    const localDraft = this.getDraft(convId);
    if (localDraft !== null) {
      this.messageInputText = localDraft;
      setTimeout(() => this.autoGrow(), 0);
    }
    this.deviceRestoreConv = null;
    const draft = this.commService.takeComposerDraft(convId);
    if (!draft) {
      // after a reload only the device copy is left; until it is read nothing overwrites it, and files picked
      // meanwhile are merged after it (never replace it)
      this.deviceRestoreConv = convId;
      const done = () => { if (this.deviceRestoreConv === convId) this.deviceRestoreConv = null; };
      void this.commService.loadComposerFiles(convId).then(files => {
        done();
        if (this.lastConvId !== convId) {
          // the user already left this conversation: its in-memory draft gets the device files in front
          const left = files.length ? this.commService.takeComposerDraft(convId) : null;
          if (left) this.commService.stashComposerDraft(convId, [...files, ...left.files], left.text);
          return;
        }
        const current = this.pickedFiles().map(p => p.file);
        if (files.length) {
          this.clearPicked();
          this.restorePicked([...files, ...current]);
        }
        if (current.length) this.persistPicked(convId);
      }, done);
      return;
    }
    if (localDraft === null && draft.text) {
      this.messageInputText = draft.text;
      setTimeout(() => this.autoGrow(), 0);
    }
    if (draft.files.length) this.restorePicked(draft.files);
  }

  /** بازگرداندن فایل‌ها به نوار، وقتی ارسال پیش از تحویل به سرویس شکست خورد */
  private restorePicked(files: File[]): void {
    const added: PickedFile[] = files.map(file => {
      const kind = this.pickKind(file);
      return { key: `pick-${++this.pickSeq}`, file, kind, previewUrl: kind === 'image' ? URL.createObjectURL(file) : null };
    });
    this.pickedFiles.set(added);
    for (const p of added) {
      if (p.kind === 'pdf') void this.renderPdfThumb(p);
    }
  }

  private revokePick(p: PickedFile): void {
    if (p.previewUrl && p.previewUrl.startsWith('blob:')) URL.revokeObjectURL(p.previewUrl);
    const audioUrl = this.pickAudioUrls.get(p.key);
    if (audioUrl) {
      if (this.playingAudioId() === `pick:${p.key}` && this.audioEl) { this.audioEl.pause(); this.playingAudioId.set(null); }
      URL.revokeObjectURL(audioUrl);
      this.pickAudioUrls.delete(p.key);
    }
  }

  private pickKind(file: File): PickedFile['kind'] {
    if (file.type.startsWith('image/')) return 'image';
    if (this.isPdfName(file.name, file.type)) return 'pdf';
    return this.attachmentKind({ content_type: file.type, file_name: file.name }) === 'audio' ? 'audio' : 'file';
  }

  private isPdfName(name?: string, type?: string): boolean {
    return type === 'application/pdf' || /\.pdf$/i.test(name || '');
  }

  /** صفحهٔ اول PDF با همان pdf.js در مرورگر؛ شکست یعنی کارت فایل */
  private async renderPdfThumb(p: PickedFile): Promise<void> {
    try {
      const buffer = await p.file.arrayBuffer();
      const pdfjsLib: any = await import('pdfjs-dist/legacy/build/pdf.js');
      if (pdfjsLib.GlobalWorkerOptions) pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.js';
      const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise;
      const page = await doc.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, 240 / Math.max(1, base.width)) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      await page.render({ canvasContext: ctx, viewport }).promise;
      const url = canvas.toDataURL('image/png');
      try { doc.destroy?.(); } catch { /* اختیاری */ }
      // اگر کاربر در این فاصله فایل را برداشته باشد، چیزی تغییر نمی‌کند
      this.pickedFiles.set(this.pickedFiles().map(x => x.key === p.key ? { ...x, previewUrl: url } : x));
    } catch {
      /* پیش‌نمایش اختیاری است؛ کارت فایل نشان داده می‌شود */
    }
  }

  /** چسباندن عکس با Ctrl+V در کادر پیام */
  public onComposerPaste(event: ClipboardEvent): void {
    const items = Array.from(event.clipboardData?.items ?? []);
    const files = items
      .filter(it => it.kind === 'file' && it.type.startsWith('image/'))
      .map(it => it.getAsFile())
      .filter((f): f is File => !!f)
      .map(f => f.name && f.name.includes('.') ? f : new File([f], `image-${Date.now()}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type }));
    if (files.length === 0) return;
    event.preventDefault();
    this.addFiles(files);
  }

  /** کشیدن و رها کردن فایل روی کشو (فقط وقتی گفتگو باز است و نوشتن مجاز است) */
  public canDropFiles(): boolean {
    return this.activeTab() === 'chat' && this.activeConv()?.can_post !== false && !this.editing();
  }

  public onDragOver(event: DragEvent): void {
    if (!this.canDropFiles() || !Array.from(event.dataTransfer?.types ?? []).includes('Files')) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    this.dragOver.set(true);
  }

  public onDragLeave(event: DragEvent): void {
    const to = event.relatedTarget as Node | null;
    if (to && this.host.nativeElement.contains(to)) return;
    this.dragOver.set(false);
  }

  public onDrop(event: DragEvent): void {
    this.dragOver.set(false);
    if (!this.canDropFiles()) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    this.addFiles(files);
  }

  /** لغو آپلود در حال اجرا؛ پیام «ناموفق» با فایل‌هایش برای تلاش مجدد می‌ماند */
  public cancelUpload(msg: ChatMessage): void {
    this.commService.cancelUpload(msg.client_temp_id || msg.id);
  }

  public backToList(): void {
    const cur = this.activeConv();
    if (cur) {
      this.commService.leaveConversation(cur.id);
      this.commService.activeConversation$.next(null);
    }
    this.activeConv.set(null);
    if (this.activeTab() === 'contacts') this.searchQuery.set('');
    this.activeTab.set('conversations');
    if (this.mode() === 'page') {
      this.router.navigateByUrl('/app/chat');
    }
  }

  public expandToPage(): void {
    if (!this.router.url.startsWith('/app/chat')) {
      this.commService.chatReturnUrl.set(this.router.url);
    }
    this.stashDraft();
    const cur = this.activeConv();
    const targetUrl = cur ? `/app/chat/${cur.id}` : '/app/chat';
    this.isExpandingToPage = true;
    this.commService.isChatDrawerOpen.set(false);
    this.router.navigateByUrl(targetUrl);
  }

  public exitFullPage(reopenDrawer = false): void {
    this.stashDraft();
    const rawTarget = this.commService.chatReturnUrl();
    const target = (rawTarget && !rawTarget.startsWith('/app/chat')) ? rawTarget : '/app/launcher';
    if (reopenDrawer) {
      this.commService.isChatDrawerOpen.set(true);
    }
    this.router.navigateByUrl(target);
  }

  public isOnChatPage(): boolean {
    return this.router.url.startsWith('/app/chat');
  }

  private async handleRouteConversationId(id: string): Promise<void> {
    const cur = this.activeConv() || this.commService.activeConversation$.value;
    if (cur && String(cur.id) === String(id)) {
      this.pendingRouteConvId = null;
      return;
    }
    const list = this.conversations().length ? this.conversations() : this.commService.conversations$.value;
    const found = list.find(c => String(c.id) === String(id));
    if (found) {
      this.pendingRouteConvId = null;
      this.hasMoreMessages.set(true);
      await this.commService.openConversation(found);
      return;
    }
    this.pendingRouteConvId = id;
    try {
      const conv = await firstValueFrom(
        this.http.get<Conversation>(`/api/communications/conversations/${id}/`, {
          context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
        })
      );
      if (conv && String(this.pendingRouteConvId) === String(id)) {
        this.pendingRouteConvId = null;
        this.hasMoreMessages.set(true);
        await this.commService.openConversation(conv);
      }
    } catch {
      if (this.mode() === 'page' && String(this.pendingRouteConvId) === String(id)) {
        this.pendingRouteConvId = null;
        this.router.navigateByUrl('/app/chat');
      }
    }
  }

  public closeDrawer(): void {
    const cur = this.activeConv();
    if (cur) {
      this.commService.leaveConversation(cur.id);
      this.commService.activeConversation$.next(null);
    }
    this.activeConv.set(null);
    this.activeTab.set('conversations');
    this.commService.isChatDrawerOpen.set(false);
  }

  /** نوع گفتگو در زبانهٔ «گفتگوها»: شخصی = دونفره؛ گروه = گروه‌ها و کانال اطلاعیه */
  public convKindOf(conv: Conversation): 'direct' | 'group' {
    return conv.conv_type === 'direct' ? 'direct' : 'group';
  }

  public convKindCount(kind: 'all' | 'direct' | 'group'): number {
    const list = Array.isArray(this.conversations()) ? this.conversations() : [];
    return kind === 'all' ? list.length : list.filter(c => this.convKindOf(c) === kind).length;
  }

  public filteredConversations(): Conversation[] {
    const all = Array.isArray(this.conversations()) ? this.conversations() : [];
    const kind = this.convFilter();
    let list = kind === 'all' ? all : all.filter(c => this.convKindOf(c) === kind);
    const q = this.searchQuery().toLowerCase().trim();
    if (q) {
      list = list.filter(c => {
        const title = c.title?.toLowerCase() || '';
        const otherNames = c.participants_details?.map(p => p.full_name?.toLowerCase() || '').join(' ') || '';
        return title.includes(q) || otherNames.includes(q);
      });
    }
    return [...list].sort((a, b) => {
      const aPinned = a.is_pinned ? 1 : 0;
      const bPinned = b.is_pinned ? 1 : 0;
      if (aPinned !== bPinned) return bPinned - aPinned;
      if (a.is_pinned && b.is_pinned) {
        const aTime = a.pinned_at ? Date.parse(a.pinned_at) : 0;
        const bTime = b.pinned_at ? Date.parse(b.pinned_at) : 0;
        if (aTime !== bTime) return bTime - aTime;
      }
      const aUpdated = Date.parse(a.updated_at || a.created_at || '0');
      const bUpdated = Date.parse(b.updated_at || b.created_at || '0');
      return bUpdated - aUpdated;
    });
  }

  public filteredContacts(): UserShort[] {
    const list = Array.isArray(this.contacts()) ? this.contacts() : [];
    const q = this.searchQuery().toLowerCase().trim();
    if (!q) return list;
    return list.filter(c => 
      (c.full_name && c.full_name.toLowerCase().includes(q)) || 
      (c.username && c.username.toLowerCase().includes(q))
    );
  }

  public getConversationTitle(conv: Conversation): string {
    if (conv.conv_type === 'group') return conv.title || 'گروه';
    if (conv.conv_type === 'announcement') return conv.title || 'کانال اطلاعیه‌های عمومی';

    // در چت‌های دونفره (direct): همواره نام طرف مقابل (مخاطب غیر از کاربر جاری) را برمی‌گردانیم
    const currentUserId = this.commService.getCurrentUserId() ?? this.auth.user()?.id;
    if (conv.participants_details && conv.participants_details.length > 0) {
      if (currentUserId !== null && currentUserId !== undefined) {
        const curStr = String(currentUserId);
        const other = conv.participants_details.find(p => String(p.id) !== curStr);
        if (other) return other.full_name || other.username;
      }
      return conv.participants_details[0].full_name || conv.participants_details[0].username;
    }

    if (conv.title) return conv.title;
    return 'گفتگوی دو‌نفره';
  }

  public getOtherParticipant(conv?: Conversation | null): UserShort | null {
    const c = conv || this.activeConv();
    if (!c || c.conv_type !== 'direct' || !c.participants_details || c.participants_details.length === 0) {
      return null;
    }
    const currentUserId = this.commService.getCurrentUserId() ?? this.auth.user()?.id;
    if (currentUserId !== null && currentUserId !== undefined) {
      const curStr = String(currentUserId);
      const other = c.participants_details.find(p => String(p.id) !== curStr);
      if (other) return other;
    }
    return c.participants_details[0];
  }

  public isOtherUserOnline(conv?: Conversation | null): boolean {
    const other = this.getOtherParticipant(conv);
    if (!other) return false;
    return this.commService.isUserOnline(other.id);
  }

  /** دریافت زمان آخرین مشاهده طرف مقابل در گفتگوی دونفره (ISO) */
  public getOtherUserLastSeen(conv?: Conversation | null): string | null {
    const c = conv || this.activeConv();
    if (!c || c.conv_type !== 'direct') return null;
    const other = this.getOtherParticipant(c);
    if (!other) return null;
    const live = this.commService.getLastSeen(other.id);
    if (live) return live;
    return other.last_seen_at || c.other_user_last_seen_at || c.last_seen_at || null;
  }

  /** متن فارسی آخرین وضعیت حضور طرف مقابل در هدر گفتگوی دونفره (فاز ۷) */
  public getDirectPresenceText(conv?: Conversation | null): string {
    const c = conv || this.activeConv();
    if (!c || c.conv_type !== 'direct') return '';
    const isOnline = this.isOtherUserOnline(c);
    const lastSeenIso = this.getOtherUserLastSeen(c);
    return formatLastSeen(isOnline, lastSeenIso, this.lastSeenNow());
  }

  public trackByMessageId(index: number, msg: ChatMessage): string {
    return msg.id || msg.client_temp_id || String(index);
  }

  public trackItem(index: number, it: ChatItem): string {
    return it.key || String(index);
  }

  public asMsg(it: ChatItem): ChatMessage | null {
    return it.kind === 'msg' ? it.msg : null;
  }

  public trackByConvId(index: number, conv: Conversation): string {
    return conv.id;
  }

  public formatTime(isoStr?: string): string {
    if (!isoStr) return '';
    try {
      const d = new Date(isoStr);
      return d.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  private apiPath(url: string): string {
    return url.replace(/^\/?api\//, '');
  }

  /**
   * نشانی blob پیش‌نمایش پیوست در حباب؛ بار اول دریافت را شروع می‌کند و تا آماده شدن null می‌دهد.
   * بندانگشتی سرور اولویت دارد؛ تا ساخته شدنش (pending) چیزی دریافت نمی‌شود و حباب اسکلت نشان می‌دهد.
   * فقط عکسی که بندانگشتی ندارد (قدیمی یا ناموفق) فایل کامل را نشان می‌دهد.
   */
  public attachmentPreview(att: { id?: string; download_url?: string; thumbnail_url?: string | null; content_type?: string; preview_status?: string }): string | null {
    this.previewVersion();
    if (!att?.id) return null;
    const fallback = !(att.content_type || '').startsWith('image/') ? null : att.download_url;
    const url = att.thumbnail_url || fallback;
    if (!url) return null;
    const key = `${att.id}|${url}`;
    const fallbackKey = fallback && fallback !== url ? `${att.id}|${fallback}` : null;
    if (this.attachmentPreviews.has(key)) {
      const current = this.attachmentPreviews.get(key);
      if (current) return current;
      return (fallbackKey ? this.attachmentPreviews.get(fallbackKey) : null) ?? null;
    }
    this.attachmentPreviews.set(key, null);
    const isThumb = !!att.thumbnail_url && url === att.thumbnail_url;
    const attId = String(att.id);
    const uid = this.currentUserId();
    const context = new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true);
    firstValueFrom(this.api.download(this.apiPath(url), undefined, { context }))
      .then((blob) => {
        this.attachmentPreviews.set(key, URL.createObjectURL(blob));
        if (fallbackKey && this.attachmentPreviews.has(fallbackKey)) {
          const oldFallbackUrl = this.attachmentPreviews.get(fallbackKey);
          if (oldFallbackUrl) URL.revokeObjectURL(oldFallbackUrl);
          this.attachmentPreviews.delete(fallbackKey);
        }
        if (isThumb) void putChatThumb(uid, attId, blob);
        this.previewVersion.update(v => v + 1);
      })
      .catch(async () => {
        // آفلاین یا خطای شبکه: بندانگشتی دیده‌شدهٔ قبلی از کش نشان داده می‌شود
        if (!isThumb) return;
        const cached = await getChatThumb(uid, attId);
        if (cached) {
          this.attachmentPreviews.set(key, URL.createObjectURL(cached));
          if (fallbackKey && this.attachmentPreviews.has(fallbackKey)) {
            const oldFallbackUrl = this.attachmentPreviews.get(fallbackKey);
            if (oldFallbackUrl) URL.revokeObjectURL(oldFallbackUrl);
            this.attachmentPreviews.delete(fallbackKey);
          }
          this.previewVersion.update(v => v + 1);
        }
      });
    return (fallbackKey ? this.attachmentPreviews.get(fallbackKey) : null) ?? null;
  }

  /** نوع نمایشی پیوست از نوع تشخیص‌داده‌شده در سرور و پسوند */
  public attachmentKind(att: { content_type?: string; file_name?: string }): AttachmentKind {
    const type = (att?.content_type || '').toLowerCase();
    const ext = this.fileExt(att?.file_name);
    if (type.startsWith('image/')) return 'image';
    if (type.startsWith('audio/') || ext === 'webm' || ext === 'ogg' || ext === 'm4a') return 'audio';
    if (type === 'application/pdf' || ext === 'pdf') return 'pdf';
    if (ext === 'doc' || ext === 'docx' || type.includes('word')) return 'word';
    if (ext === 'xls' || ext === 'xlsx' || type.includes('sheet') || type.includes('excel')) return 'excel';
    if (ext === 'txt' || ext === 'csv' || type.startsWith('text/')) return 'text';
    return 'file';
  }

  /** پسوند فایل با حروف کوچک و بدون نقطه */
  public fileExt(name?: string): string {
    const n = name || '';
    return n.includes('.') ? n.substring(n.lastIndexOf('.') + 1).toLowerCase() : '';
  }

  /** حجم فایل به فارسی، مثل «۱٫۲ مگابایت» */
  public fileSizeFa(bytes?: number | null): string {
    return formatFileSizeFa(bytes);
  }

  /** خط توضیح کارت فایل، مثل «۳ صفحه · ۱٫۲ مگابایت» */
  public fileMetaFa(att: { page_count?: number | null; file_size?: number }): string {
    const parts: string[] = [];
    if (att?.page_count) parts.push(`${att.page_count.toLocaleString('fa-IR')} صفحه`);
    const size = this.fileSizeFa(att?.file_size);
    if (size) parts.push(size);
    return parts.join(' · ');
  }

  /** همهٔ پیوست‌های پیام‌های بارگذاری‌شدهٔ این گفتگو، به ترتیب پیام‌ها */
  public mediaEntries = computed<MediaEntry[]>(() => {
    const out: MediaEntry[] = [];
    for (const msg of this.messages()) {
      if (msg.is_system || !Array.isArray(msg.attachments)) continue;
      for (const att of msg.attachments) {
        if (att?.id) out.push({ msg, att });
      }
    }
    return out;
  });
  /** تب «عکس‌ها» */
  public mediaImages = computed<MediaEntry[]>(() => this.mediaEntries().filter(e => this.attachmentKind(e.att) === 'image'));
  /** تب «فایل‌ها» */
  public mediaFiles = computed<MediaEntry[]>(() => this.mediaEntries().filter(e => this.attachmentKind(e.att) !== 'image'));

  /** کلیک روی عکس یا PDF: لایت‌باکس با همهٔ عکس‌ها و PDFهای گفتگو؛ فایل‌های دیگر دانلود می‌شوند */
  public openAttachment(msg: ChatMessage, att: MessageAttachment): void {
    const kind = this.attachmentKind(att);
    if (kind === 'audio') {
      void this.toggleAudio(att);
      return;
    }
    if (kind !== 'image' && kind !== 'pdf') {
      void this.downloadAttachment(att);
      return;
    }
    if (!att.download_url || !this.docPreview) {
      void this.downloadAttachment(att);
      return;
    }
    const list = this.mediaEntries().filter(e => {
      const k = this.attachmentKind(e.att);
      return (k === 'image' || k === 'pdf') && !!e.att.download_url;
    });
    let index = list.findIndex(e => e.att.id === att.id);
    if (index === -1) {
      list.push({ msg, att });
      index = list.length - 1;
    }
    this.docPreview.openGallery(list.map(e => this.toPreviewSource(e)), index);
  }

  private toPreviewSource(e: MediaEntry): DocumentPreviewSource {
    const kind = this.attachmentKind(e.att);
    const sender = e.msg.is_me ? 'شما' : (e.msg.sender_details?.full_name || 'کاربر');
    const when = this.shamsiDateTime(e.msg.created_at);
    return {
      title: e.att.file_name || 'فایل',
      url: '',
      kind: kind === 'pdf' ? 'pdf' : 'image',
      subtitle: when ? `${sender} · ${when}` : sender,
      messageId: String(e.msg.id),
      downloadName: e.att.file_name || 'attachment',
      load: () => this.fullAttachmentUrl(e.att)
    };
  }

  /** فایل کامل پیوست با توکن (هرگز نشانی خام media)؛ نتیجه برای باز کردن دوباره نگه داشته می‌شود */
  private async fullAttachmentUrl(att: MessageAttachment): Promise<string> {
    const id = String(att.id);
    const cached = this.attachmentFull.get(id);
    if (cached) return cached;

    const uid = this.currentUserId();
    const isAudio = this.attachmentKind(att) === 'audio';

    // ۱. رونوشت پایدار همین کاربر در Cache Storage (کش صدا یا کش مشترک فایل‌های دیده‌شده)
    const store = isAudio ? { get: getChatAudio, put: putChatAudio } : viewedFiles;
    const fileKey = isAudio ? id : `chat:${id}`;
    try {
      const cachedBlob = await store.get(uid, fileKey);
      if (cachedBlob) {
        const url = URL.createObjectURL(cachedBlob);
        this.fullBlobUrls.push(url);
        this.attachmentFull.set(id, Promise.resolve(url));
        return url;
      }
    } catch {
      /* اشکال Cache Storage: از سرور گرفته می‌شود */
    }

    // ۲. آفلاین و فایل روی دستگاه نیست
    const network = NetworkStatusService.getInstance();
    if (!network.isOnline) {
      throw new Error(isAudio ? 'OFFLINE_AUDIO_NOT_CACHED' : 'OFFLINE_FILE_NOT_CACHED');
    }

    // ۳. دریافت با SKIP_OFFLINE تا اینترسپتور آفلاین با blob تداخل نکند؛ رونوشت برای بعد نگه داشته می‌شود
    const context = new HttpContext().set(SKIP_OFFLINE, true);
    const p = firstValueFrom(this.api.download(this.apiPath(att.download_url || ''), undefined, { context }))
      .then((blob) => {
        void store.put(uid, fileKey, blob);
        const url = URL.createObjectURL(blob);
        this.fullBlobUrls.push(url);
        return url;
      })
      .catch((err) => {
        if (typeof err?.status === 'number' && isServerUnreachable(err.status)) {
          throw new Error(isAudio ? 'OFFLINE_AUDIO_NOT_CACHED' : 'OFFLINE_FILE_NOT_CACHED');
        }
        throw err;
      });
    p.catch(() => this.attachmentFull.delete(id));
    this.attachmentFull.set(id, p);
    return p;
  }

  private shamsiDateTime(iso?: string): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
  }

  /** «برو به پیام» از لایت‌باکس */
  public onGalleryGoTo(doc: DocumentPreviewSource): void {
    if (!doc?.messageId) return;
    if (this.infoOpen()) this.closeInfo();
    setTimeout(() => this.scrollToMessage(doc.messageId!), 0);
  }

  public async shareAttachment(att: { download_url?: string; file_name?: string }): Promise<void> {
    await this.shareContent([att]);
  }

  /** «اشتراک» از منوی پیام: متن (آفلاین هم) و اگر پیوست دارد، خود فایل‌ها (فقط با اتصال) */
  public async shareMessage(msg: ChatMessage): Promise<void> {
    this.menuFor.set(null);
    const text = msg.text?.trim() ? msg.text : undefined;
    const atts = msg.attachments ?? [];
    if (atts.length && !this.isOnline()) {
      if (!text) {
        this.requireOnline('اشتراک فایل');
        return;
      }
      // بی اتصال فقط متن به اشتراک می‌رود
      this.toast.show('warning', chatOnlineOnlyText('اشتراک فایل'));
      await this.shareContent([], text);
      return;
    }
    await this.shareContent(atts, text);
  }

  /** یک مسیر مشترک برای اشتراک: دریافت فایل‌ها، سپس shareFiles/shareText در file-output */
  private async shareContent(atts: { download_url?: string; file_name?: string }[], text?: string): Promise<void> {
    if (atts.some(a => !a?.download_url)) {
      this.toast.error('فایل هنوز آماده نیست؛ گفتگو را دوباره باز کنید');
      return;
    }
    const files: { blob: Blob; filename: string }[] = [];
    try {
      const context = new HttpContext().set(SKIP_OFFLINE, true);
      for (const att of atts) {
        const blob = await firstValueFrom(this.api.download(this.apiPath(att.download_url!), undefined, { context }));
        files.push({ blob, filename: att.file_name || 'attachment' });
      }
    } catch (e: any) {
      this.toast.error(this.onlineActionError(e, 'اشتراک فایل', 'اشتراک‌گذاری فایل انجام نشد'));
      return;
    }
    try {
      if (files.length === 1) {
        const [f] = files;
        await (text ? this.fileOutput.shareBlob(f.blob, f.filename, text) : this.fileOutput.shareBlob(f.blob, f.filename));
      } else if (files.length) {
        await this.fileOutput.shareFiles(files, text);
      } else if (text) {
        await this.fileOutput.shareText(text);
      }
    } catch {
      /* file-output پیام خطا را نشان داده است */
    }
  }

  /** «انتخاب متن» روی گوشی: برگهٔ پایین با متن قابل انتخاب */
  public openSelectText(msg: ChatMessage): void {
    this.menuFor.set(null);
    this.selectTextMsg.set(msg);
  }

  public closeSelectText(): void {
    this.selectTextMsg.set(null);
  }

  public async downloadAttachment(att: { id?: string | number; download_url?: string; file_name?: string; content_type?: string }): Promise<void> {
    const uid = this.currentUserId();
    const fileKey = att?.id !== undefined && att?.id !== null ? `chat:${att.id}` : '';
    const isAudio = this.attachmentKind(att || {}) === 'audio';
    const store = isAudio ? { get: getChatAudio, put: putChatAudio } : viewedFiles;
    const cacheId = isAudio ? String(att?.id ?? '') : fileKey;
    // رونوشت دیده‌شده روی همین دستگاه: آفلاین هم ذخیره می‌شود
    if (cacheId && !NetworkStatusService.getInstance().isOnline) {
      const cached = await store.get(uid, cacheId);
      if (cached) {
        await saveBlob(cached, att.file_name || 'attachment');
        return;
      }
      this.toast.warning('این فایل روی دستگاه نیست؛ وقتی برخط شدید دوباره بزنید');
      return;
    }
    if (!att?.download_url) {
      // پیام کش‌شدهٔ قدیمی که هنوز نشانی دانلود تازه ندارد؛ با تازه شدن فهرست درست می‌شود
      this.toast.error('فایل هنوز آماده نیست؛ گفتگو را دوباره باز کنید');
      return;
    }
    try {
      const context = new HttpContext().set(SKIP_OFFLINE, true);
      const blob = await firstValueFrom(this.api.download(this.apiPath(att.download_url), undefined, { context }));
      if (cacheId) void store.put(uid, cacheId, blob);
      await saveBlob(blob, att.file_name || 'attachment');
    } catch (err) {
      // سرور در دسترس نیست (مثلاً ۵۳۰ تونل) ولی رونوشت روی دستگاه هست
      const status = (err as { status?: unknown })?.status;
      if (cacheId && typeof status === 'number' && isServerUnreachable(status)) {
        const cached = await store.get(uid, cacheId);
        if (cached) {
          await saveBlob(cached, att.file_name || 'attachment');
          return;
        }
      }
      this.toast.error('دانلود فایل انجام نشد');
    }
  }

  // ─── گروه‌ها: ساخت ───
  private currentUserId(): number | null {
    const id = this.commService.getCurrentUserId() ?? this.auth.user()?.id;
    return id === null || id === undefined ? null : Number(id);
  }

  public openCreate(): void {
    this.groupTitle.set('');
    this.pickerSearch.set('');
    this.pickedIds.set([]);
    this.groupError.set('');
    this.addOpen.set(false);
    this.createOpen.set(true);
    setTimeout(() => (document.getElementById('group-title-input') as HTMLInputElement | null)?.focus(), 0);
  }

  public closeCreate(): void {
    this.createOpen.set(false);
  }

  public pickerCandidates(): UserShort[] {
    const q = this.pickerSearch().toLowerCase().trim();
    const me = this.currentUserId();
    const exclude = this.addOpen() ? new Set(this.members().map(m => m.id)) : new Set<number>();
    return (Array.isArray(this.contacts()) ? this.contacts() : []).filter(u =>
      u.id !== me && !exclude.has(u.id) &&
      (!q || (u.full_name || '').toLowerCase().includes(q) || (u.username || '').toLowerCase().includes(q)));
  }

  public isPicked(id: number): boolean {
    return this.pickedIds().includes(id);
  }

  public togglePick(id: number): void {
    const cur = this.pickedIds();
    this.pickedIds.set(cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id]);
  }

  public canSubmitGroup(): boolean {
    const t = this.groupTitle().trim();
    return t.length > 0 && t.length <= 120 && !this.groupBusy();
  }

  private groupErrorText(e: any, fallback: string): string {
    const body = e?.error;
    if (e?.status === 400 && body && (body.user_ids || body.invalid_ids)) {
      return 'برخی کاربران انتخاب‌شده معتبر نیستند';
    }
    return fallback;
  }

  public async submitCreateGroup(): Promise<void> {
    if (!this.canSubmitGroup()) return;
    this.groupBusy.set(true);
    this.groupError.set('');
    try {
      const conv = await this.commService.createGroup(this.groupTitle().trim(), this.pickedIds());
      this.createOpen.set(false);
      this.convFilter.set('group');
      this.selectConversation(conv);
    } catch (e) {
      this.groupError.set(this.groupErrorText(e, 'ساخت گروه انجام نشد'));
    } finally {
      this.groupBusy.set(false);
    }
  }

  // ─── گروه‌ها: اطلاعات و اعضا ───
  public isGroup(): boolean {
    return this.activeConv()?.conv_type === 'group';
  }

  public canManage(): boolean {
    const r = this.activeConv()?.my_role;
    return r === 'owner' || r === 'admin';
  }

  public isOwner(): boolean {
    return this.activeConv()?.my_role === 'owner';
  }

  public roleLabel(role: string): string {
    return role === 'owner' ? 'مالک' : role === 'admin' ? 'مدیر گروه' : 'عضو';
  }

  public canRemove(m: ConversationMember): boolean {
    if (m.id === this.currentUserId()) return false;
    if (this.isOwner()) return m.role !== 'owner';
    return this.canManage() && m.role === 'member';
  }

  // ─── سنجاق گفتگو و پیام‌ها (فاز ۶) ───
  public toggleConversationPin(conv: Conversation, ev?: MouseEvent): void {
    if (ev) {
      ev.stopPropagation();
    }
    if (!this.requireOnline('سنجاق کردن')) return;
    const newPinned = !conv.is_pinned;
    this.commService.togglePinConversation(conv.id, newPinned).subscribe({
      next: () => {
        const text = newPinned ? 'گفتگو سنجاق شد' : 'سنجاق گفتگو برداشته شد';
        this.toast.success(text);
      },
      error: (err) => {
        const detail = err?.error?.detail || err?.error?.error || 'خطا در سنجاق کردن گفتگو';
        this.toast.error(detail);
      }
    });
  }

  public canPinMessage(msg?: ChatMessage | any): boolean {
    const conv = this.activeConv();
    if (!conv) return false;
    if (conv.conv_type === 'direct') {
      return true;
    }
    if (conv.conv_type === 'group') {
      return this.canManage();
    }
    if (conv.conv_type === 'announcement') {
      if (!msg) return !!conv.can_post;
      const uid = this.currentUserId();
      const senderId = 'sender' in msg ? msg.sender : (msg as any).pinned_by;
      return !!conv.can_post || (uid !== null && senderId === uid);
    }
    return false;
  }

  public togglePinMessage(msg: ChatMessage | string | number, explicitPin?: boolean): void {
    if (!this.requireOnline('سنجاق کردن')) return;
    const msgId = typeof msg === 'object' ? msg.id : msg;
    const currentPinned = typeof msg === 'object' ? !!msg.is_pinned : undefined;
    const newPinned = explicitPin !== undefined ? explicitPin : (currentPinned !== undefined ? !currentPinned : undefined);

    this.commService.togglePinMessage(msgId, newPinned).subscribe({
      next: (res) => {
        const isNowPinned = res?.is_pinned;
        const text = isNowPinned ? 'پیام سنجاق شد' : 'سنجاق پیام برداشته شد';
        this.toast.success(text);
        this.closeMenu();
      },
      error: (err) => {
        const detail = err?.error?.detail || err?.error?.error || 'خطا در سنجاق کردن پیام';
        this.toast.error(detail);
      }
    });
  }

  // ─── یادآوری پیام (چ۵؛ فقط آنلاین، بدون صف آفلاین) ───
  /** پیام شناسهٔ عددی سرور دارد (پیام «در انتظار»/«ناموفق» محلی یادآوری نمی‌گیرد) */
  public canRemindMessage(msg: ChatMessage): boolean {
    return /^\d+$/.test(String(msg.id)) && !msg.is_pending && msg.delivery_status !== 'failed';
  }

  /** پیام یادآوری باز دارد (نشان ساعت) */
  public hasReminder(msg: ChatMessage): boolean {
    return this.commService.remindedMessageIds?.().has(String(msg.id)) ?? false;
  }

  /** یادآوری‌های بازِ گفتگوی فعال برای نشان ساعت؛ در آفلاین یا خطا بی‌صدا رد می‌شود */
  private readonly loadConvReminders = effect(() => {
    const conv = this.activeConv();
    if (!conv) return;
    untracked(() => {
      if (!this.isOnline()) return;
      this.commService.listReminders?.(conv.id)?.catch(() => { /* نشان ساعت اختیاری است */ });
    });
  });

  // ─── ساخت کار از پیام (چ۷؛ فقط آنلاین، بدون صف آفلاین) ───
  private readonly chatTasks = inject(ChatTasksService);
  private readonly confirmDialog = inject(ConfirmDialogService);
  public taskFormTarget = signal<ChatMessage | null>(null);

  /** مدیر کل کار چت نمی‌سازد (قاعدهٔ موتور)؛ پیام باید شناسهٔ سرور داشته باشد */
  public canTaskMessage(msg: ChatMessage): boolean {
    return this.canRemindMessage(msg) && !this.auth.user()?.is_superuser;
  }

  public taskFormMe(): { id: number; name: string } | null {
    const id = this.currentUserId();
    return id ? { id, name: 'خودم' } : null;
  }

  public openTaskForm(msg: ChatMessage): void {
    this.menuFor.set(null);
    if (!this.requireOnline('ساخت کار')) return;
    this.taskFormTarget.set(msg);
  }

  public closeTaskForm(): void {
    this.taskFormTarget.set(null);
  }

  public onTaskCreated(): void {
    this.taskFormTarget.set(null);
  }

  /** کارهای ساخته‌شده از این پیام که کاربر می‌بیند (سرور فقط کارهای دیدنی را می‌دهد) */
  public tasksOf(msg: ChatMessage): ChatTask[] {
    return this.chatTasks.tasksByMessage().get(String(msg.id)) || [];
  }

  public taskLabel(t: ChatTask): string {
    return chatTaskLabel(t);
  }

  /** باز کردن کار در «کارهای من»؛ کار سازنده در زیرتب «سپرده‌ام» */
  public openTask(t: ChatTask): void {
    this.commService.isChatDrawerOpen.set(false);
    void this.router.navigate(['/app/my-tasks'], {
      queryParams: { tab: t.is_creator ? 'created' : null, chatTask: t.id },
    });
  }

  /** کارهای گفتگوی فعال برای برچسب زیر پیام؛ در آفلاین یا خطا بی‌صدا رد می‌شود */
  private readonly loadConvTasks = effect(() => {
    const conv = this.activeConv();
    if (!conv) return;
    untracked(() => {
      if (!this.isOnline() || this.auth.user()?.is_superuser) return;
      this.chatTasks.list({ conversationId: conv.id }).catch(() => { /* برچسب کار اختیاری است */ });
    });
  });

  public reminderTarget = signal<ChatMessage | null>(null);
  public reminderSnoozeTarget = signal<ChatReminder | null>(null);
  public reminderPresetList = signal<ReminderPreset[]>([]);
  public reminderCustom = signal<boolean>(false);
  public reminderBusy = signal<boolean>(false);
  public reminderNote = signal<string>('');
  public reminderTime = signal<string>('09:00');
  public reminderDateCtrl = new FormControl('');
  public reminderDatePickerOpen = false;
  private reminderGregorian: string | null = null;

  public remindersOpen = signal<boolean>(false);
  public remindersLoading = signal<boolean>(false);

  public openReminderPicker(msg: ChatMessage): void {
    this.menuFor.set(null);
    if (!this.requireOnline('یادآوری')) return;
    this.resetReminderDialog();
    this.reminderTarget.set(msg);
    this.focusFirstIn('reminder-dialog');
  }

  public openSnoozePicker(r: ChatReminder): void {
    if (!this.requireOnline('یادآوری')) return;
    this.resetReminderDialog();
    this.reminderSnoozeTarget.set(r);
    this.focusFirstIn('reminder-dialog');
  }

  private resetReminderDialog(): void {
    this.reminderPresetList.set(reminderPresets(new Date()));
    this.reminderCustom.set(false);
    this.reminderNote.set('');
    this.reminderTime.set('09:00');
    this.reminderDateCtrl.setValue('');
    this.reminderDatePickerOpen = false;
    this.reminderGregorian = null;
  }

  public closeReminderDialog(): void {
    this.reminderTarget.set(null);
    this.reminderSnoozeTarget.set(null);
    this.reminderDatePickerOpen = false;
  }

  public onReminderDateSelect(event: any): void {
    const shamsi = typeof event === 'string' ? event : (event?.shamsi || '');
    this.reminderGregorian = typeof event === 'string' ? null : (event?.gregorian || null);
    this.reminderDateCtrl.setValue(shamsi, { emitEvent: false });
  }

  /** تاریخ میلادی انتخاب‌شده در تقویم + ساعت وارد‌شده؛ نامعتبر ⇒ null */
  private customReminderDate(): Date | null {
    return pickedDateTime(this.reminderGregorian, this.reminderTime());
  }

  public confirmCustomReminder(): void {
    const at = this.customReminderDate();
    if (!at) {
      this.toast.error('تاریخ و ساعت را وارد کنید');
      return;
    }
    if (at.getTime() <= Date.now()) {
      this.toast.error('زمان یادآوری باید در آینده باشد');
      return;
    }
    void this.chooseReminder(at);
  }

  public async chooseReminder(at: Date): Promise<void> {
    if (this.reminderBusy()) return;
    if (!this.requireOnline('یادآوری')) return;
    const snooze = this.reminderSnoozeTarget();
    const msg = this.reminderTarget();
    if (!snooze && !msg) return;
    this.reminderBusy.set(true);
    try {
      if (snooze) {
        await this.commService.snoozeReminder(snooze.id, at);
      } else {
        await this.commService.createReminder(msg!.id, at, this.reminderNote());
      }
      this.toast.success(snooze ? 'یادآوری به تعویق افتاد' : 'یادآوری ثبت شد');
      this.closeReminderDialog();
    } catch (e: any) {
      const fallback = snooze ? 'تعویق یادآوری ناموفق بود' : 'ثبت یادآوری ناموفق بود';
      this.toast.error(e?.error?.error || this.onlineActionError(e, 'یادآوری', fallback));
    } finally {
      this.reminderBusy.set(false);
    }
  }

  public async openRemindersList(): Promise<void> {
    if (!this.requireOnline('یادآوری')) return;
    this.remindersOpen.set(true);
    this.focusFirstIn('reminders-panel');
    this.remindersLoading.set(true);
    try {
      await this.commService.listReminders();
    } catch (e: any) {
      this.toast.error(this.onlineActionError(e, 'یادآوری', 'بارگذاری یادآوری‌ها ناموفق بود'));
    } finally {
      this.remindersLoading.set(false);
    }
  }

  public closeRemindersList(): void {
    this.remindersOpen.set(false);
  }

  /** فوکوس روی اولین دکمهٔ فعال پنجره‌ای که تازه باز شده (data-testid پنجره) */
  private focusFirstIn(testId: string): void {
    setTimeout(() => this.host.nativeElement
      .querySelector<HTMLElement>(`[data-testid="${testId}"] button:not([disabled])`)?.focus(), 0);
  }

  public async cancelReminderRow(r: ChatReminder): Promise<void> {
    if (!this.requireOnline('یادآوری')) return;
    const ok = await this.confirmDialog.open({
      title: 'لغو یادآوری',
      message: 'یادآوری لغو شود؟',
      confirmText: 'لغو یادآوری',
      type: 'danger',
    });
    if (ok !== true) return;
    try {
      await this.commService.cancelReminder(r.id);
    } catch (e: any) {
      this.toast.error(e?.error?.error || this.onlineActionError(e, 'یادآوری', 'لغو یادآوری ناموفق بود'));
    }
  }

  public openReminderConversation(r: ChatReminder): void {
    this.remindersOpen.set(false);
    void this.commService.openConversationFromNotification(r.conversation_id, r.message_id);
  }

  public reminderWhen(iso: string): string {
    return this.shamsiDateTime(iso);
  }

  /** پرش به پیام پس از باز شدن گفتگو از اعلان یا فهرست یادآوری‌ها (یک بار؛ اگر پیام در صفحهٔ بارگذاری‌شده نباشد رها می‌شود) */
  private pendingJumpTimer: any = null;
  private readonly pendingJump = effect(() => {
    const id = this.commService.pendingJumpMessageId?.();
    if (!id) return;
    const found = this.messages().some(m => String(m.id) === id);
    untracked(() => {
      if (found) {
        afterNextRender(() => {
          this.scrollToMessage(id);
          if (this.commService.pendingJumpMessageId() === id) this.commService.pendingJumpMessageId.set(null);
        }, { injector: this.injector });
        return;
      }
      if (!this.pendingJumpTimer) {
        this.pendingJumpTimer = setTimeout(() => {
          this.pendingJumpTimer = null;
          if (this.commService.pendingJumpMessageId() === id) this.commService.pendingJumpMessageId.set(null);
        }, 6000);
      }
    });
  });

  public onPinnedBarMessageClick(msgId: string | number): void {
    this.scrollToMessage(String(msgId));
  }

  public onPinnedBarUnpinClick(msgId: string | number): void {
    this.togglePinMessage(msgId, false);
  }

  public async openInfo(): Promise<void> {
    if (!this.isGroup()) return;
    this.renaming.set(false);
    this.addOpen.set(false);
    this.confirmAction.set(null);
    this.infoReturnFocus = document.activeElement as HTMLElement | null;
    this.infoOpen.set(true);
    setTimeout(() => document.getElementById('group-info-title')?.focus(), 0);
    await this.loadMembers();
  }

  public closeInfo(): void {
    this.infoOpen.set(false);
    this.addOpen.set(false);
    this.renaming.set(false);
    this.confirmAction.set(null);
    const back = this.infoReturnFocus;
    this.infoReturnFocus = null;
    if (back?.isConnected) setTimeout(() => back.focus(), 0);
  }

  public async loadMembers(): Promise<void> {
    const conv = this.activeConv();
    if (!conv) return;
    this.membersLoading.set(true);
    this.membersError.set(false);
    try {
      this.members.set(await this.commService.getMembers(conv.id));
    } catch {
      this.membersError.set(true);
    } finally {
      this.membersLoading.set(false);
    }
  }

  public startRename(): void {
    this.renameText.set(this.activeConv()?.title || '');
    this.renaming.set(true);
  }

  public async saveRename(): Promise<void> {
    const conv = this.activeConv();
    const t = this.renameText().trim();
    if (!conv || !t || t.length > 120) return;
    try {
      const updated = await this.commService.renameGroup(conv.id, t);
      this.activeConv.set({ ...conv, ...updated, title: updated?.title ?? t });
      this.renaming.set(false);
    } catch {
      this.toast.error('تغییر نام گروه انجام نشد');
    }
  }

  public openAdd(): void {
    this.pickerSearch.set('');
    this.pickedIds.set([]);
    this.groupError.set('');
    this.addOpen.set(true);
  }

  public async submitAddMembers(): Promise<void> {
    const conv = this.activeConv();
    if (!conv || this.pickedIds().length === 0 || this.groupBusy()) return;
    this.groupBusy.set(true);
    this.groupError.set('');
    try {
      await this.commService.addMembers(conv.id, this.pickedIds());
      this.addOpen.set(false);
      this.pickedIds.set([]);
      await this.loadMembers();
    } catch (e) {
      this.groupError.set(this.groupErrorText(e, 'افزودن عضو انجام نشد'));
    } finally {
      this.groupBusy.set(false);
    }
  }

  public askRemove(m: ConversationMember): void {
    this.confirmAction.set({ kind: 'remove', member: m });
    setTimeout(() => document.getElementById('confirm-cancel')?.focus(), 0);
  }

  public askLeave(): void {
    this.confirmAction.set({ kind: 'leave' });
    setTimeout(() => document.getElementById('confirm-cancel')?.focus(), 0);
  }

  public cancelConfirm(): void {
    this.confirmAction.set(null);
  }

  public async runConfirm(): Promise<void> {
    const conv = this.activeConv();
    const action = this.confirmAction();
    if (!conv || !action) return;
    this.confirmAction.set(null);
    try {
      if (action.kind === 'remove') {
        await this.commService.removeMember(conv.id, action.member.id);
        await this.loadMembers();
      } else {
        await this.commService.leaveGroup(conv.id);
        this.closeInfo();
        this.activeConv.set(null);
        this.activeTab.set('conversations');
      }
    } catch {
      this.toast.error(action.kind === 'remove' ? 'حذف عضو انجام نشد' : 'ترک گروه انجام نشد');
    }
  }

  public async toggleRole(m: ConversationMember): Promise<void> {
    const conv = this.activeConv();
    if (!conv || !this.isOwner() || m.role === 'owner') return;
    try {
      await this.commService.setMemberRole(conv.id, m.id, m.role === 'admin' ? 'member' : 'admin');
      await this.loadMembers();
    } catch {
      this.toast.error('تغییر نقش انجام نشد');
    }
  }

  public async toggleGroupMute(): Promise<void> {
    const conv = this.activeConv();
    if (!conv) return;
    const next = !conv.is_muted;
    try {
      await this.commService.muteConversation(conv.id, next);
      this.activeConv.set({ ...conv, is_muted: next });
    } catch {
      this.toast.error('تغییر وضعیت صدا انجام نشد');
    }
  }

  // ─── پیام‌های گروه ───
  public senderColor(msg: ChatMessage): string {
    const id = Math.abs(Number(msg.sender) || 0);
    return ChatDrawerComponent.SENDER_COLORS[id % ChatDrawerComponent.SENDER_COLORS.length];
  }

  // ─── «خوانده‌شده توسط» (فقط گروه) ───
  public readByMsg = signal<ChatMessage | null>(null);
  public readByLoading = signal<boolean>(false);
  public readByError = signal<boolean>(false);
  public readByStatus = signal<ReadStatus | null>(null);
  private readByReturnFocus: HTMLElement | null = null;
  /** شمارهٔ آخرین درخواست؛ پاسخ دیرِ درخواست قبلی نادیده گرفته می‌شود */
  private readBySeq = 0;

  /** کاربر فقط وقتی گروه را می‌بیند و پیام ارسال‌شده و واقعی (نه موقت) باشد */
  public canShowReadBy(msg: ChatMessage): boolean {
    return this.isGroup() && !!msg.is_me && !msg.is_pending && msg.delivery_status !== 'failed' && Number.isFinite(Number(msg.id));
  }

  public readByReaders(): { user_id: number; name: string }[] {
    const msg = this.readByMsg();
    const st = this.readByStatus();
    if (!msg || !st) return [];
    const mid = Number(msg.id);
    const me = this.currentUserId();
    return st.members
      .filter(m => m.user_id !== me && m.last_read_message_id != null && Number(m.last_read_message_id) >= mid)
      .map(m => ({ user_id: m.user_id, name: m.name }));
  }

  public async openReadBy(msg: ChatMessage): Promise<void> {
    if (!this.canShowReadBy(msg)) return;
    this.readByReturnFocus = document.activeElement as HTMLElement | null;
    this.readByMsg.set(msg);
    this.readByStatus.set(null);
    setTimeout(() => document.getElementById('read-by-title')?.focus(), 0);
    await this.loadReadBy();
  }

  public async loadReadBy(): Promise<void> {
    const conv = this.activeConv();
    if (!conv) return;
    const seq = ++this.readBySeq;
    this.readByLoading.set(true);
    this.readByError.set(false);
    try {
      const status = await this.commService.getReadStatus(conv.id);
      if (seq === this.readBySeq) this.readByStatus.set(status);
    } catch {
      if (seq === this.readBySeq) this.readByError.set(true);
    } finally {
      if (seq === this.readBySeq) this.readByLoading.set(false);
    }
  }

  public closeReadBy(): void {
    this.readBySeq++;
    this.readByLoading.set(false);
    this.readByMsg.set(null);
    this.readByStatus.set(null);
    this.readByError.set(false);
    const back = this.readByReturnFocus;
    this.readByReturnFocus = null;
    if (back?.isConnected) setTimeout(() => back.focus(), 0);
  }

  public onDialogKey(ev: KeyboardEvent, close: () => void): void {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      close();
    }
  }
}
