import { signal } from '@angular/core';

export type VoicePlaybackSpeed = 1 | 1.5 | 2;
const SPEED_OPTIONS: readonly VoicePlaybackSpeed[] = [1, 1.5, 2];

export interface VoicePlayErrorInfo {
  type: 'info' | 'warning' | 'error';
  message: string;
  clearPlaying: boolean;
}

/** نگاشت خطاهای پخش صدا به پیام فارسی یکتا */
export function classifyVoicePlayError(err: any): VoicePlayErrorInfo {
  if (err?.name === 'NotAllowedError') {
    return { type: 'info', message: 'برای پخش، دوباره بزنید', clearPlaying: false };
  }
  if (err?.message === 'OFFLINE_AUDIO_NOT_CACHED') {
    return {
      type: 'warning',
      message: 'این پیام صوتی هنوز روی دستگاه ذخیره نشده است. پس از برقراری اتصال دوباره تلاش کنید.',
      clearPlaying: true,
    };
  }
  return { type: 'error', message: 'پخش پیام صوتی انجام نشد', clearPlaying: true };
}

/**
 * کنترلر مشترک پخش صدا روی HTMLAudioElement؛
 * هر بار فقط یک کنترلر در صفحه هم‌زمان پخش می‌کند تا دو صدا روی هم نیفتند.
 */
export class VoiceAudioController {
  private static activeController: VoiceAudioController | null = null;

  private audioEl: HTMLAudioElement | null = null;
  public readonly playingId = signal<string | null>(null);
  public readonly loadingId = signal<string | null>(null);
  public readonly currentTime = signal<number>(0);
  public readonly duration = signal<number>(0);
  public readonly paused = signal<boolean>(true);
  public readonly speed = signal<VoicePlaybackSpeed>(1);

  public isActive(id: string): boolean {
    return this.playingId() === id && this.audioEl !== null;
  }

  public isPlaying(id: string): boolean {
    return this.playingId() === id && !this.paused();
  }

  public setLoading(id: string | null): void {
    this.loadingId.set(id);
  }

  public clearActive(): void {
    this.playingId.set(null);
  }

  public pause(): void {
    this.audioEl?.pause();
  }

  public stopIfId(id: string): void {
    if (this.playingId() === id && this.audioEl) {
      this.audioEl.pause();
      this.playingId.set(null);
    }
  }

  public async togglePause(): Promise<void> {
    if (!this.audioEl) return;
    if (this.audioEl.paused) {
      this.claimActive();
      this.audioEl.playbackRate = this.speed();
      await this.audioEl.play();
    } else {
      this.audioEl.pause();
    }
  }

  public async playUrl(id: string, url: string, duration: number): Promise<void> {
    this.claimActive();
    const el = this.ensureAudioEl();
    el.pause();
    el.src = url;
    el.playbackRate = this.speed();
    this.currentTime.set(0);
    this.duration.set(duration || 0);
    this.playingId.set(id);
    await el.play();
  }

  public seek(value: number, expectedId?: string): void {
    if (expectedId !== undefined && this.playingId() !== expectedId) return;
    if (!this.audioEl || !Number.isFinite(value)) return;
    this.audioEl.currentTime = value;
    this.currentTime.set(value);
  }

  public cycleSpeed(): VoicePlaybackSpeed {
    const idx = SPEED_OPTIONS.indexOf(this.speed());
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    this.speed.set(next);
    if (this.audioEl) {
      this.audioEl.playbackRate = next;
    }
    return next;
  }

  public release(): void {
    if (VoiceAudioController.activeController === this) {
      VoiceAudioController.activeController = null;
    }
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.removeAttribute('src');
      this.audioEl = null;
    }
    this.playingId.set(null);
    this.loadingId.set(null);
    this.currentTime.set(0);
    this.paused.set(true);
  }

  private claimActive(): void {
    if (VoiceAudioController.activeController && VoiceAudioController.activeController !== this) {
      VoiceAudioController.activeController.pause();
    }
    VoiceAudioController.activeController = this;
  }

  private ensureAudioEl(): HTMLAudioElement {
    if (!this.audioEl) {
      this.audioEl = new Audio();
      this.audioEl.ontimeupdate = () => this.currentTime.set(this.audioEl?.currentTime || 0);
      this.audioEl.onloadedmetadata = () => {
        const d = this.audioEl?.duration;
        if (d && Number.isFinite(d)) this.duration.set(d);
      };
      this.audioEl.onended = () => {
        this.currentTime.set(0);
        this.playingId.set(null);
        this.paused.set(true);
      };
      this.audioEl.onpause = () => this.paused.set(true);
      this.audioEl.onplay = () => this.paused.set(false);
    }
    return this.audioEl;
  }
}
