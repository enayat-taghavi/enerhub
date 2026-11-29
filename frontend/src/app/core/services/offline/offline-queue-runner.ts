import { environment } from '../../../../environments/environment';
import {
  warehouseOfflineDb,
  financeOfflineDb,
  getOfflineDb,
  getAllOfflineDbs,
  resolveOfflineDbStrict,
  resolveScopeFromUrl,
  getCurrentActiveAppScope,
  getScopeSyncProfile,
  AppScope,
  OfflineDatabase,
  SyncQueueEntry,
  SyncErrorEntry,
  QueueFileEntry,
  newQueueOpId,
} from '../offline-db';
import { getStoredCurrentUserId } from '../sync-pull.service';
import { NetworkStatusService } from '../network-status.service';
import { isServerUnreachable } from '../server-reachability';
import {
  MAX_SYNC_RETRIES,
  SyncOutcome,
  EntryResult
} from './offline-sync.models';
import { reconcileRejected } from './offline-local-patcher';
import {
  createRowTempId,
  extractCreatedId,
  hasWaitingDependents,
  newQueueRoundRefs,
  prepareEntryRefs,
  PREREQ_FAILED_STATUS,
  QueueRoundRefs,
} from './offline-op-refs';
import { extractServerErrorMessage } from './offline-conflict-manager';
import { loadEntryFiles, rebuildFormData } from './offline-queue-files';
import { recordSentOp } from './outbox-sent-log';
import {
  isStagedUploadMissing,
  pickResumableFiles,
  resetStagedUploads,
  stagedUploadFieldsFor,
  uploadQueueFile,
  UPLOAD_ID_SUFFIX,
} from './resumable-upload';
import { resolveServerUrl } from '../../platform/server-origin';
import { isAutoSendBlocked } from '../../platform/app-version.service';

/**
 * ساخت هدرهای تفکیک‌شده قلمرو و شناسه تب
 */
export function buildScopedHeaders(appScope: AppScope): Record<string, string> {
  const profile = getScopeSyncProfile(appScope);
  const token =
    sessionStorage.getItem(profile.tokenKey) ||
    sessionStorage.getItem('wh_access_token') ||
    localStorage.getItem(profile.tokenKey) ||
    localStorage.getItem('wh_access_token');
  const tabId = sessionStorage.getItem('wh_tab_session_id') || 'tab_offline_sync';
  const role = sessionStorage.getItem('active_role_persona') || profile.defaultOfflineRole;
  const activeApp = profile.activeAppHeader;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Active-App': activeApp,
    'X-Active-Role': role,
    'X-Client-Tab-Id': tabId,
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

/**
 * تلاش برای تازه‌سازی access token با استفاده از refresh token
 */
export async function refreshAccessToken(scope?: AppScope): Promise<boolean> {
  const refresh = localStorage.getItem('wh_refresh_token');
  if (!refresh) return false;

  try {
    const response = await fetch(resolveServerUrl(`${environment.apiUrl}/auth/refresh/`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh }),
    });
    if (!response.ok) return false;

    const data = await response.json();
    if (!data?.access) return false;

    // ذخیره توکن جدید در localStorage و sessionStorage (تسک ۲۰)
    localStorage.setItem('wh_access_token', data.access);
    sessionStorage.setItem('wh_access_token', data.access);

    // کلید قلمرو فعال، و اگر فراخواننده قلمرو رکورد را داد کلید همان قلمرو؛
    // وگرنه ارسال دوبارهٔ رکورد قلمرو دیگر باز با توکن کهنهٔ خودش ۴۰۱ می‌گیرد
    const scopedKeys = new Set([getScopeSyncProfile(getCurrentActiveAppScope()).tokenKey]);
    if (scope) scopedKeys.add(getScopeSyncProfile(scope).tokenKey);
    for (const scopedKey of scopedKeys) {
      sessionStorage.setItem(scopedKey, data.access);
      localStorage.setItem(scopedKey, data.access);
    }

    // ذخیره refresh token جدید
    if (data.refresh) {
      localStorage.setItem('wh_refresh_token', data.refresh);
      sessionStorage.setItem('wh_refresh_token', data.refresh);
    }
    console.log('[OfflineSync] 🔑 توکن با موفقیت تازه‌سازی شد');
    return true;
  } catch {
    return false;
  }
}

/**
 * مدیریت خطای سرور (۵xx) — رکورد هرگز حذف نمی‌شود
 */
