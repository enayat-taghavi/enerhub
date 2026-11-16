import { AfterViewInit, Component, ElementRef, HostListener, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule, FormControl } from '@angular/forms';
import { NgPersianDatepickerModule } from 'ng-persian-datepicker';
import { firstValueFrom } from 'rxjs';
import { ChatMessage, chatOnlineOnlyText } from '../../../../../core/services/communication.service';
import { ChatTask, ChatTaskPriority, ChatTasksService, chatTaskErrorText } from '../../../../../core/services/chat-tasks.service';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { WorkflowApiService } from '../../../../../core/api/workflow-api.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { LoadingSkeletonComponent } from '../../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { pickedDateTime } from '../chat-drawer/chat-reminder-presets';

/** سقف گیرنده‌های یک کار (همان سقف سرور) */
export const CHAT_TASK_MAX_TARGETS = 20;

export interface ChatTaskPerson {
  id: number;
  name: string;
  /** عضو همین گفتگو (بالای فهرست) */
  inConversation?: boolean;
  isMe?: boolean;
}

/**
 * چیدن گیرنده‌ها: «خودم» اول، بعد اعضای همین گفتگو، بعد بقیهٔ همکاران شرکت (تصمیم ۶).
 * فقط همکاران شرکت انتخاب‌شده (candidates) می‌آیند؛ عضو گفتگو که عضو شرکت نیست کنار می‌رود.
 */
export function orderChatTaskPeople(
  me: { id: number; name: string } | null,
  candidates: { id: number; name: string }[],
  conversationMemberIds: number[]
): ChatTaskPerson[] {
  const members = new Set(conversationMemberIds.map(Number));
  const out: ChatTaskPerson[] = [];
  if (me) out.push({ id: me.id, name: 'خودم', isMe: true, inConversation: true });
  const rest = candidates.filter(c => !me || c.id !== me.id);
  out.push(...rest.filter(c => members.has(c.id)).map(c => ({ ...c, inConversation: true })));
  out.push(...rest.filter(c => !members.has(c.id)));
  return out;
}

/** عنوان پیش‌فرض از متن پیام: خط اول، حداکثر ۸۰ نویسه */
export function chatTaskDefaultTitle(text: string | null | undefined): string {
  const first = String(text || '').split(/\r?\n/).map(s => s.trim()).find(Boolean) || '';
  return first.length > 80 ? first.slice(0, 79) + '…' : first;
}

/**
 * فرم کوتاه «ساخت کار» از پیام (چ۷). فقط آنلاین: درخواست بی صف آفلاین فرستاده می‌شود و خطای اتصال
 * پیام «نیاز به اتصال» می‌دهد؛ متن نوشته‌شده تا بستن فرم می‌ماند.
 */
