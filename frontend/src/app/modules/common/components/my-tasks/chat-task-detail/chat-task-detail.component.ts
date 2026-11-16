import { AfterViewInit, Component, ElementRef, HostListener, effect, inject, input, output, signal, untracked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule, FormControl } from '@angular/forms';
import { NgPersianDatepickerModule } from 'ng-persian-datepicker';
import {
  CHAT_TASK_STATUS_LABELS,
  ChatTask,
  ChatTaskActionName,
  ChatTaskAttachment,
  ChatTaskBranch,
  ChatTasksService,
  chatTaskErrorText,
} from '../../../../../core/services/chat-tasks.service';
import { CommunicationService, chatOnlineOnlyText, openChatFromNotification } from '../../../../../core/services/communication.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { ConfirmDialogService } from '../../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { LoadingSkeletonComponent } from '../../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { saveBlob } from '../../../../../core/platform/file-output';
import { formatFileSizeFa } from '../../../../../core/utils/file-size';
import { pickedDateTime } from '../../communications/chat-drawer/chat-reminder-presets';

const BRANCH_OUTCOME_LABELS: Record<string, string> = {
  acted: 'انجام شد',
  done: 'انجام شد',
  declined: 'نمی‌توانم',
  cancelled: 'لغو شد',
};

/**
 * جزئیات کار چت (چ۷) در «کارهای من»: گیرنده «شروع کردم»، «انجام شد» و «نمی‌توانم» (دلیل اجباری) روی شاخهٔ
 * خودش؛ سازنده «لغو» و «تغییر مهلت». همه فقط آنلاین؛ متن نوشته‌شده با خطا پاک نمی‌شود.
 */