export async function handleRetry(
  entry: SyncQueueEntry,
  errorMessage: string,
  targetDb?: OfflineDatabase
): Promise<void> {
  if (!entry.id) return;
  const db = targetDb || (entry.appScope ? resolveOfflineDbStrict(entry.appScope) : getOfflineDb(entry.appScope));
  if (!db) {
    console.warn(
      `[OfflineSync] ⚠️ دیتابیس برای قلمرو ناشناخته [${entry.appScope}] یافت نشد؛ عملیات handleRetry برای شناسه ${entry.id} متوقف شد.`
    );
    return;
  }
  const newRetryCount = entry.retryCount + 1;

  await db.syncQueue.update(entry.id, {
    status: 'failed',
    retryCount: newRetryCount,
    lastError:
      newRetryCount >= MAX_SYNC_RETRIES
        ? `${errorMessage} — پس از ${newRetryCount} تلاش هنوز ارسال نشده (داده‌ها محفوظ است)`
        : errorMessage,
  });

  console.warn(
    `[OfflineSync] ⚠️ تلاش ${newRetryCount} ناموفق: ${entry.url} — ${errorMessage} (در صف باقی ماند)`
  );
}

/**
 * خطای انتقال (به سرور نرسیدیم) — رکورد بدون تغییر به صف برمی‌گردد
 */
export async function markTransportFailure(
  entry: SyncQueueEntry,
  errorMessage: string,
  targetDb?: OfflineDatabase
): Promise<void> {
  if (!entry.id) return;
  const db = targetDb || (entry.appScope ? resolveOfflineDbStrict(entry.appScope) : getOfflineDb(entry.appScope));
  if (!db) {
    console.warn(
      `[OfflineSync] ⚠️ دیتابیس برای قلمرو ناشناخته [${entry.appScope}] یافت نشد؛ عملیات markTransportFailure برای شناسه ${entry.id} متوقف شد.`
    );
    return;
  }
  await db.syncQueue.update(entry.id, {
    status: 'pending',
    lastError: `در انتظار اتصال: ${errorMessage}`,
  });
  console.log(`[OfflineSync] 📴 ${entry.url} ارسال نشد — در صف ماند تا اتصال برقرار شود`);
}

/**
 * انتقال ردیف صف به صندوق خطاها (ردِ صریح سرور، یا پیش‌نیازِ ردشده/ناپیدا): اول ثبت در صندوق، بعد حذف از صف.
 */
async function moveEntryToSyncErrors(
  entry: SyncQueueEntry,
  db: OfflineDatabase,
  appScope: AppScope,
  statusCode: number,
  serverMessage: string,
  serverResponse: any,
  onRejected?: (err: SyncErrorEntry) => Promise<void>
): Promise<void> {
  // ذخیره در صندوق خطاها در همان دیتابیس تفکیک‌شده
  const syncError: SyncErrorEntry = {
    method: entry.method,
    url: entry.url,
    body: entry.body,
    statusCode,
    serverMessage,
    failedAt: Date.now(),
    dismissed: 0,
    userId: entry.userId,
    entityType: entry.entityType,
    entitySyncId: entry.entitySyncId,
    serverResponse,
    appScope,
    ...(entry.companyId ? { companyId: entry.companyId } : {}),
    ...(entry.opId ? { opId: entry.opId } : {}),
    ...(entry.labelFa ? { labelFa: entry.labelFa } : {}),
    ...(entry.bodyKind ? { bodyKind: entry.bodyKind } : {}),
    ...(entry.filesKey ? { filesKey: entry.filesKey, fileCount: entry.fileCount } : {}),
  };
  if (entry.filesKey) {
    // کار فایل‌دار: ثبت در صندوق، حذف ردیف و علامت rejected فایل‌ها در یک تراکنش (فایل‌ها نگه داشته می‌شوند)
    await db.transaction('rw', db.syncErrors, db.syncQueue, db.queueFiles, () =>
      db.syncErrors.add(syncError).then((errId) => {
        syncError.id = errId;
        return db.syncQueue
          .delete(entry.id!)
          .then(() => db.queueFiles.where('filesKey').equals(entry.filesKey!).modify({ status: 'rejected' }));
      })
    );
  } else {
    syncError.id = await db.syncErrors.add(syncError);

    // حذف از صف
    await db.syncQueue.delete(entry.id!);
  }
  console.error(`[OfflineSync] ❌ خطای ${statusCode} برای [${appScope}] ${entry.url} — منتقل به صندوق خطاها`);

  // Reconciliation: بازگشت رکورد محلی به نسخه سرور
  await reconcileRejected(syncError);
  if (onRejected) {
    await onRejected(syncError);
  }
}

