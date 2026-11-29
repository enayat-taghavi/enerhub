import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthService } from '../auth/auth.service';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';
import { SKIP_OFFLINE } from '../interceptors/offline.interceptor';
import { TaskAccessResponse, TaskUserPolicy } from '../models/tasks.model';

/** کلید نگه‌داری محلی دسترسی کارها برای هر کاربر */
export const TASKS_ACCESS_STORAGE_KEY = (userId: number) => `wh_tasks_access_u${userId}`;

function readStoredAccess(userId: number): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem(TASKS_ACCESS_STORAGE_KEY(userId));
    if (raw === null) return false;
    if (raw === 'true' || raw === '1') return true;
    if (raw === 'false' || raw === '0') return false;
    const parsed = JSON.parse(raw);
    return typeof parsed === 'boolean' ? parsed : parsed?.allowed === true;
  } catch {
    return false;
  }
}

function writeStoredAccess(userId: number, allowed: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TASKS_ACCESS_STORAGE_KEY(userId), JSON.stringify(allowed));
    }
  } catch {
    // پر بودن حافظه: نسخهٔ قبلی می‌ماند
  }
}

/**
 * وضعیت دسترسی کاربر به سیستم مستقل «کارها».
 * مقدار همگام و بی‌انتظار از localStorage خوانده می‌شود و با پاسخ موفق سرور تازه می‌شود؛
 * خطای شبکه یا سرور هرگز مقدار ذخیره‌شده را پاک نمی‌کند.
 */
@Injectable({ providedIn: 'root' })
export class TasksAccessService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly base = `${environment.apiUrl}/tasks`;

  private readonly fresh = signal<{ uid: number; allowed: boolean } | null>(null);
  private readonly userId = computed(() => {
    const userFn = (this.auth as any)?.user;
    if (typeof userFn !== 'function') return null;
    const id = userFn()?.id;
    return typeof id === 'number' ? id : null;
  });

  readonly allowed = computed<boolean>(() => {
    const uid = this.userId();
    if (uid === null) return false;
    const f = this.fresh();
    return f && f.uid === uid ? f.allowed : readStoredAccess(uid);
  });

  private inFlight: Promise<boolean> | null = null;

  constructor() {
    effect(() => {
      const uid = this.userId();
      if (uid !== null) untracked(() => { void this.refresh(); });
    });
    if (typeof window !== 'undefined') {
      const onOnline = () => { void this.refresh(); };
      const onVisible = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
          void this.refresh();
        }
      };
      window.addEventListener('online', onOnline);
      document.addEventListener('visibilitychange', onVisible);
      inject(DestroyRef).onDestroy(() => {
        window.removeEventListener('online', onOnline);
        document.removeEventListener('visibilitychange', onVisible);
      });
    }
  }

  /** خواندن دسترسی از سرور (از مدار عادی کش آفلاین عبور می‌کند)؛ خطا حافظه را پاک نمی‌کند. */
  refresh(): Promise<boolean> {
    const uid = this.userId();
    if (uid === null) return Promise.resolve(false);
    if (this.inFlight) return this.inFlight;
    this.inFlight = (async () => {
      try {
        const res = await firstValueFrom(
          this.http.get<TaskAccessResponse>(`${this.base}/access/`, {
            context: new HttpContext().set(SKIP_GLOBAL_ERROR_TOAST, true),
          })
        );
        if (typeof res?.allowed !== 'boolean' || this.userId() !== uid) return this.allowed();
        this.fresh.set({ uid, allowed: res.allowed });
        writeStoredAccess(uid, res.allowed);
        return res.allowed;
      } catch {
        return this.allowed();
      }
    })().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  /** خواندن سیاست دسترسی کارهای یک کاربر برای پنل مدیر */
  getPolicy(userId: number): Promise<TaskUserPolicy> {
    return firstValueFrom(
      this.http.get<TaskUserPolicy>(`${environment.apiUrl}/tasks/policies/${userId}/`, {
        context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true),
      })
    );
  }

  /** تغییر سیاست دسترسی کارهای یک کاربر از پنل مدیر (فقط آنلاین) */
  setPolicy(userId: number, allowed: boolean): Promise<TaskUserPolicy> {
    return firstValueFrom(
      this.http.put<TaskUserPolicy>(
        `${environment.apiUrl}/tasks/policies/${userId}/`,
        { tasks_allowed: allowed },
        { context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true) }
      )
    );
  }
}
