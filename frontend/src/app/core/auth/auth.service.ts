import { Injectable, signal, computed, inject, Injector } from '@angular/core';
import { Router } from '@angular/router';
import { HttpClient, HttpContext } from '@angular/common/http';
import { Observable, of, from, throwError, tap, catchError, map, switchMap } from 'rxjs';
import { environment } from '../../../environments/environment';
import { SKIP_OFFLINE } from '../interceptors/offline.interceptor';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';
import { offlineDb, getScopeSyncProfile, resolveOfflineDbStrict, AppScope } from '../services/offline-db';
import {
  AuthTokens,
  LoginPayload,
  LoginResponse,
  AuthUserProfile,
} from '../models/api-response.model';
import { detectClientDeviceModel } from '../utils/device-detector';
import { getDeviceId } from '../utils/device-id';
import { clearAllTableViewStates } from '../utils/table-view-memory';
import { clearAllFormDrafts, countFormDrafts } from '../utils/form-draft';
import { faNumber } from '../utils/fa-number';
import { ConfirmDialogService } from '../../shared/components/confirm-dialog/confirm-dialog.component';
import { SessionTabService } from '../services/session-tab.service';
import { WebSocketService } from '../http/websocket.service';
import { CommunicationService } from '../services/communication.service';
import { PushService } from '../platform/push.service';
import { WebPushService } from '../platform/web-push.service';
import { ActiveCompanyService } from '../services/active-company.service';

const TOKEN_KEY = 'wh_access_token';
const REFRESH_KEY = 'wh_refresh_token';
const USER_KEY = 'wh_user_profile';

