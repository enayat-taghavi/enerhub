import { signal } from '@angular/core';
import { isNativePlatform } from '../../core/platform/platform';
import { faNumber } from '../../core/utils/fa-number';

export type VoiceRecordStopMode = 'send' | 'review' | 'discard';

export interface VoiceRecorderOptions {
  /** بیشینهٔ حجم مجاز به بایت (در ۹۵٪ آن ضبط خودکار پایان می‌یابد) */
  maxBytes?: number | (() => number);
  /** پس از آغاز موفق ضبط */
  onStart?: () => void;
  /** پس از پایان موفق ضبط و تولید فایل (حالت send یا review) */
  onFinish?: (file: File, mode: Exclude<VoiceRecordStopMode, 'discard'>) => void;
  /** وقتی ضبط کمتر از ۱ ثانیه یا خالی باشد */
  onTooShort?: (message: string) => void;
  /** وقتی حجم ضبط به ۹۵٪ سقف مجاز برسد */
  onSizeLimit?: (message: string) => void;
  /** خطای دسترسی به میکروفون یا شروع MediaRecorder */
  onError?: (message: string) => void;
}

const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;
const MIME_OPTIONS = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'] as const;

/** ۷۵ ثانیه → «۱:۱۵» با رقم فارسی */
export function formatVoiceDurationFa(seconds?: number | null): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const two = (n: number) => faNumber(n, { minimumIntegerDigits: 2, useGrouping: false });
  return h > 0 ? `${faNumber(h)}:${two(m)}:${two(r)}` : `${faNumber(m)}:${two(r)}`;
}

/** مدت از نام قراردادی voice_<زمان>_<ثانیه>s.<پسوند> */
export function parseVoiceNameSeconds(name?: string): number {
  const m = /_(\d+)s\.[a-z0-9]+$/i.exec(name || '');
  return m ? Number(m[1]) : 0;
}

/**
 * کنترلر سادهٔ ضبط پیام صوتی با MediaRecorder و سیگنال‌ها (بدون دکوراتور Angular).
 */
export class VoiceRecorderController {
  /** در حال ضبط پیام صوتی */
  public readonly recording = signal<boolean>(false);
  /** مدت ضبط تا این لحظه (ثانیه) */
  public readonly seconds = signal<number>(0);

  private recorder: MediaRecorder | null = null;
  private recordStream: MediaStream | null = null;
  private recordChunks: Blob[] = [];
  private recordBytes = 0;
  private recordMime = '';
  private recordStartedAt = 0;
  private recordEndedAt = 0;
  private recordTimer: ReturnType<typeof setInterval> | null = null;
  /** پس از stop: فرستادن، رفتن به پیش‌نمایش برای گوش دادن، یا دور ریختن */
  private recordOnStop: VoiceRecordStopMode = 'discard';

  constructor(private readonly opts: VoiceRecorderOptions = {}) {}

  /** مرورگر ضبط صدا را پشتیبانی می‌کند (در jsdom و مرورگرهای قدیمی غیرفعال است) */
  public canRecord(): boolean {
    return typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  }

  private pickRecordMime(): string {
    for (const m of MIME_OPTIONS) {
      try {
        if (MediaRecorder.isTypeSupported(m)) return m;
      } catch {
        /* ادامه */
      }
    }
    return '';
  }