@Component({
  selector: 'app-chat-task-detail',
  standalone: true,
  imports: [CommonModule, FormsModule, ReactiveFormsModule, NgPersianDatepickerModule, SvgIconDirective, LoadingSkeletonComponent],
  template: `
  <div role="dialog" aria-modal="true" aria-labelledby="chat-task-detail-title" data-testid="chat-task-detail"
       class="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
    <div class="bg-surface rounded-3xl border border-line shadow-2xl w-full max-w-md p-5 flex flex-col gap-3 text-xs max-h-full overflow-y-auto">
      <div class="flex items-center justify-between gap-2 border-b border-line pb-2.5">
        <h3 id="chat-task-detail-title" class="text-sm font-black text-fg truncate">{{ task()?.title || 'کار' }}</h3>
        <button type="button" (click)="closed.emit()" title="بستن" aria-label="بستن" data-testid="chat-task-detail-close"
                class="w-10 h-10 rounded-xl text-fg-muted hover:bg-surface-muted flex items-center justify-center cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
          <svg class="w-4 h-4" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" appIcon="x"></svg>
        </button>
      </div>

      <app-loading-skeleton *ngIf="loading()" type="text" [lines]="3"></app-loading-skeleton>
      <p *ngIf="loadError()" role="alert" data-testid="chat-task-detail-error" class="font-bold text-rose-600">{{ loadError() }}</p>

      <ng-container *ngIf="task() as t">
        <div class="flex items-center gap-2 flex-wrap">
          <span data-testid="chat-task-status" class="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-100 font-bold">{{ statusLabel(t) }}</span>
          <span *ngIf="t.priority === 'urgent'" data-testid="chat-task-urgent" class="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 font-bold">فوری</span>
          <span *ngIf="t.created_by" class="text-fg-muted">از طرف: {{ t.is_creator ? 'خودم' : t.created_by.name }}</span>
        </div>

        <p *ngIf="t.description" class="whitespace-pre-line break-words text-fg">{{ t.description }}</p>

        <blockquote *ngIf="t.message_text || t.sender_name" class="border-s-4 border-indigo-300 bg-surface-muted rounded-xl p-2.5">
          <span class="block font-bold text-fg-muted mb-1">{{ t.sender_name }}</span>
          <span class="whitespace-pre-line break-words text-fg">{{ t.message_text }}</span>
        </blockquote>

        <ul *ngIf="t.attachments.length" class="flex flex-col gap-1">
          <li *ngFor="let a of t.attachments">
            <button type="button" (click)="download(a)" [title]="'دریافت ' + a.file_name" [attr.aria-label]="'دریافت ' + a.file_name"
                    class="w-full min-h-[40px] px-2.5 rounded-xl border border-line flex items-center gap-2 hover:bg-surface-muted cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
              <svg class="w-4 h-4" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" appIcon="download"></svg>
              <span class="flex-1 truncate text-start">{{ a.file_name }}</span>
              <span class="text-fg-muted">{{ fileSize(a.file_size) }}</span>
            </button>
          </li>
        </ul>

        <button *ngIf="t.can_open_message" type="button" (click)="openMessage(t)" data-testid="chat-task-open-message"
                title="رفتن به پیام در گفتگو" aria-label="رفتن به پیام در گفتگو"
                class="self-start min-h-[40px] px-3 rounded-xl border border-line text-fg font-bold flex items-center gap-1.5 hover:bg-surface-muted cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
          <svg class="w-4 h-4" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" appIcon="message-square"></svg>
          <span>رفتن به پیام</span>
        </button>

        <!-- شاخه‌های گیرنده -->
        <ul class="flex flex-col gap-2" data-testid="chat-task-branches">
          <li *ngFor="let b of t.branches" data-testid="chat-task-branch" class="border border-line rounded-xl p-2.5 flex flex-col gap-1.5">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span class="font-bold text-fg">{{ b.is_mine ? 'خودم' : (b.target?.name || '') }}</span>
              <span class="text-fg-muted">{{ branchLabel(b) }}</span>
            </div>
            <span *ngIf="b.due_at_shamsi" class="text-fg-muted">مهلت: {{ b.due_at_shamsi }}</span>
            <p *ngIf="b.reply" class="whitespace-pre-line break-words text-fg bg-surface-muted rounded-lg p-2">{{ b.reply }}</p>

            <ng-container *ngIf="b.is_mine && b.is_open">
              <textarea rows="2" maxlength="2000" [(ngModel)]="replyText" [attr.aria-label]="'پاسخ یا دلیل'"
                        placeholder="پاسخ (اختیاری) یا دلیل «نمی‌توانم»" data-testid="chat-task-reply"
                        class="w-full px-2.5 py-1.5 rounded-xl border border-line bg-surface text-fg"></textarea>
              <div class="grid grid-cols-3 gap-2">
                <button *ngIf="!b.started_at" type="button" (click)="act('start', b)" [disabled]="busy()" data-testid="chat-task-start"
                        title="شروع کردم" aria-label="شروع کردم"
                        class="min-h-[40px] rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 font-bold disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">شروع</button>
                <button type="button" (click)="act('done', b)" [disabled]="busy()" data-testid="chat-task-done"
                        title="انجام شد" aria-label="انجام شد"
                        class="min-h-[40px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">انجام شد</button>
                <button type="button" (click)="act('decline', b)" [disabled]="busy()" data-testid="chat-task-decline"
                        title="نمی‌توانم انجام دهم (نوشتن دلیل لازم است)" aria-label="نمی‌توانم انجام دهم"
                        class="min-h-[40px] rounded-xl border border-rose-200 bg-rose-50 text-rose-700 font-bold disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">نمی‌توانم</button>
              </div>
            </ng-container>
          </li>
        </ul>

        <!-- اقدام‌های سازنده روی همهٔ شاخه‌های باز -->
        <div *ngIf="t.is_creator && hasOpenBranch(t)" class="border-t border-line pt-3 flex flex-col gap-2" data-testid="chat-task-creator-actions">
          <div *ngIf="dueEditing()" class="flex items-start gap-2">
            <ng-persian-datepicker [(uiIsVisible)]="datePickerOpen" [dateInitValue]="false"
                                   (dateOnSelect)="onDateSelect($event)" class="datepicker-inline flex-1 block relative cursor-pointer">
              <input type="text" [formControl]="dateCtrl" (click)="datePickerOpen = true" readonly
                     placeholder="تاریخ" aria-label="تاریخ مهلت تازه" data-testid="chat-task-new-due"
                     class="w-full min-h-[40px] px-3 rounded-xl border border-line bg-surface font-bold text-fg cursor-pointer" />
            </ng-persian-datepicker>
            <input type="time" [ngModel]="dueTime()" (ngModelChange)="dueTime.set($event)" aria-label="ساعت مهلت تازه" dir="ltr"
                   class="min-h-[40px] px-2 rounded-xl border border-line bg-surface font-bold text-fg" />
            <button type="button" (click)="saveDue()" [disabled]="busy()" data-testid="chat-task-save-due"
                    class="min-h-[40px] px-3 rounded-xl bg-indigo-600 text-white font-bold disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">ثبت</button>
          </div>
          <div class="flex items-center gap-2 justify-end">
            <button type="button" (click)="dueEditing.set(!dueEditing())" data-testid="chat-task-edit-due"
                    title="تغییر مهلت" aria-label="تغییر مهلت" [attr.aria-expanded]="dueEditing()"
                    class="min-h-[40px] px-3 rounded-xl border border-line text-fg font-bold flex items-center gap-1.5 hover:bg-surface-muted cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
              <svg class="w-4 h-4" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" appIcon="clock"></svg>
              <span>مهلت</span>
            </button>
            <button type="button" (click)="cancelTask()" [disabled]="busy()" data-testid="chat-task-cancel"
                    title="لغو کار برای همهٔ گیرنده‌ها" aria-label="لغو کار"
                    class="min-h-[40px] px-3 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
              <svg class="w-4 h-4" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" appIcon="x"></svg>
              <span>لغو</span>
            </button>
          </div>
        </div>

        <p *ngIf="actionError()" role="alert" data-testid="chat-task-action-error" class="font-bold text-rose-600">{{ actionError() }}</p>
      </ng-container>
    </div>
  </div>
  `,
})
export class ChatTaskDetailComponent implements AfterViewInit {
  private readonly chatTasks = inject(ChatTasksService);
  private readonly comm = inject(CommunicationService);
  private readonly toast = inject(ToastService);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly taskId = input.required<number>();
  readonly closed = output<void>();
  /** کار عوض شد (برای تازه کردن فهرست‌ها) */
  readonly changed = output<ChatTask>();