@Component({
  selector: 'app-chat-task-form',
  standalone: true,
  imports: [CommonModule, FormsModule, ReactiveFormsModule, NgPersianDatepickerModule, SvgIconDirective, LoadingSkeletonComponent],
  template: `
  <div data-back-closes data-testid="chat-task-form"
       class="absolute inset-0 z-[80] bg-surface-canvas/80 flex items-center justify-center p-4">
    <div role="dialog" aria-modal="true" aria-labelledby="chat-task-title"
         class="w-full max-w-sm bg-surface border border-line rounded-2xl shadow-xl p-4 max-h-full overflow-y-auto space-y-3">
      <div class="flex items-center justify-between gap-2">
        <h3 id="chat-task-title" class="text-sm font-bold text-fg">ساخت کار</h3>
        <button type="button" (click)="close()" title="بستن" aria-label="بستن"
                class="w-10 h-10 rounded-xl flex items-center justify-center text-fg-muted hover:bg-surface-muted cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" appIcon="x" aria-hidden="true"></svg>
        </button>
      </div>

      <input type="text" maxlength="200" [ngModel]="title()" (ngModelChange)="title.set($event)"
             placeholder="عنوان" aria-label="عنوان کار" data-testid="chat-task-title-input"
             class="w-full min-h-[40px] px-3 rounded-xl border border-line bg-surface text-xs font-bold text-fg" />

      <select *ngIf="companies().length > 1" [ngModel]="companyId()" (ngModelChange)="onCompanyChange($event)"
              aria-label="شرکت" data-testid="chat-task-company"
              class="w-full min-h-[40px] px-3 rounded-xl border border-line bg-surface text-xs font-bold text-fg">
        <option *ngFor="let c of companies()" [ngValue]="c.id">{{ c.name }}</option>
      </select>

      <div>
        <div class="flex items-center justify-between mb-1">
          <span class="text-[11px] font-bold text-fg-muted">گیرنده</span>
          <span class="text-[11px] text-fg-muted" data-testid="chat-task-target-count">{{ selected().size.toLocaleString('fa-IR') }} از {{ maxTargets.toLocaleString('fa-IR') }}</span>
        </div>
        <input type="search" [ngModel]="search()" (ngModelChange)="search.set($event)" placeholder="جستجو"
               aria-label="جستجوی گیرنده" data-testid="chat-task-search"
               class="w-full min-h-[40px] px-3 rounded-xl border border-line bg-surface text-xs text-fg mb-1" />
        <app-loading-skeleton *ngIf="peopleLoading()" type="text" [lines]="2"></app-loading-skeleton>
        <p *ngIf="peopleError()" role="alert" class="text-xs text-rose-600">{{ peopleError() }}</p>
        <ul class="max-h-44 overflow-y-auto divide-y divide-line border border-line rounded-xl" data-testid="chat-task-people">
          <li *ngFor="let p of visiblePeople(); trackBy: trackPerson">
            <label class="flex items-center gap-2 px-3 min-h-[40px] text-xs text-fg cursor-pointer hover:bg-surface-muted">
              <input type="checkbox" class="w-5 h-5 shrink-0" [checked]="selected().has(p.id)" (change)="toggle(p.id)"
                     [disabled]="!selected().has(p.id) && selected().size >= maxTargets"
                     [attr.data-testid]="'chat-task-person-' + p.id" />
              <span class="flex-1 truncate" [class.font-bold]="p.isMe">{{ p.name }}</span>
              <span *ngIf="p.inConversation && !p.isMe" class="text-xs text-fg-muted" title="عضو این گفتگو" aria-label="عضو این گفتگو">گفتگو</span>
            </label>
          </li>
        </ul>
      </div>

      <div class="grid grid-cols-2 gap-2" role="radiogroup" aria-label="اولویت">
        <button type="button" role="radio" [attr.aria-checked]="priority() === 'normal'" (click)="priority.set('normal')"
                data-testid="chat-task-priority-normal"
                class="min-h-[40px] rounded-xl border text-xs font-bold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                [ngClass]="priority() === 'normal' ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-line text-fg'">عادی</button>
        <button type="button" role="radio" [attr.aria-checked]="priority() === 'urgent'" (click)="priority.set('urgent')"
                data-testid="chat-task-priority-urgent"
                class="min-h-[40px] rounded-xl border text-xs font-bold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                [ngClass]="priority() === 'urgent' ? 'border-rose-500 bg-rose-50 text-rose-700' : 'border-line text-fg'">فوری</button>
      </div>

      <div class="flex items-start gap-2">
        <ng-persian-datepicker [(uiIsVisible)]="datePickerOpen" [dateInitValue]="false"
                               (dateOnSelect)="onDateSelect($event)" class="datepicker-inline flex-1 block relative cursor-pointer">
          <input type="text" [formControl]="dateCtrl" (click)="datePickerOpen = true" readonly
                 placeholder="مهلت (اختیاری)" aria-label="تاریخ مهلت" data-testid="chat-task-due-date"
                 class="w-full min-h-[40px] px-3 rounded-xl border border-line bg-surface text-xs font-bold text-fg cursor-pointer" />
        </ng-persian-datepicker>
        <input type="time" [ngModel]="dueTime()" (ngModelChange)="dueTime.set($event)" aria-label="ساعت مهلت"
               data-testid="chat-task-due-time" dir="ltr"
               class="min-h-[40px] px-2 rounded-xl border border-line bg-surface text-xs font-bold text-fg" />
      </div>

      <textarea rows="2" maxlength="2000" [ngModel]="description()" (ngModelChange)="description.set($event)"
                placeholder="توضیح (اختیاری)" aria-label="توضیح کار" data-testid="chat-task-description"
                class="w-full px-3 py-2 rounded-xl border border-line bg-surface text-xs text-fg"></textarea>

      <p *ngIf="serverError()" role="alert" data-testid="chat-task-error" class="text-xs font-bold text-rose-600">{{ serverError() }}</p>

      <div class="flex justify-end gap-2">
        <button type="button" (click)="close()" data-testid="chat-task-cancel"
                class="min-h-[40px] px-4 rounded-xl border border-line text-xs font-bold text-fg hover:bg-surface-muted cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">انصراف</button>
        <button type="button" (click)="submit()" [disabled]="busy() || selected().size === 0 || !companyId()"
                data-testid="chat-task-submit"
                class="min-h-[40px] px-4 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">ساخت کار</button>
      </div>
    </div>
  </div>
  `,
})
export class ChatTaskFormComponent implements OnInit, AfterViewInit {
  private readonly chatTasks = inject(ChatTasksService);
  private readonly activeCompany = inject(ActiveCompanyService);
  private readonly workflowApi = inject(WorkflowApiService);
  private readonly toast = inject(ToastService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly message = input.required<ChatMessage>();
  readonly me = input<{ id: number; name: string } | null>(null);
  readonly conversationMemberIds = input<number[]>([]);

  readonly closed = output<void>();
  readonly created = output<ChatTask>();

  readonly maxTargets = CHAT_TASK_MAX_TARGETS;
  readonly title = signal('');
  readonly description = signal('');
  readonly priority = signal<ChatTaskPriority>('normal');
  readonly companies = signal<{ id: number; name: string }[]>([]);
  readonly companyId = signal<number | null>(null);
  readonly people = signal<ChatTaskPerson[]>([]);
  readonly peopleLoading = signal(false);
  readonly peopleError = signal('');
  readonly selected = signal<ReadonlySet<number>>(new Set());
  readonly search = signal('');
  readonly dueTime = signal('17:00');
  readonly busy = signal(false);
  readonly serverError = signal('');
  readonly dateCtrl = new FormControl('');
  datePickerOpen = false;
  private dueGregorian: string | null = null;

  readonly visiblePeople = computed(() => {
    const q = this.search().trim();
    const list = this.people();
    return q ? list.filter(p => p.name.includes(q) || this.selected().has(p.id)) : list;
  });

  ngOnInit(): void {
    this.title.set(chatTaskDefaultTitle(this.message().text));
    const list = (this.activeCompany.availableCompanies || []).map(c => ({ id: c.id, name: c.name }));
    this.companies.set(list);
    const active = this.activeCompany.activeCompanyId;
    const initial = list.find(c => c.id === active)?.id ?? list[0]?.id ?? null;
    this.companyId.set(initial);
    if (initial === null) this.peopleError.set('شرکتی برای ساخت کار در دسترس نیست');
    else void this.loadPeople(initial);
  }

  ngAfterViewInit(): void {
    setTimeout(() => this.host.nativeElement.querySelector<HTMLElement>('[data-testid="chat-task-title-input"]')?.focus(), 0);
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.close();
  }

  trackPerson(_: number, p: ChatTaskPerson): number {
    return p.id;
  }

  onCompanyChange(id: number): void {
    this.companyId.set(Number(id));
    // گیرنده‌های شرکت قبلی شاید عضو شرکت تازه نباشند
    this.selected.set(new Set());
    void this.loadPeople(Number(id));
  }

  private async loadPeople(companyId: number): Promise<void> {
    this.peopleLoading.set(true);
    this.peopleError.set('');
    try {
      const candidates = await firstValueFrom(this.workflowApi.getSubstituteCandidates(undefined, companyId));
      if (this.companyId() !== companyId) return;
      this.people.set(orderChatTaskPeople(this.me(), candidates || [], this.conversationMemberIds()));
    } catch (e: any) {
      if (this.companyId() !== companyId) return;
      this.people.set(orderChatTaskPeople(this.me(), [], []));
      this.peopleError.set(chatTaskErrorText(e, 'فهرست همکاران بارگذاری نشد'));
    } finally {
      if (this.companyId() === companyId) this.peopleLoading.set(false);
    }
  }

  toggle(id: number): void {
    const next = new Set(this.selected());
    if (next.has(id)) next.delete(id);
    else if (next.size < CHAT_TASK_MAX_TARGETS) next.add(id);
    this.selected.set(next);
  }

  onDateSelect(event: any): void {
    const shamsi = typeof event === 'string' ? event : (event?.shamsi || '');
    this.dueGregorian = typeof event === 'string' ? null : (event?.gregorian || null);
    this.dateCtrl.setValue(shamsi, { emitEvent: false });
  }

  close(): void {
    this.datePickerOpen = false;
    this.closed.emit();
  }

  async submit(): Promise<void> {
    if (this.busy()) return;
    const companyId = this.companyId();
    if (!companyId || this.selected().size === 0) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.serverError.set(chatOnlineOnlyText('ساخت کار'));
      return;
    }
    let dueAt: Date | null = null;
    if (this.dateCtrl.value) {
      dueAt = pickedDateTime(this.dueGregorian, this.dueTime());
      if (!dueAt) {
        this.serverError.set('تاریخ و ساعت مهلت را درست وارد کنید');
        return;
      }
      if (dueAt.getTime() <= Date.now()) {
        this.serverError.set('مهلت باید در آینده باشد');
        return;
      }
    }
    this.busy.set(true);
    this.serverError.set('');
    try {
      const task = await this.chatTasks.create({
        messageId: this.message().id,
        companyId,
        targets: Array.from(this.selected()),
        title: this.title(),
        description: this.description(),
        priority: this.priority(),
        dueAt,
      });
      this.toast.success('کار ساخته شد');
      this.created.emit(task);
    } catch (e: any) {
      // فرم باز می‌ماند تا متن نوشته‌شده از دست نرود
      this.serverError.set(chatTaskErrorText(e, 'ساخت کار انجام نشد', 'ساخت کار'));
    } finally {
      this.busy.set(false);
    }
  }
}
