import { ChangeDetectionStrategy, Component, OnDestroy, computed, effect, inject, input, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import { ToastService } from '../toast/toast.component';
import { AuthService } from '../../../core/auth/auth.service';
import { getChatAudio, putChatAudio } from '../../../modules/common/components/communications/chat-drawer/chat-audio-cache';
import { VoiceAudioController, classifyVoicePlayError } from '../../voice/voice-audio.controller';
import { formatVoiceDurationFa } from '../../voice/voice-recorder.controller';

const PLAYER_ID = 'player';

/**
 * پخش‌کنندهٔ مشترک پیام صوتی با دکمهٔ پخش/توقف، نوار جابه‌جایی، زمان و دکمهٔ سرعت پخش.
 */
@Component({
  selector: 'app-voice-player',
  standalone: true,
  imports: [CommonModule, SvgIconDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex items-center gap-1.5 min-w-0 w-full">
      <button
        type="button"
        (click)="toggle()"
        [disabled]="disabled()"
        data-testid="audio-toggle"
        [attr.aria-label]="loading() ? 'در حال بارگیری پیام صوتی' : (playing() ? 'توقف پیام صوتی' : 'پخش پیام صوتی')"
        [attr.title]="playing() ? 'توقف' : 'پخش'"
        class="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 w-10 h-10 min-w-[40px] min-h-[40px] rounded-full bg-black/10 hover:bg-black/20 flex items-center justify-center shrink-0 cursor-pointer tap-target disabled:opacity-50 disabled:cursor-not-allowed">
        @if (loading()) {
          <svg class="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" appIcon="refresh-cw" aria-hidden="true"></svg>
        } @else {
          <svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1" [appIcon]="playing() ? 'pause' : 'play'" aria-hidden="true"></svg>
        }
      </button>
      <div class="flex-1 min-w-0">
        <input
          type="range"
          dir="ltr"
          min="0"
          step="0.1"
          data-testid="audio-seek"
          [max]="effectiveDuration()"
          [value]="hasStarted() ? audio.currentTime() : 0"
          [disabled]="!hasStarted()"
          (input)="seek($any($event.target).valueAsNumber)"
          aria-label="جای پخش پیام صوتی"
          [attr.aria-valuetext]="hasStarted() ? formatDuration(audio.currentTime()) + ' از ' + formatDuration(effectiveDuration()) : formatDuration(effectiveDuration())"
          class="w-full h-6 cursor-pointer accent-current disabled:cursor-default disabled:opacity-60" />
        <p class="text-[11px] font-bold opacity-90 flex justify-between gap-2" data-testid="audio-time">
          <span>{{ label() }}</span>
          <span>{{ hasStarted() ? formatDuration(audio.currentTime()) + ' / ' : '' }}{{ formatDuration(effectiveDuration()) }}</span>
        </p>
      </div>
      <button
        type="button"
        (click)="cycleSpeed()"
        data-testid="audio-speed"
        dir="ltr"
        title="سرعت پخش"
        [attr.aria-label]="'سرعت پخش ' + speedLabel()"
        class="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 min-w-[40px] min-h-[40px] px-1.5 rounded-xl bg-black/5 hover:bg-black/15 text-[11px] font-bold tabular-nums flex items-center justify-center shrink-0 cursor-pointer tap-target">
        {{ speedLabel() }}
      </button>
    </div>
  `,
})
export class VoicePlayerComponent implements OnDestroy {
  public readonly load = input.required<() => Promise<Blob>>();
  public readonly duration = input<number | null | undefined>(0);
  public readonly cacheKey = input<string | null | undefined>(null);
  public readonly label = input<string>('پیام صوتی');
  public readonly disabled = input<boolean>(false);

  private readonly toast = inject(ToastService, { optional: true });
  private readonly auth = inject(AuthService, { optional: true });

  public readonly audio = new VoiceAudioController();
  private objectUrl: string | null = null;
  private lastLoad: (() => Promise<Blob>) | null = null;
  private lastCacheKey: string | null | undefined = undefined;
  private readonly loadPending = signal<boolean>(false);

  public readonly loading = computed(() => this.loadPending() || this.audio.loadingId() === PLAYER_ID);
  public readonly playing = computed(() => this.audio.isPlaying(PLAYER_ID));
  public readonly hasStarted = computed(() => this.audio.playingId() === PLAYER_ID);
  public readonly effectiveDuration = computed(() => {
    const activeDur = this.hasStarted() ? this.audio.duration() : 0;
    return activeDur || Number(this.duration()) || 0;
  });
  public readonly speedLabel = computed(() => `${this.audio.speed()}×`);

  constructor() {
    effect(() => {
      const fn = this.load();
      const key = this.cacheKey();
      if (this.lastLoad !== null && (fn !== this.lastLoad || key !== this.lastCacheKey)) {
        this.resetLoadedMedia();
      }
      this.lastLoad = fn;
      this.lastCacheKey = key;
    });
  }

  public formatDuration(seconds?: number | null): string {
    return formatVoiceDurationFa(seconds);
  }

  public async toggle(): Promise<void> {
    if (this.disabled() || this.loading()) return;
    if (this.audio.isActive(PLAYER_ID)) {
      try {
        await this.audio.togglePause();
      } catch (err: any) {
        this.handleError(err);
      }
      return;
    }

    this.loadPending.set(true);
    this.audio.setLoading(PLAYER_ID);
    try {
      const key = this.cacheKey();
      const uid = this.auth?.user()?.id ?? null;
      let blob: Blob | null = null;
      if (key && uid !== null && uid !== undefined) {
        try {
          blob = await getChatAudio(uid, key);
        } catch {
          /* اشکال Cache Storage: از load خوانده می‌شود */
        }
      }
      if (!blob) {
        blob = await this.load()();
        if (key && uid !== null && uid !== undefined) {
          void putChatAudio(uid, key, blob);
        }
      }
      this.revokeObjectUrl();
      this.objectUrl = URL.createObjectURL(blob);
      await this.audio.playUrl(PLAYER_ID, this.objectUrl, Number(this.duration()) || 0);
    } catch (err: any) {
      this.handleError(err);
    } finally {
      this.loadPending.set(false);
      this.audio.setLoading(null);
    }
  }

  public seek(value: number): void {
    this.audio.seek(value, PLAYER_ID);
  }

  public cycleSpeed(): void {
    this.audio.cycleSpeed();
  }

  public ngOnDestroy(): void {
    this.resetLoadedMedia();
  }

  private handleError(err: any): void {
    const info = classifyVoicePlayError(err);
    if (info.type === 'info') {
      this.audio.pause();
      this.toast?.show('info', info.message);
      return;
    }
    if (info.clearPlaying) {
      this.audio.clearActive();
    }
    if (info.type === 'warning') {
      this.toast?.show('warning', info.message);
    } else {
      this.toast?.error(info.message);
    }
  }

  private revokeObjectUrl(): void {
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }

  private resetLoadedMedia(): void {
    this.audio.release();
    this.revokeObjectUrl();
  }
}