  public async start(): Promise<boolean> {
    if (this.recording() || !this.canRecord()) return false;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err: any) {
      const name = err?.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        if (isNativePlatform()) {
          this.opts.onError?.('اجازهٔ میکروفون داده نشده. از تنظیمات گوشی › برنامه‌ها › کومنیج › مجوزها، میکروفون را روشن کنید.');
        } else {
          this.opts.onError?.('اجازهٔ میکروفون داده نشده. آن را از تنظیمات سایت در مرورگر روشن کنید.');
        }
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        this.opts.onError?.('میکروفونی روی این دستگاه پیدا نشد.');
      } else if (name === 'NotReadableError' || name === 'AbortError') {
        this.opts.onError?.('میکروفون در دست برنامهٔ دیگری است. آن را ببندید و دوباره تلاش کنید.');
      } else {
        this.opts.onError?.('دسترسی به میکروفون داده نشد. اجازهٔ میکروفون را در تنظیمات مرورگر یا برنامه روشن کنید.');
      }
      return false;
    }

    const mime = this.pickRecordMime();
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : { audioBitsPerSecond: 32000 });
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      this.opts.onError?.('ضبط صدا در این دستگاه پشتیبانی نمی‌شود');
      return false;
    }

    this.recorder = rec;
    this.recordStream = stream;
    this.recordChunks = [];
    this.recordBytes = 0;
    this.recordMime = (rec.mimeType || mime || 'audio/webm').split(';')[0];
    this.recordOnStop = 'discard';
    this.recordStartedAt = Date.now();
    this.recordEndedAt = 0;
    this.seconds.set(0);

    const maxBytes = typeof this.opts.maxBytes === 'function'
      ? this.opts.maxBytes()
      : (this.opts.maxBytes ?? DEFAULT_MAX_BYTES);
    const limit = maxBytes * 0.95;

    rec.ondataavailable = (ev: BlobEvent) => {
      if (!ev.data || ev.data.size === 0) return;
      this.recordChunks.push(ev.data);
      this.recordBytes += ev.data.size;
      if (limit > 0 && this.recordBytes >= limit && this.recording()) {
        this.opts.onSizeLimit?.('پیام صوتی به سقف حجم فایل رسید و فرستاده شد.');
        this.stop('send');
      }
    };
    rec.onstop = () => this.onRecorderStopped();
    rec.start(1000);
    this.recording.set(true);
    this.opts.onStart?.();
    this.recordTimer = setInterval(
      () => this.seconds.set(Math.floor((Date.now() - this.recordStartedAt) / 1000)),
      500
    );
    return true;
  }

  /** پایان ضبط: send برای ارسال فوری، review برای بازبینی، discard برای لغو */
  public stop(mode: VoiceRecordStopMode): void {
    if (!this.recorder || !this.recording()) return;
    this.recordOnStop = mode;
    this.recordEndedAt = Date.now();
    this.recording.set(false);
    this.clearTimer();
    try {
      this.recorder.stop();
    } catch {
      this.onRecorderStopped();
    }
  }

  /** ضبط را همین حالا (هم‌زمان) به فایل تبدیل می‌کند؛ برای بستن یا جابه‌جایی صفحه */
  public takeNow(): File | null {
    this.recordEndedAt = Date.now();
    const file = this.buildVoiceFile();
    this.recordOnStop = 'discard';
    this.recording.set(false);
    this.clearTimer();
    try {
      this.recorder?.stop();
    } catch {
      /* آزادسازی در release */
    }
    this.release();
    return file;
  }

  /** آزادسازی میکروفون، تایمر و بافر ضبط */
  public release(): void {
    this.clearTimer();
    this.recording.set(false);
    this.recordStream?.getTracks().forEach((t) => t.stop());
    if (this.recorder) {
      this.recorder.ondataavailable = null;
      this.recorder.onstop = null;
    }
    this.recorder = null;
    this.recordStream = null;
    this.recordChunks = [];
    this.recordBytes = 0;
  }

  private clearTimer(): void {
    if (this.recordTimer) {
      clearInterval(this.recordTimer);
      this.recordTimer = null;
    }
  }

  private onRecorderStopped(): void {
    const action = this.recordOnStop;
    const file = action !== 'discard' ? this.buildVoiceFile() : null;
    const dur = this.voiceSeconds();
    this.release();
    if (!file || action === 'discard') return;
    if (file.size === 0 || dur < 1) {
      this.opts.onTooShort?.('پیام صوتی خیلی کوتاه بود و فرستاده نشد.');
      return;
    }
    this.opts.onFinish?.(file, action);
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
}
