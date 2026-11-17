import { Injectable, computed, signal } from '@angular/core';

const STORAGE_KEY = 'enerhub_portal_session';
/** توکن سرور: secrets.token_urlsafe(32) */
const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;

interface StoredSession {
  token: string;
  mobile: string;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readStored(): StoredSession | null {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<StoredSession>;
    if (typeof data.token !== 'string' || !TOKEN_RE.test(data.token)) return null;
    return { token: data.token, mobile: typeof data.mobile === 'string' ? data.mobile.slice(0, 20) : '' };
  } catch {
    return null;
  }
}

/**
 * نشست مشترک در همین مرورگر. فقط توکن و موبایل نگه داشته می‌شود؛ هیچ داده‌ی اشتراکی روی دستگاه نمی‌ماند.
 * اعتبار نشست را سرور تعیین می‌کند (۳۰ روز، با هر استفاده تمدید)؛ پاسخ ۴۰۱ نشست را اینجا پایان می‌دهد.
 */
@Injectable({ providedIn: 'root' })
export class PortalSession {
  private readonly state = signal<StoredSession | null>(readStored());

  readonly signedIn = computed(() => this.state() !== null);
  readonly mobile = computed(() => this.state()?.mobile ?? '');

  token(): string | null {
    return this.state()?.token ?? null;
  }

  start(token: string, mobile: string): void {
    const session = { token, mobile };
    try {
      storage()?.setItem(STORAGE_KEY, JSON.stringify(session));
    } catch {
      // حافظه‌ی مرورگر بسته یا پر است: نشست فقط تا بستن همین صفحه می‌ماند
    }
    this.state.set(session);
  }

  end(): void {
    try {
      storage()?.removeItem(STORAGE_KEY);
    } catch {
      // بی‌اثر
    }
    this.state.set(null);
  }
}