/**
 * سرویس احراز هویت — آماده JWT
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  /** سیگنال‌های reactive */
  private readonly _user = signal<AuthUserProfile | null>(this.loadUserFromStorage());
  private readonly _isLoading = signal(false);
  private pushService = inject(PushService, { optional: true });
  private webPushService = inject(WebPushService, { optional: true });

  /** computed signals — قابل خواندن توسط تمام کامپوننت‌ها */
  readonly user = this._user.asReadonly();
  readonly isLoggedIn = computed(() => this._user() !== null);
  readonly isLoading = this._isLoading.asReadonly();
  readonly userName = computed(() => {
    const u = this._user();
    return u ? `${u.first_name} ${u.last_name}` : '';
  });
  readonly userAvatar = computed(() => this._user()?.avatar_letter ?? '');
  readonly userAvatarUrl = computed(() => this._user()?.avatar ?? null);
  readonly userDepartment = computed(() => this._user()?.department ?? '');
  readonly userRoleTitles = computed(() => this._user()?.role_titles ?? []);
  readonly userPermissions = computed(() => this._user()?.permissions ?? []);
  readonly isSuperuser = computed(() => this._user()?.is_superuser === true);

  updateUserAvatar(avatarUrl: string | null) {
    const current = this._user();
    if (current) {
      const finalAvatar = avatarUrl ? (avatarUrl.includes('?') ? avatarUrl : `${avatarUrl}?t=${Date.now()}`) : null;
      const updated = { ...current, avatar: finalAvatar };
      this._user.set(updated);
      localStorage.setItem(USER_KEY, JSON.stringify(updated));
    }
  }

  constructor(
    private router: Router,
    private http: HttpClient,
    private sessionTab: SessionTabService
  ) {
    this.sessionTab.onMessage((msg) => {
      if (msg.type === 'AUTH_LOGOUT') {
        this.handleRemoteLogout();
      }
    });

    if (this.isLoggedIn()) {
      setTimeout(() => {
        try {
          this.pushService?.register();
        } catch {}
        try {
          void this.webPushService?.syncOnStart();
        } catch {}
      }, 300);
    }
  }

  private handleRemoteLogout(): void {
    try {
      this.pushService?.deleteToken();
    } catch {}

    this.sessionTab.clearTabSession();
    try {
      this.injector.get(ActiveCompanyService, null)?.clearActiveCompany();
    } catch {}
    this.removeItem(TOKEN_KEY);
    this.removeItem(REFRESH_KEY);
    this.removeItem(USER_KEY);
    this._user.set(null);
    this.resetChatForLogout();
    this.router.navigate(['/login']);
  }

  /** بستن سوکت‌های چت و پاک کردن حالت حافظهٔ چت کاربر قبلی (دستگاه مشترک)؛ هرگز خطا پرتاب نمی‌کند */
  private resetChatForLogout(): void {
    try {
      const comm = this.injector.get(CommunicationService, null);
      comm?.resetForLogout();
    } catch {}
  }

  /**
   * خروج اجباری (رد رفرش توکن و هر مسیری که clearAuth را صدا می‌زند): سوکت‌های چت بسته و حالت سرور پاک می‌شود،
   * ولی پیام‌ها و فایل‌های ارسال‌نشده برای ورود دوبارهٔ همان کاربر نگه داشته می‌شوند. هرگز خطا پرتاب نمی‌کند.
   */
  private disconnectChatForForcedLogout(): void {
    try {
      const comm = this.injector.get(CommunicationService, null);
      comm?.resetForForcedLogout();
    } catch {}
  }

  /** لاگین */
  login(username: string, password: string, deviceModel?: string): Observable<LoginResponse> {
    this._isLoading.set(true);

    const doLogin = (detectedModel?: string) => {
      const payload: any = { username, password, device_id: getDeviceId() };
      const finalModel = deviceModel || detectedModel;
      if (finalModel) {
        payload.device_model = finalModel;
      }

      return this.http
        .post<LoginResponse>(`${environment.apiUrl}/auth/login/`, payload, {
          context: new HttpContext().set(SKIP_OFFLINE, true),
        })
        .pipe(
          tap((response) => this.handleLoginSuccess(response)),
          catchError((err) => {
            this._isLoading.set(false);
            return throwError(() => err);
          })
        );
    };

    if (!deviceModel) {
      return from(detectClientDeviceModel()).pipe(
        switchMap((detected: string) => doLogin(detected))
      );
    }

    return doLogin(deviceModel);
  }

  /** ثبت حضور فعال روزانه کاربر (یک‌بار در هر روز تقویمی) */
  sendDailyHeartbeat(): void {
    if (!this.isLoggedIn()) return;

    const todayStr = new Date().toISOString().slice(0, 10);
    const lastHeartbeat = this.getItem('last_daily_heartbeat');
    if (lastHeartbeat === todayStr) return;

    const authContext = new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true);

    detectClientDeviceModel().then((deviceModel) => {
      const body = deviceModel ? { device_model: deviceModel } : {};
      this.http
        .post(`${environment.apiUrl}/auth/login-logs/heartbeat/`, body, { context: authContext })
        .pipe(catchError(() => of(null)))
        .subscribe(() => {
          this.setItem('last_daily_heartbeat', todayStr);
        });
    }).catch(() => {
      this.http
        .post(`${environment.apiUrl}/auth/login-logs/heartbeat/`, {}, { context: authContext })
        .pipe(catchError(() => of(null)))
        .subscribe(() => {
          this.setItem('last_daily_heartbeat', todayStr);
        });
    });
  }

  private injector = inject(Injector);

  /**
   * خروج از حساب به دست کاربر (منوی کاربر، لانچر، پنل عملیات): اگر پیش‌نویس ذخیره‌نشده‌ای روی این دستگاه هست
   * اول می‌پرسد، چون خروج همه را پاک می‌کند. false یعنی کاربر ماند.
   */
  async requestLogout(): Promise<boolean> {
    const count = await countFormDrafts(this.user()?.id).catch(() => 0);
    if (count > 0) {
      const confirm = this.injector.get(ConfirmDialogService, null);
      if (confirm) {
        const ok = await confirm.open({
          title: 'پیش‌نویس ذخیره‌نشده',
          message: `${faNumber(count)} پیش‌نویس ذخیره‌نشده روی این دستگاه دارید. با خروج از حساب پاک می‌شوند.`,
          confirmText: 'پاک کن و خارج شو',
          cancelText: 'ماندن',
          type: 'warning',
        });
        if (ok !== true) return false;
      }
    }
    this.logout();
    return true;
  }

  /** لاگ‌اوت */
  logout(): void {
    // ۰. لغو اشتراک اعلان وب پیش از هر چیز؛ DELETE همگام شروع می‌شود تا هدر احراز هویت
    // پیش از پاک شدن نشست گرفته شود. خطا یا مهلت (حداکثر ۳ ثانیه) هرگز خروج را معطل نمی‌کند.
    try {
      void this.webPushService?.unsubscribeOnLogout();
    } catch {}

    // ۱.مخابره بلادرنگ خروج از طریق وب‌سوکت جهت حذف آنی سشن و به‌روزرسانی ناوگان
    try {
      const ws = this.injector.get(WebSocketService);
      ws?.sendLogout(this.sessionTab.tabId);
    } catch {}

    // ۲. ارسال درخواست خروج رسمی به سرور همراه با شناسه تب جهت ابطال سشن
    try {
      const token = this.getItem(TOKEN_KEY);
      if (token) {
        this.http.post(`${environment.apiUrl}/auth/logout/`, { tab_id: this.sessionTab.tabId }, {
          headers: { 'X-Client-Tab-Id': this.sessionTab.tabId },
          context: new HttpContext().set(SKIP_OFFLINE, true).set(SKIP_GLOBAL_ERROR_TOAST, true)
        }).subscribe({ error: () => {} });
      }
    } catch {}

    // ۳. حذف توکن پوش‌نوتیفیکیشن پیش از پاک شدن نشست (Native only)
    try {
      this.pushService?.deleteToken();
    } catch {}

    this.clearAuth();
    this.resetChatForLogout();
    offlineDb.clearServerDerivedCaches().catch(() => {});
    // فیلترهای جدول و پیش‌نویس فرم‌ها مال همین کاربر است؛ کاربر بعدی روی این دستگاه نبیند
    clearAllTableViewStates();
    clearAllFormDrafts();
    this.router.navigate(['/login']);
  }

  /**
   * نشست همین دستگاه از سرور بسته شد («پایان نشست» از دستگاه دیگر یا ابطال مدیر): خروج کامل همین دستگاه.
   * توکن‌های localStorage هم پاک می‌شوند، وگرنه صفحهٔ ورود کاربر را با همان توکن دوباره به برنامه می‌برد
   * و نشست تازه‌ای ساخته می‌شود. مثل خروج اجباری، کارهای ارسال‌نشده و دادهٔ آفلاین می‌مانند.
   */
  endRevokedSession(): void {
    try {
      void this.webPushService?.unsubscribeOnLogout();
    } catch {}
    try {
      this.pushService?.deleteToken();
    } catch {}
    this.clearAuth();
  }

  /** رفرش توکن — خودکار توسط interceptor */
  refreshToken(): Observable<string> {
    const refresh = this.getItem(REFRESH_KEY);
    if (!refresh) {
      this.clearAuth();
      this.router.navigate(['/login']);
      return throwError(() => new Error('No refresh token'));
    }

    return this.http
      .post<{ access: string; refresh?: string }>(`${environment.apiUrl}/auth/refresh/`, { refresh }, {
        context: new HttpContext().set(SKIP_OFFLINE, true),
      })
      .pipe(
        tap((response) => {
          // توکن تازه باید در کلید قلمرو هم بنشیند: درخواست‌ها اول همان کلید را می‌خوانند
          // (getScopedAccessToken)؛ وگرنه توکن کهنه می‌ماند و هر درخواست دوباره ۴۰۱ و تمدید می‌گیرد.
          this.storeTokens(
            { access: response.access, refresh: response.refresh || refresh },
            this._user()?.allowed_apps || [],
          );
          this.sessionTab.setScopedAccessToken(response.access, this.sessionTab.getActiveApp());
        }),
        catchError((err) => {
          // نشست فقط با «رد صریح سرور» (4xx) پایان می‌یابد. اگر به سرور نرسیدیم
          // (قطع شبکه/تونل — status 0/5xx/530) کاربر وسط کار میدانی بیرون
          // انداخته نمی‌شود؛ آفلاین اصلاً امکان ورود مجدد وجود ندارد.
          // ۴۲۹ و ۴۰۸ رد موقت‌اند، نه رد نشست: کاربر می‌ماند و درخواست بعدی دوباره تلاش می‌کند.
          const status = err?.status ?? 0;
          if (status >= 400 && status < 500 && status !== 429 && status !== 408) {
            this.clearAuth();
            this.router.navigate(['/login']);
          }
          return throwError(() => err);
        }),
        map((response) => response.access),
      );
  }

  /**
   * تبادل زنده قلمرو فعال توکن (Live App-Scope Token Exchange)
   * صدور و جایگزینی آنی توکن امضاشده برای سامانه مقصد (warehouse یا finance)
   */
  switchAppScope(targetApp: AppScope): Observable<any> {
    return this.http
      .post<{
        success: boolean;
        active_app: string;
        allowed_apps: string[];
        tokens: { access: string; refresh: string };
      }>(
        `${environment.apiUrl}/auth/token/switch-app/`,
        { app: targetApp, target_app: targetApp },
        { context: new HttpContext().set(SKIP_OFFLINE, true) }
      )
      .pipe(
        tap((response) => {
          if (response?.tokens?.access) {
            this.sessionTab.setScopedAccessToken(response.tokens.access, targetApp);
            this.setItem(TOKEN_KEY, response.tokens.access);
          }
          if (response?.tokens?.refresh) {
            this.setItem(REFRESH_KEY, response.tokens.refresh);
          }
          const u = this._user();
          if (u) {
            const updated = {
              ...u,
              allowed_apps: response.allowed_apps || u.allowed_apps,
            };
            this._user.set(updated);
            this.setItem(USER_KEY, JSON.stringify(updated));
          }
        }),
        catchError((err) => {
          console.warn('[AuthService] خطا در سوئیچ قلمرو توکن:', err);
          return throwError(() => err);
        })
      );
  }

  /** دریافت access token فعلی متناسب با قلمرو فعال تب (Multi-Tab Multi-App Isolation) */
  getAccessToken(preferredScope?: AppScope): string | null {
    return this.sessionTab.getScopedAccessToken(preferredScope) || this.getItem(TOKEN_KEY);
  }

  /** بررسی دسترسی */
  hasPermission(permCode: string): boolean {
    const perms = this.userPermissions();
    return perms.includes('admin_all') || perms.includes(permCode);
  }

  /** بررسی نقش (department) */
  hasDepartment(dept: string): boolean {
    return this.userDepartment() === dept;
  }

  /** به‌روزرسانی مشخصات کاربر جاری در سیگنال و ذخیره‌سازی محلی */
  updateUser(partial: Partial<AuthUserProfile>): void {
    const u = this._user();
    if (u) {
      const updated = { ...u, ...partial };
      this._user.set(updated);
      this.setItem(USER_KEY, JSON.stringify(updated));
    }
  }

  // ────────── Preferences ──────────
  
  updatePreferences(prefs: any): Observable<any> {
    return this.http.post(`${environment.apiUrl}/auth/users/update_preferences/`, { preferences: prefs }).pipe(
      tap((res: any) => {
        const u = this._user();
        if (u) {
          u.ui_preferences = res.preferences;
          this._user.set({ ...u });
          this.setItem(USER_KEY, JSON.stringify(u));
        }
      })
    );
  }

  // ────────── Storage Helpers ──────────

  private setItem(key: string, value: string): void {
    if (typeof window !== 'undefined') {
      try { sessionStorage.setItem(key, value); } catch {}
      try { localStorage.setItem(key, value); } catch {}
    }
  }

  private getItem(key: string): string | null {
    if (typeof window !== 'undefined') {
      return sessionStorage.getItem(key) || localStorage.getItem(key);
    }
    return null;
  }

  private removeItem(key: string): void {
    if (typeof window !== 'undefined') {
      try { sessionStorage.removeItem(key); } catch {}
      try { localStorage.removeItem(key); } catch {}
    }
  }

  // ────────── Private ──────────

  /** توکن تازه را برای تب و همهٔ قلمروهای مجاز کاربر می‌نشاند (ورود، و توکن نوِ پس از تغییر رمز). */
  private storeTokens(tokens: { access: string; refresh: string }, allowedApps: string[]): void {
    const access = tokens.access;
    this.sessionTab.setScopedAccessToken(access);
    // برای هر قلمرو مجاز کاربر یک بار توکن تفکیک‌شده (کلید از نمایهٔ همگام‌سازی همان قلمرو)
    const allowedScopes = new Set<string>();
    for (const app of allowedApps) {
      const profile = getScopeSyncProfile(app);
      if (!resolveOfflineDbStrict(app) && profile.scope !== String(app).toLowerCase()) continue;
      allowedScopes.add(profile.scope);
    }
    for (const scope of allowedScopes) {
      this.sessionTab.setScopedAccessToken(access, scope);
    }
    this.setItem(TOKEN_KEY, access);
    this.setItem(REFRESH_KEY, tokens.refresh);
  }

  /**
   * تغییر رمز همهٔ توکن‌های پیش از آن را باطل می‌کند (iat قدیمی‌تر از password_changed_at)؛
   * سرور جفت توکن تازه برمی‌گرداند و اینجا جای توکن‌های باطل‌شده می‌نشیند.
   */
  applyReissuedTokens(tokens: { access: string; refresh: string } | null | undefined): void {
    if (!tokens?.access || !tokens?.refresh) return;
    this.storeTokens(tokens, this._user()?.allowed_apps || []);
  }

  private handleLoginSuccess(response: LoginResponse): void {
    // چرخش امنیتی شناسه سشن تب با هر لاگین موفق (Session Rotation on Authentication)
    this.sessionTab.rotateTabId();

    this.storeTokens(response.tokens, response.user.allowed_apps || []);
    this.setItem(USER_KEY, JSON.stringify(response.user));
    this._user.set(response.user);
    this._isLoading.set(false);

    // ثبت پوش‌نوتیفیکیشن کلاینت نیتیو پس از ورود موفق
    try {
      this.pushService?.register();
    } catch {}
    // اعلان وب (فقط وب/PWA): ارسال دوباره اشتراک موجود برای انتقال مالکیت به کاربر واردشده
    try {
      void this.webPushService?.syncOnStart();
    } catch {}
  }

  private clearAuth(): void {
    this.sessionTab.clearTabSession();
    try {
      this.injector.get(ActiveCompanyService, null)?.clearActiveCompany();
    } catch {}
    this.sessionTab.broadcastMessage('AUTH_LOGOUT');
    this.removeItem(TOKEN_KEY);
    this.removeItem(REFRESH_KEY);
    this.removeItem(USER_KEY);
    this.removeItem('active_company_id');
    this.removeItem('active_company_data');
    if (typeof window !== 'undefined') {
      sessionStorage.removeItem('active_company_id');
      sessionStorage.removeItem('active_company_data');
    }
    this._user.set(null);
    this.disconnectChatForForcedLogout();
  }

  private loadUserFromStorage(): AuthUserProfile | null {
    try {
      const raw = typeof window !== "undefined" ? localStorage.getItem(USER_KEY) : null;
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
}
