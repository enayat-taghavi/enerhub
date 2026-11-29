import {
  ChangeDetectorRef,
  Component,
  Injector,
  Input,
  OnChanges,
  OnInit,
  SimpleChanges,
  inject
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../../../../../core/api/api.service';
import { HttpContext } from '@angular/common/http';
import { SKIP_OFFLINE } from '../../../../../core/interceptors/offline.interceptor';
import { SKIP_GLOBAL_ERROR_TOAST } from '../../../../../core/error/error.interceptor';
import { PermissionService } from '../../../../../core/services/permission.service';
import { TasksAccessService } from '../../../../../core/services/tasks-access.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { ToggleSwitchComponent } from '../../../../../shared/components/toggle-switch/toggle-switch.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';

export type UserContactScope = '' | 'section' | 'project' | 'company' | 'all';

export interface UserChatPolicy {
  user_id: number;
  chat_allowed: boolean;
  contact_scope: UserContactScope;
  updated_by?: number | null;
  updated_at?: string | null;
}

@Component({
  selector: 'app-user-chat-policy',
  standalone: true,
  imports: [CommonModule, FormsModule, SvgIconDirective, ToggleSwitchComponent],
  templateUrl: './user-chat-policy.html'
})
export class UserChatPolicyComponent implements OnInit, OnChanges {
  @Input({ required: true }) userId!: number;

  private api = inject(ApiService);
  private permission = inject(PermissionService);
  private toast = inject(ToastService, { optional: true });
  private cdr = inject(ChangeDetectorRef);
  private injector = inject(Injector);
  private readonly tasksAccess = this.resolveTasksAccess();

  loading = false;
  hidden = false;
  error = '';
  saving = false;

  chatAllowed = true;
  contactScope: UserContactScope = '';
  savedScope: UserContactScope = '';

  tasksAllowed = true;
  tasksLoaded = false;
  tasksHidden = false;
  tasksSaving = false;
  tasksError = '';

  private loadSeq = 0;

  private resolveTasksAccess(): TasksAccessService | null {
    try {
      return this.injector.get(TasksAccessService, null);
    } catch {
      return null;
    }
  }

  /** ۴۰۳ و خطاها را خود کارت نشان می‌دهد؛ تغییر سیاست هرگز در صف آفلاین نمی‌رود */
  private ctx(): HttpContext {
    return new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true);
  }

  get isSuperuser(): boolean {
    return this.permission.isSuperuser();
  }

  get isScopeDisabled(): boolean {
    return this.saving || (this.savedScope === 'all' && !this.isSuperuser);
  }

  ngOnInit(): void {
    if (this.userId) void this.load();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['userId'] && !changes['userId'].firstChange) {
      void this.load();
    }
  }

  async load(): Promise<void> {
    if (!this.userId) return;
    const seq = ++this.loadSeq;
    this.loading = true;
    this.hidden = false;
    this.error = '';
    this.cdr.markForCheck();

    try {
      const res = await firstValueFrom(
        this.api.get<UserChatPolicy>(`communications/policies/users/${this.userId}`, undefined, { context: this.ctx() })
      );
      if (seq !== this.loadSeq) return;
      this.chatAllowed = res.chat_allowed;
      this.contactScope = res.contact_scope ?? '';
      this.savedScope = res.contact_scope ?? '';
      this.loading = false;
      void this.loadTasksPolicy(seq);
    } catch (err: unknown) {
      if (seq !== this.loadSeq) return;
      this.loading = false;
      const status = (err as { status?: number })?.status;
      if (status === 403) {
        this.hidden = true;
      } else {
        this.error = 'دریافت تنظیمات پیام‌رسان ممکن نشد.';
      }
    }
    this.cdr.markForCheck();
  }

  setAllowed(allowed: boolean): void {
    if (this.saving || allowed === this.chatAllowed) return;
    const prevAllowed = this.chatAllowed;
    const prevScope = this.contactScope;
    this.chatAllowed = allowed;
    void this.save(prevAllowed, prevScope);
  }

  setScope(scope: UserContactScope): void {
    if (this.saving || scope === this.contactScope) return;
    const prevAllowed = this.chatAllowed;
    const prevScope = this.contactScope;
    this.contactScope = scope;
    void this.save(prevAllowed, prevScope);
  }

  private async save(prevAllowed: boolean, prevScope: UserContactScope): Promise<void> {
    this.saving = true;
    this.cdr.markForCheck();

    try {
      const res = await firstValueFrom(
        this.api.put<UserChatPolicy>(`communications/policies/users/${this.userId}`, {
          chat_allowed: this.chatAllowed,
          contact_scope: this.contactScope
        }, { context: this.ctx() })
      );
      this.chatAllowed = res.chat_allowed;
      this.contactScope = res.contact_scope ?? '';
      this.savedScope = res.contact_scope ?? '';
      this.toast?.success('تنظیمات پیام‌رسان ذخیره شد');
    } catch (err: unknown) {
      this.chatAllowed = prevAllowed;
      this.contactScope = prevScope;
      const msg = this.extractError(err, 'ذخیرهٔ تنظیمات پیام‌رسان ممکن نشد.');
      this.toast?.error(msg);
    } finally {
      this.saving = false;
      this.cdr.markForCheck();
    }
  }

  setTasksAllowed(allowed: boolean): void {
    if (!this.tasksAccess || this.tasksSaving || allowed === this.tasksAllowed) return;
    const prev = this.tasksAllowed;
    this.tasksAllowed = allowed;
    void this.saveTasksPolicy(prev);
  }

  reloadTasksPolicy(): void {
    if (!this.userId) return;
    void this.loadTasksPolicy(this.loadSeq);
  }

  private async loadTasksPolicy(seq: number): Promise<void> {
    if (!this.tasksAccess) {
      this.tasksLoaded = false;
      this.tasksHidden = true;
      this.tasksError = '';
      return;
    }
    this.tasksHidden = false;
    this.tasksError = '';
    try {
      const policy = await this.tasksAccess.getPolicy(this.userId);
      if (seq !== this.loadSeq) return;
      this.tasksAllowed = policy.tasks_allowed;
      this.tasksLoaded = true;
    } catch (err: unknown) {
      if (seq !== this.loadSeq) return;
      this.tasksLoaded = false;
      const status = (err as { status?: number })?.status;
      if (status === 403 || status === 404) {
        this.tasksHidden = true;
      } else {
        this.tasksError = 'دریافت تنظیمات کارها ممکن نشد.';
      }
    }
    this.cdr.markForCheck();
  }

  private async saveTasksPolicy(prev: boolean): Promise<void> {
    if (!this.tasksAccess) return;
    this.tasksSaving = true;
    this.cdr.markForCheck();

    try {
      const res = await this.tasksAccess.setPolicy(this.userId, this.tasksAllowed);
      this.tasksAllowed = res.tasks_allowed;
      this.toast?.success('تنظیمات کارها ذخیره شد');
    } catch (err: unknown) {
      this.tasksAllowed = prev;
      const msg = this.extractError(err, 'ذخیرهٔ تنظیمات کارها ممکن نشد.');
      this.toast?.error(msg);
    } finally {
      this.tasksSaving = false;
      this.cdr.markForCheck();
    }
  }

  private extractError(err: unknown, fallback: string): string {
    const error = (err as { error?: unknown })?.error;
    if (!error) return fallback;
    if (typeof error === 'string') return error;
    if (typeof error === 'object') {
      const errObj = error as Record<string, unknown>;
      if (typeof errObj['error'] === 'string' && errObj['error']) {
        return errObj['error'];
      }
      if (typeof errObj['detail'] === 'string' && errObj['detail']) {
        return errObj['detail'];
      }
      const values = Object.values(errObj);
      if (values.length > 0) {
        const first = values[0];
        if (typeof first === 'string' && first) return first;
        if (Array.isArray(first) && first.length > 0 && typeof first[0] === 'string' && first[0]) {
          return first[0];
        }
      }
    }
    return fallback;
  }
}