/** حذف ردیف پذیرفته‌شده (2xx)؛ فایل‌های کار فقط همین‌جا و در همان تراکنش حذف می‌شوند */
async function deleteSentEntry(db: OfflineDatabase, entry: SyncQueueEntry): Promise<void> {
  if (!entry.filesKey) {
    await db.syncQueue.delete(entry.id!);
    return;
  }
  await db.transaction('rw', db.syncQueue, db.queueFiles, () =>
    db.syncQueue.delete(entry.id!).then(() => db.queueFiles.where('filesKey').equals(entry.filesKey!).delete())
  );
}

/**
 * ارسال یک درخواست از صف تفکیک‌شده به سرور با هدرها و توکن متناسب قلمرو
 */
export async function sendEntry(
  entry: SyncQueueEntry,
  targetDb?: OfflineDatabase,
  hasRetriedAuth = false,
  networkStatus: NetworkStatusService = NetworkStatusService.getInstance(),
  onRejected?: (err: SyncErrorEntry) => Promise<void>,
  refs?: QueueRoundRefs,
  onConflict?: (entry: SyncQueueEntry, body: Record<string, unknown>) => void
): Promise<EntryResult> {
  if (!entry.id) return 'rejected';

  let db: OfflineDatabase | null = targetDb || null;
  let appScope: AppScope;

  if (targetDb) {
    db = targetDb;
    appScope = entry.appScope || db.dbScope || resolveScopeFromUrl(entry.url);
  } else if (entry.appScope) {
    db = resolveOfflineDbStrict(entry.appScope);
    if (!db) {
      console.warn(
        `[OfflineSync] ⚠️ دیتابیس برای قلمرو ناشناخته [${entry.appScope}] یافت نشد؛ عملیات sendEntry برای شناسه ${entry.id} متوقف شد.`
      );
      return 'rejected';
    }
    appScope = entry.appScope;
  } else {
    appScope = resolveScopeFromUrl(entry.url);
    db = getOfflineDb(appScope);
  }

  // فایل‌هایی که این بار تکه‌ای رفتند (برای بارگذاری دوباره اگر سرور آن‌ها را پاک کرده باشد)
  let resumable: QueueFileEntry[] = [];
  try {
    // علامت‌گذاری به عنوان در حال ارسال در دیتابیس اختصاصی قلمرو
    // ردیفی که هنوز opId ندارد (مسیر قدیمی) پیش از نخستین ارسال یک کلید پایدار می‌گیرد و ذخیره می‌شود
    if (!entry.opId) entry.opId = newQueueOpId();
    await db.syncQueue.update(entry.id, { status: 'sending', opId: entry.opId });

    const headers = buildScopedHeaders(appScope);
    // صف نسل دوم: شرکت لحظهٔ ثبت (نه شرکت فعال الان) و کلید یکتایی کار؛ ردیف قدیمی بی‌این‌ها مثل قبل می‌رود
    if (entry.companyId) headers['X-Company-ID'] = String(entry.companyId);
    if (entry.opId) headers['Idempotency-Key'] = entry.opId;
    const fetchOptions: RequestInit = {
      method: entry.method,
      headers,
    };

    if (entry.bodyKind === 'formdata') {
      // فایل آفلاین: FormData از نو ساخته می‌شود؛ Content-Type را خود fetch با boundary می‌گذارد
      const files = await loadEntryFiles(db, entry);
      if (!files) {
        // همهٔ فایل‌های کار پیدا نشد ⇒ بی‌فایل فرستاده نمی‌شود و در صف می‌ماند
        await handleRetry(entry, 'فایل این کار روی دستگاه پیدا نشد', db);
        return 'server-error';
      }
      delete headers['Content-Type'];
      // گام ۵-ب: فایل بزرگ نشانیِ پذیرنده اول تکه‌ای به انبار موقت سرور می‌رود و کار به‌جایش <فیلد>_upload_id می‌برد
      resumable = pickResumableFiles(files, stagedUploadFieldsFor(entry.method, entry.url));
      const uploadIds: Record<string, string> = {};
      for (const row of resumable) {
        const outcome = await uploadQueueFile(db, row, headers);
        if (outcome.kind === 'done') {
          uploadIds[row.field + UPLOAD_ID_SUFFIX] = outcome.uploadId;
          continue;
        }
        if (outcome.kind === 'retry') {
          if (outcome.unreachable) {
            networkStatus.reportServerUnreachable();
            await markTransportFailure(entry, outcome.message, db);
            return 'transport-failed';
          }
          await handleRetry(entry, outcome.message, db);
          return 'server-error';
        }
        if (outcome.kind === 'auth') {
          if (!hasRetriedAuth && (await refreshAccessToken(appScope))) {
            return sendEntry(entry, db, true, networkStatus, onRejected, refs, onConflict);
          }
          await db.syncQueue.update(entry.id, { status: 'pending', lastError: 'نشست منقضی شده — پس از ورود مجدد ارسال می‌شود' });
          return 'auth-failed';
        }
        const message = extractServerErrorMessage(outcome.status, outcome.body);
        await moveEntryToSyncErrors(entry, db, appScope, outcome.status, message, outcome.body, onRejected);
        return 'rejected';
      }
      const staged = new Set(resumable.map((r) => r.id));
      fetchOptions.body = rebuildFormData(
        { ...(entry.body || {}), ...uploadIds },
        files.filter((f) => !staged.has(f.id))
      );
    } else if (entry.method !== 'DELETE' && entry.body) {
      // برای DELETE بدنه ارسال نمی‌کنیم
      fetchOptions.body = JSON.stringify(entry.body);
    }

    const response = await fetch(resolveServerUrl(entry.url), fetchOptions);

    // بررسی دسترس‌پذیری سرور
    if (isServerUnreachable(response.status)) {
      networkStatus.reportServerUnreachable();
    } else {
      networkStatus.reportServerReachable();
    }

    if (response.ok) {
      let okBody: any = null;
      let okBodyRead = false;
      if (typeof response.clone === 'function') {
        okBody = await response.clone().json().catch(() => null);
        okBodyRead = true;
      } else if (onConflict && typeof response.json === 'function') {
        okBody = await response.json().catch(() => null);
        okBodyRead = true;
      }
      // کار ساخت: شناسهٔ سروری پیش از حذف ردیف خوانده و ماندگار می‌شود (کارهای وابسته پس از بارگذاری دوباره هم پر شوند)
      const tempId = createRowTempId(entry);
      if (tempId !== undefined && entry.opId) {
        let createdId: string | number | undefined;
        try {
          const jsonBody = okBodyRead ? okBody : await response.json();
          createdId = extractCreatedId(jsonBody);
        } catch {
          createdId = undefined;
        }
        if (createdId !== undefined) {
          const doneAt = Date.now();
          const resultOps = [entry.opId, ...(entry.aliasOpIds || [])];
          for (const op of resultOps) refs?.results.set(op, createdId);
          try {
            await db.opResults.bulkPut(resultOps.map((op) => ({ opId: op, tempId, serverId: createdId!, doneAt })));
          } catch (e) {
            // کاری در صف منتظر این نتیجه است ⇒ ردیف نگه داشته می‌شود: ارسال دوباره با همان کلید پاسخ ذخیره‌شدهٔ
            // سرور را برمی‌گرداند و نتیجه دوباره ذخیره می‌شود. بی‌منتظر ⇒ مثل قبل حذف (وابستهٔ بعدی شناسهٔ خام می‌فرستد)
            console.warn(`[OfflineSync] ⚠️ نتیجهٔ کار ساخت ${entry.id} ذخیره نشد`, e);
            if (refs && hasWaitingDependents(refs, entry, entry.opId, tempId)) {
              await db.syncQueue.update(entry.id, { status: 'pending', lastError: 'نتیجهٔ ارسال ذخیره نشد — دوباره فرستاده می‌شود' });
              return 'sent';
            }
          }
        }
      }
      // موفقیت‌آمیز — حذف از صف اختصاصی (کار فایل‌دار: فایل‌ها در همان تراکنش)
      await deleteSentEntry(db, entry);
      if (onConflict && okBody && okBody.conflict === true) {
        try {
          onConflict(entry, okBody);
        } catch {
          /* ignore conflict observer error */
        }
      }
      // outbox «sent» log (step 7): report only, after the row is gone; never blocks (1 s cap) or fails the send
      await Promise.race([recordSentOp(entry, appScope), new Promise<void>((r) => setTimeout(r, 1000))]);
      console.log(`[OfflineSync] ✅ ارسال موفق [${appScope}]: ${entry.method} ${entry.url}`);
      return 'sent';
    } else if (response.status === 401) {
      // توکن منقضی — تلاش برای refresh و ارسال مجدد (فقط یک بار)
      if (!hasRetriedAuth && (await refreshAccessToken(appScope))) {
        return sendEntry(entry, db, true, networkStatus, onRejected, refs, onConflict);
      }
      // refresh ناموفق — رکورد در صف بماند تا بعد از login مجدد ارسال شود
      await db.syncQueue.update(entry.id, {
        status: 'pending',
        lastError: 'نشست منقضی شده — پس از ورود مجدد ارسال می‌شود',
      });
      console.warn(`[OfflineSync] 🔒 توکن منقضی [${appScope}] — ${entry.url} در صف ماند`);
      return 'auth-failed';
    } else if (response.status === 408 || response.status === 429) {
      // خطاهای موقت نرخ یا مهلت
      await handleRetry(entry, `خطای موقت سرور (${response.status}) — بعداً دوباره تلاش می‌شود`, db);
      return 'server-error';
    } else if (response.status >= 400 && response.status < 500) {
      // خطای کلاینت (4xx شامل 409) — انتقال به صندوق خطاها
      let errorBody: any = null;
      try {
        errorBody = await response.json();
      } catch {
        /* ignore JSON parse error */
      }
      if (response.status === 400 && resumable.length && isStagedUploadMissing(errorBody)) {
        // بارگذاری موقت در سرور پیدا نشد یا ناقص بود (مثلاً پاک‌شده پس از ۳۰ روز): کار رد نمی‌شود؛ دور بعد از نو
        await resetStagedUploads(db, resumable);
        // سرور این ۴۰۰ را زیر همین کلید یکتایی نگه داشته (و کار را برگردانده)؛ با کلید قبلی همیشه همان ۴۰۰ بازپخش
        // می‌شد. کلید تازه، و کلید قبلی نام مستعار تا کارهای وابسته هنوز نتیجه را بیابند (filesKey پایدار می‌ماند).
        if (entry.opId) {
          const aliasOpIds = [...(entry.aliasOpIds || []), entry.opId];
          entry.opId = newQueueOpId();
          entry.aliasOpIds = aliasOpIds;
          await db.syncQueue.update(entry.id, { opId: entry.opId, aliasOpIds });
        }
        await handleRetry(entry, 'فایل دوباره بارگذاری می‌شود', db);
        return 'server-error';
      }
      const serverMessage = extractServerErrorMessage(response.status, errorBody);

      await moveEntryToSyncErrors(entry, db, appScope, response.status, serverMessage, errorBody, onRejected);
      return 'rejected';
    } else {
      // خطای سرور (5xx)
      await handleRetry(entry, `خطای سرور (${response.status})`, db);
      return 'server-error';
    }
  } catch (error: any) {
    networkStatus.reportServerUnreachable();
    await markTransportFailure(entry, error?.message || 'اتصال برقرار نشد', db);
    return 'transport-failed';
  }
}