  readonly task = signal<ChatTask | null>(null);
  readonly loading = signal(false);
  readonly loadError = signal('');
  readonly actionError = signal('');
  readonly busy = signal(false);
  readonly dueEditing = signal(false);
  readonly dueTime = signal('17:00');
  readonly dateCtrl = new FormControl('');
  datePickerOpen = false;
  replyText = '';
  private dueGregorian: string | null = null;

  ngAfterViewInit(): void {
    setTimeout(() => this.host.nativeElement.querySelector<HTMLElement>('[data-testid="chat-task-detail-close"]')?.focus(), 0);
  }

  /** Escape پنجره را می‌بندد؛ وقتی دیالوگ تأیید باز است فقط همان بسته می‌شود */
  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.confirmDialog.isOpen()) return;
    this.closed.emit();
  }

  /** با هر شناسهٔ تازه (پیوند دیگری در همان صفحه) دوباره خوانده می‌شود */
  private readonly loadOnId = effect(() => {
    this.taskId();
    untracked(() => {
      this.task.set(null);
      this.actionError.set('');
      this.replyText = '';
      void this.load();
    });
  });

  async load(): Promise<void> {
    this.loading.set(true);
    this.loadError.set('');
    try {
      this.task.set(await this.chatTasks.get(this.taskId()));
    } catch (e: any) {
      this.loadError.set(e?.status === 404 ? 'این کار پیدا نشد یا دسترسی به آن ندارید' : chatTaskErrorText(e, 'بارگذاری کار انجام نشد'));
    } finally {
      this.loading.set(false);
    }
  }

  statusLabel(t: ChatTask): string {
    return CHAT_TASK_STATUS_LABELS[t.status] || t.status;
  }

  branchLabel(b: ChatTaskBranch): string {
    if (b.is_open) return b.started_at ? 'در حال انجام' : 'باز';
    return BRANCH_OUTCOME_LABELS[b.outcome || ''] || 'بسته';
  }

  hasOpenBranch(t: ChatTask): boolean {
    return t.branches.some(b => b.is_open);
  }

  fileSize(n: number): string {
    return formatFileSizeFa(n);
  }

  private online(action: string): boolean {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) return true;
    this.actionError.set(chatOnlineOnlyText(action));
    return false;
  }

  async act(action: Extract<ChatTaskActionName, 'start' | 'done' | 'decline'>, b: ChatTaskBranch): Promise<void> {
    const t = this.task();
    if (!t || this.busy()) return;
    const reason = this.replyText.trim();
    if (action === 'decline' && !reason) {
      this.actionError.set('برای «نمی‌توانم» نوشتن دلیل لازم است');
      return;
    }
    if (!this.online('اقدام روی کار')) return;
    await this.run(() => this.chatTasks.act(t.id, action, {
      branchId: b.task_id, reason: action === 'start' ? undefined : reason, revision: b.revision,
    }), action === 'start' ? 'ثبت شد' : action === 'done' ? 'کار انجام شد' : 'ثبت شد');
    if (!this.actionError() && action !== 'start') this.replyText = '';
  }

  async cancelTask(): Promise<void> {
    const t = this.task();
    if (!t || this.busy() || !this.online('لغو کار')) return;
    const ok = await this.confirmDialog.open({
      title: 'لغو کار',
      message: 'کار برای همهٔ گیرندگان لغو می‌شود. ادامه می‌دهید؟',
      confirmText: 'لغو کار',
      type: 'danger',
    });
    if (ok !== true) return;
    await this.run(() => this.chatTasks.act(t.id, 'cancel'), 'کار لغو شد');
  }

  onDateSelect(event: any): void {
    const shamsi = typeof event === 'string' ? event : (event?.shamsi || '');
    this.dueGregorian = typeof event === 'string' ? null : (event?.gregorian || null);
    this.dateCtrl.setValue(shamsi, { emitEvent: false });
  }

  async saveDue(): Promise<void> {
    const t = this.task();
    if (!t || this.busy()) return;
    const at = pickedDateTime(this.dueGregorian, this.dueTime());
    if (!at) {
      this.actionError.set('تاریخ و ساعت مهلت را وارد کنید');
      return;
    }
    if (at.getTime() <= Date.now()) {
      this.actionError.set('مهلت باید در آینده باشد');
      return;
    }
    if (!this.online('تغییر مهلت')) return;
    await this.run(() => this.chatTasks.act(t.id, 'set_due', { dueAt: at }), 'مهلت تغییر کرد');
    if (!this.actionError()) this.dueEditing.set(false);
  }

  private async run(call: () => Promise<ChatTask>, okText: string): Promise<void> {
    this.busy.set(true);
    this.actionError.set('');
    try {
      const updated = await call();
      this.task.set(updated);
      this.toast.success(okText);
      this.changed.emit(updated);
    } catch (e: any) {
      this.actionError.set(chatTaskErrorText(e, 'اقدام انجام نشد', 'اقدام روی کار'));
      // نسخهٔ کهنه یا کار بسته‌شده: وضعیت تازه را بخوان
      if (e?.status === 409) void this.reloadQuietly();
    } finally {
      this.busy.set(false);
    }
  }

  private async reloadQuietly(): Promise<void> {
    try {
      this.task.set(await this.chatTasks.get(this.taskId()));
    } catch { /* خطای بارگذاری دوباره، پیام اقدام را نگه می‌دارد */ }
  }

  async download(a: ChatTaskAttachment): Promise<void> {
    try {
      const blob = await this.chatTasks.downloadAttachment(a);
      await saveBlob(blob, a.file_name);
    } catch (e: any) {
      this.toast.error(chatTaskErrorText(e, 'دریافت فایل انجام نشد', 'دریافت فایل'));
    }
  }

  openMessage(t: ChatTask): void {
    this.closed.emit();
    openChatFromNotification(this.comm, { notification_type: 'chat_message', conversation_id: t.conversation_id, message_id: t.message_id });
  }
}