/**
 * خواندن موازی از همهٔ دیتابیس‌ها بدون این‌که خطای یک دیتابیس بقیه را از کار بیندازد؛
 * نتیجهٔ دیتابیس ناموفق null است و با console.warn گزارش می‌شود (هیچ رکوردی حذف نمی‌شود).
 */
export async function settlePerDb<T>(
  dbs: OfflineDatabase[],
  read: (db: OfflineDatabase) => Promise<T>,
  label: string
): Promise<(T | null)[]> {
  const settled = await Promise.allSettled(dbs.map(async (db) => read(db)));
  return settled.map((r, i) => {
    if (r.status === 'fulfilled') return r.value;
    console.warn(`[OfflineSync] ⚠️ ${label}: خواندن ${dbs[i]?.dbScope || dbs[i]?.name} ناموفق بود؛ بقیهٔ دیتابیس‌ها ادامه می‌دهند`, r.reason);
    return null;
  });
}

/** دریافت تعداد درخواست‌های در صف */
export async function getPendingCount(scope?: AppScope | 'all'): Promise<number> {
  const targetScope = scope || 'all';
  if (targetScope === 'all') {
    const dbs = getAllOfflineDbs();
    const counts = await settlePerDb(
      dbs,
      (db) => db.syncQueue.where('status').anyOf(['pending', 'failed']).count(),
      'getPendingCount'
    );
    return counts.reduce<number>((acc, c) => acc + (c ?? 0), 0);
  }
  const db = resolveOfflineDbStrict(targetScope);
  if (!db) return 0;
  return db.syncQueue.where('status').anyOf(['pending', 'failed']).count();
}

/** همهٔ رکوردهای صف تمامی پایگاه‌های داده، با هر وضعیتی */
export async function getUnsentCountStrict(): Promise<number> {
  const dbs = getAllOfflineDbs();
  const counts = await Promise.all(dbs.map((db) => db.syncQueue.count()));
  return counts.reduce((acc, c) => acc + c, 0);
}

/**
 * پردازش ترتیبی صف با تخلیه چندمرحله‌ای و تفکیک کاربر
 */
export async function runQueueSequential(
  networkStatus: NetworkStatusService,
  onProgress?: () => Promise<void>,
  onRejected?: (err: SyncErrorEntry) => Promise<void>,
  onSyncSuccess?: () => void,
  options?: { bypassGate?: boolean },
  onConflict?: (entry: SyncQueueEntry, body: Record<string, unknown>) => void
): Promise<SyncOutcome> {
  // اگر ارسال خودکار مسدود باشد و ارسال اضطراری نباشد، پردازش متوقف می‌شود (skip بدون تغییر داده‌ها)
  if (!options?.bypassGate && isAutoSendBlocked()) {
    console.log('[OfflineSync] 🔒 ارسال خودکار صف به دلیل قفل بودن نسخه اپلیکیشن متوقف شد (داده‌ها محفوظ است).');
    return { status: 'nothing-to-sync' };
  }

  // بررسی پیش‌پرواز — آفلاین یعنی «تلاشی انجام نشد»، نه «شکست خورد»
  if (!networkStatus.isBrowserOnline) return { status: 'offline' };

  let synced = 0;
  let rejected = 0;
  let transportAborted = false;
  // ۴۰۱ پس از refresh فقط صف همان دیتابیس را نگه می‌دارد؛ صف قلمروهای دیگر ادامه می‌یابد
  const authBlockedDbs = new Set<OfflineDatabase>();
  // دیتابیسی که خوانده نشد ممکن است رکورد ارسال‌نشده داشته باشد؛ نتیجه هرگز «کامل» گزارش نمی‌شود
  let unreadableDbs = 0;
  // وضعیت پیش‌نیازها per دیتابیس در کل این اجرا (نتیجهٔ کارهای ساخت، کارهای ردشده)
  const refsByDb = new Map<OfflineDatabase, QueueRoundRefs>();
  const refsFor = (db: OfflineDatabase): QueueRoundRefs => {
    let r = refsByDb.get(db);
    if (!r) {
      r = newQueueRoundRefs();
      refsByDb.set(db, r);
    }
    return r;
  };

  console.log('[OfflineSync] 🔄 شروع پردازش صف همگام‌سازی تفکیک‌شده...');

  try {
    const currentUserId = getStoredCurrentUserId();
    let drainPass = 0;
    const MAX_DRAIN_PASSES = 5;

    // تخلیه چندمرحله‌ای (Drain Loop) جهت جلوگیری از جا ماندن تغییرات همزمان (تسک ۱۱)
    while (drainPass < MAX_DRAIN_PASSES && !transportAborted && networkStatus.isBrowserOnline) {
      drainPass++;

      const allDbs = getAllOfflineDbs();
      const entriesPerDb = await settlePerDb(
        allDbs,
        (db) => db.syncQueue.where('status').anyOf(['pending', 'failed']).sortBy('createdAt'),
        'runQueueSequential'
      );
      const someDbUnreadable = entriesPerDb.some((e) => e === null);
      unreadableDbs = Math.max(unreadableDbs, entriesPerDb.filter((e) => e === null).length);

      let queueJobs: { entry: SyncQueueEntry; db: OfflineDatabase }[] = [];
      const countsLog: string[] = [];
      for (let i = 0; i < allDbs.length; i++) {
        const db = allDbs[i];
        const entries = entriesPerDb[i] ?? [];
        refsFor(db).rows = entries;
        if (authBlockedDbs.has(db)) continue;
        for (const e of entries) {
          queueJobs.push({ entry: e, db });
        }
        countsLog.push(`${entries.length} در ${db.dbScope || db.name}`);
      }

      if (queueJobs.length === 0) {
        if (drainPass === 1 && !someDbUnreadable) {
          console.log('[OfflineSync] ✅ صف‌های تمامی قلمروها خالی هستند');
          if (onSyncSuccess) onSyncSuccess();
        }
        break;
      }

      // اولویت‌بندی هوشمند صف (تسک ۱): رکوردهای تازه اولویت بالاتر از رکوردهای مکرراً شکست‌خورده دارند
      queueJobs.sort((a, b) => {
        const aExceeded = (a.entry.retryCount || 0) >= MAX_SYNC_RETRIES ? 1 : 0;
        const bExceeded = (b.entry.retryCount || 0) >= MAX_SYNC_RETRIES ? 1 : 0;
        if (aExceeded !== bExceeded) return aExceeded - bExceeded;
        return a.entry.createdAt - b.entry.createdAt;
      });

      console.log(
        `[OfflineSync] 📋 دور ${drainPass}: ${queueJobs.length} درخواست در صف‌های تفکیک‌شده (${countsLog.join('، ')})`
      );

      let passProcessed = 0;

      for (const { entry, db } of queueJobs) {
        if (!networkStatus.isBrowserOnline) {
          console.log('[OfflineSync] 📴 اتصال قطع شد — پردازش متوقف شد (داده‌ها محفوظ است)');
          transportAborted = true;
          break;
        }

        if (authBlockedDbs.has(db)) continue;

        // امنیت چندکاربری (تسک ۴): اگر رکورد متعلق به کاربر دیگری است، با توکن کاربر جاری ارسال نشود
        if (entry.userId && currentUserId && entry.userId !== currentUserId) {
          console.warn(
            `[OfflineSync] ⏸️ رکورد ${entry.id} متعلق به کاربر ${entry.userId} است (کاربر لاگین: ${currentUserId})؛ ارسال متوقف شد.`
          );
          continue;
        }

        // گام ۳ آفلاین‌محور: پر کردن شناسهٔ کارهای پیش‌نیاز؛ پیش‌نیاز هنوز در صف ⇒ این دور رد می‌شود و در نوبت می‌ماند
        const refs = refsFor(db);
        const prep = await prepareEntryRefs(entry, db, refs);
        if (prep.kind === 'wait') {
          // در نوبت می‌ماند؛ دلیلش در صف دیده می‌شود (نه ردیف بی‌توضیح)
          if (prep.messageFa && entry.id && entry.lastError !== prep.messageFa) {
            await db.syncQueue.update(entry.id, { lastError: prep.messageFa });
            entry.lastError = prep.messageFa;
          }
          continue;
        }
        if (prep.kind === 'blocked') {
          await moveEntryToSyncErrors(
            entry, db, entry.appScope || db.dbScope, PREREQ_FAILED_STATUS, prep.messageFa, null, onRejected
          );
          if (entry.id) refs.finished.add(entry.id);
          if (entry.opId) refs.rejectedOps.add(entry.opId);
          if (onProgress) await onProgress();
          passProcessed++;
          rejected++;
          continue;
        }

        const result = await sendEntry(entry, db, false, networkStatus, onRejected, refs, onConflict);
        if (onProgress) await onProgress();
        passProcessed++;

        if (result === 'sent') {
          if (entry.id) refs.finished.add(entry.id);
          synced++;
          continue;
        }
        if (result === 'rejected') {
          if (entry.id) refs.finished.add(entry.id);
          if (entry.opId) refs.rejectedOps.add(entry.opId);
          rejected++;
          continue;
        }
        if (result === 'auth-failed') {
          // رکورد در صف ماند؛ بقیهٔ رکوردهای همین دیتابیس هم تا ورود دوباره می‌مانند
          authBlockedDbs.add(db);
          continue;
        }
        if (result === 'server-error') {
          // رفع Head-of-line Blocking (تسک ۱): اگر رکورد به سقف تلاش رسیده، متوقف نشو و مانع کارهای بعدی نشو
          if (entry.retryCount >= MAX_SYNC_RETRIES) {
            console.warn(`[OfflineSync] ⚠️ رکورد ${entry.id} به سقف تلاش مجدد رسید و با خطای سرور معلق شد؛ مسدودسازی برداشته شد.`);
            continue;
          }
          transportAborted = true;
          break;
        }
        // transport-failed: عدم دسترسی واقعی به سرور
        transportAborted = true;
        break;
      }

      if (passProcessed === 0) {
        // همه رکوردهای باقیمانده متعلق به کاربران دیگر یا غیرقابل‌پردازش هستند
        break;
      }

      const remainingCount = await getPendingCount();
      if (remainingCount === 0) {
        break;
      }
    }

    // زمان آخرین همگام‌سازی فقط وقتی معنا دارد که واقعاً با سرور حرف زده باشیم
    if (!transportAborted && synced > 0 && unreadableDbs === 0) {
      if (onSyncSuccess) onSyncSuccess();
    }
  } catch (error) {
    console.error('[OfflineSync] ❌ خطا در پردازش صف:', error);
  }

  // ─── تعیین نتیجه ───
  if (!networkStatus.isBrowserOnline) return { status: 'offline' };
  if (authBlockedDbs.size > 0) return { status: 'auth-required', synced };
  if (transportAborted) return { status: 'server-unreachable', synced };

  const remaining = await getPendingCount();
  if (rejected > 0 || remaining > 0 || unreadableDbs > 0) {
    return unreadableDbs > 0
      ? { status: 'partial', synced, rejected, remaining, unreadableDbs }
      : { status: 'partial', synced, rejected, remaining };
  }
  if (synced === 0) return { status: 'nothing-to-sync' };
  return { status: 'completed', synced };
}

/**
 * لغو و حذف یک درخواست معلق از صف انتظار محلی قبل از ارسال به سرور
 */
export async function cancelQueueEntry(
  id: number,
  scope?: AppScope,
  invalidateCacheFn?: (url: string, scope?: AppScope) => Promise<void>
): Promise<boolean> {
  let targetDb: OfflineDatabase;

  if (scope) {
    const resolvedDb = resolveOfflineDbStrict(scope);
    if (!resolvedDb) {
      console.warn(`[OfflineSync] ⚠️ دیتابیس برای قلمرو ناشناخته [${scope}] یافت نشد؛ لغو شناسه ${id} متوقف شد.`);
      return false;
    }
    targetDb = resolvedDb;
  } else {
    const allDbs = getAllOfflineDbs();
    const matches: { db: OfflineDatabase; entry: SyncQueueEntry }[] = [];

    try {
      const results = await Promise.all(
        allDbs.map(async (db) => {
          const entry = await db.syncQueue.get(id);
          return { db, entry };
        })
      );
      for (const res of results) {
        if (res.entry) {
          matches.push(res as { db: OfflineDatabase; entry: SyncQueueEntry });
        }
      }
    } catch (readErr) {
      console.warn(
        `[OfflineSync] ⚠️ خطا در خواندن صف پایگاه‌های داده هنگام لغو بدون قلمرو شناسه ${id}; عملیات لغو متوقف شد:`,
        readErr
      );
      return false;
    }

    if (matches.length > 1) {
      // شناسه مبهم در بیش از یک پایگاه‌داده وجود دارد؛ برای جلوگیری از حذف اشتباه لغو نمی‌شود
      console.warn(
        `[OfflineSync] ⚠️ شناسه مبهم ${id}: در بیش از یک پایگاه‌داده وجود دارد (${matches.map((m) => m.db.dbScope).join(', ')}); لغو بدون قلمرو متوقف شد.`
      );
      return false;
    }

    if (matches.length === 1) {
      targetDb = matches[0].db;
    } else {
      return false;
    }
  }

  let deletedEntry: SyncQueueEntry | undefined;
  let attemptSucceeded = false;

  const performDeleteAction = () =>
    targetDb.syncQueue.get(id).then((entry) => {
      if (!entry) {
        return undefined;
      }

      if (entry.status === 'sending') {
        return undefined;
      }

      const currentUserId = getStoredCurrentUserId();
      const isOwnRecord = !entry.userId || entry.userId === currentUserId;
      if (!isOwnRecord) {
        return undefined;
      }

      return targetDb.syncQueue.delete(id).then(() =>
        // لغو صریح کاربر: فایل‌های همین کار هم با ردیف می‌روند
        entry.filesKey
          ? targetDb.queueFiles.where('filesKey').equals(entry.filesKey).delete().then(() => entry)
          : entry
      );
    });

  try {
    deletedEntry = undefined;
    deletedEntry = await targetDb.transaction('rw', targetDb.syncQueue, targetDb.queueFiles, performDeleteAction);
    attemptSucceeded = true;
  } catch (err: any) {
    deletedEntry = undefined;
    if (
      err?.name === 'MissingAPIError' ||
      err?.name === 'DatabaseClosedError' ||
      err?.message?.includes('IndexedDB API missing')
    ) {
      try {
        deletedEntry = undefined;
        deletedEntry = await performDeleteAction();
        attemptSucceeded = true;
      } catch (fallbackErr) {
        deletedEntry = undefined;
        console.warn(`[OfflineSync] ⚠️ Fallback delete attempt failed for id ${id}:`, fallbackErr);
      }
    } else {
      console.warn(`[OfflineSync] ⚠️ Transaction failed for id ${id}:`, err);
    }
  }

  if (attemptSucceeded && deletedEntry) {
    if (deletedEntry.url && invalidateCacheFn) {
      try {
        await invalidateCacheFn(deletedEntry.url, deletedEntry.appScope);
      } catch (e) {
        console.warn('[OfflineSync] Invalidate cache error on cancel:', e);
      }
    }
    console.log(`[OfflineSync] 🗑️ درخواست با شناسه ${id} از صف انتظار محلی [${targetDb.dbScope}] لغو و حذف شد.`);
    return true;
  }

  return false;
}

/**
 * دریافت تمام رکوردهای صف
 */
export async function getQueueEntries(scope?: AppScope | 'all'): Promise<SyncQueueEntry[]> {
  const targetScope = scope || 'all';
  if (targetScope === 'all') {
    const dbs = getAllOfflineDbs();
    const entriesPerDb = await Promise.all(
      dbs.map((db) => db.syncQueue.where('status').anyOf(['pending', 'failed']).toArray())
    );
    const allEntries = entriesPerDb.flat();
    return allEntries.sort((a, b) => a.createdAt - b.createdAt);
  }
  const db = resolveOfflineDbStrict(targetScope);
  if (!db) return [];
  return db.syncQueue
    .where('status')
    .anyOf(['pending', 'failed'])
    .sortBy('createdAt');
}
