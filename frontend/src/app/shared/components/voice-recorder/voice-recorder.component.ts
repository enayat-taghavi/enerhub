import { ChangeDetectionStrategy, Component, OnDestroy, computed, inject, input, output, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import { ToastService } from '../toast/toast.component';
import { VoicePlayerComponent } from '../voice-player/voice-player.component';
import {
  VoiceRecorderController,
  formatVoiceDurationFa,
  parseVoiceNameSeconds,
} from '../../voice/voice-recorder.controller';

const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;

/**
 * ضبط‌کنندهٔ مشترک پیام صوتی با حالت ضبط، پیش‌نمایش (app-voice-player) و حذف.
 */
@Component({
  selector: 'app-voice-recorder',
  standalone: true,
  imports: [CommonModule, SvgIconDirective, VoicePlayerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (controller.recording()) {
      <div data-testid="voice-recorder-bar" class="flex items-center gap-1.5 w-full">
        <button
          type="button"
          (click)="cancel()"
          data-testid="voice-record-cancel"
          aria-label="لغو ضبط صدا"
          title="لغو"
          class="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 min-w-[40px] min-h-[40px] px-2.5 rounded-xl text-rose-600 hover:bg-rose-50 flex items-center justify-center gap-1 text-xs font-bold cursor-pointer tap-target">
          <svg class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" appIcon="x" aria-hidden="true"></svg>
          <span>لغو</span>
        </button>
        <div class="flex-1 flex items-center gap-2 bg-surface-muted border border-line rounded-xl px-3 min-h-[40px] text-xs text-fg">
          <span class="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse shrink-0" aria-hidden="true"></span>
          <span class="font-bold">در حال ضبط</span>
          <span class="ms-auto font-bold tabular-nums" data-testid="voice-record-time" role="timer" aria-label="مدت ضبط">{{ formatDuration(controller.seconds()) }}</span>
        </div>
        <button
          type="button"
          (click)="finish()"
          data-testid="voice-record-stop"
          aria-label="پایان ضبط صدا"
          title="پایان"
          class="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 min-w-[40px] min-h-[40px] px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white flex items-center justify-center gap-1 text-xs font-bold cursor-pointer tap-target">
          <svg class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" appIcon="check" aria-hidden="true"></svg>
          <span>پایان</span>
        </button>
      </div>
    } @else if (recordedFile()) {
      <div data-testid="voice-recorder-preview" class="flex items-center gap-1.5 rounded-xl border border-line bg-surface-muted p-1.5 w-full">
        <app-voice-player class="flex-1 min-w-0" [load]="previewLoader()" [duration]="previewDuration()" />
        <button
          type="button"
          (click)="clear()"
          data-testid="voice-record-clear"
          aria-label="حذف صدای ضبط‌شده"
          title="حذف"
          class="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 min-w-[40px] min-h-[40px] px-2.5 rounded-xl text-rose-600 hover:bg-rose-50 flex items-center justify-center gap-1 text-xs font-bold shrink-0 cursor-pointer tap-target">
          <svg class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" appIcon="trash-2" aria-hidden="true"></svg>
          <span class="hidden sm:inline">حذف</span>
        </button>
      </div>
    } @else if (controller.canRecord()) {
      <button
        type="button"
        (click)="start()"
        [disabled]="disabled()"
        data-testid="voice-record-start"
        aria-label="ضبط صدا"
        title="ضبط صدا"
        [ngClass]="denseMobile() ? 'w-10 sm:w-auto px-0 sm:px-3' : 'px-3'"
        class="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 min-w-[40px] min-h-[40px] rounded-xl border border-line bg-surface-muted hover:bg-line-subtle text-fg flex items-center justify-center gap-1.5 text-xs font-bold cursor-pointer tap-target disabled:opacity-50 disabled:cursor-not-allowed">
        <svg class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" appIcon="mic" aria-hidden="true"></svg>
        <span [ngClass]="denseMobile() ? 'sr-only sm:not-sr-only' : ''">ضبط صدا</span>
      </button>
    }
  `,
})
export class VoiceRecorderComponent implements OnDestroy {
  public readonly maxBytes = input<number>(DEFAULT_MAX_BYTES);
  public readonly disabled = input<boolean>(false);
  /** mobile: the start button is icon-only (40x40, the label stays for screen readers), like app-file-upload denseMobile */
  public readonly denseMobile = input<boolean>(false);

  public readonly recorded = output<File>();
  public readonly cleared = output<void>();

  private readonly toast = inject(ToastService, { optional: true });

  public readonly recordedFile = signal<File | null>(null);
  public readonly previewDuration = computed(() => parseVoiceNameSeconds(this.recordedFile()?.name));
  public readonly previewLoader = computed<() => Promise<Blob>>(() => {
    const file = this.recordedFile();
    return async () => {
      if (!file) throw new Error('NO_RECORDING');
      return file;
    };
  });

  public readonly controller = new VoiceRecorderController({
    maxBytes: () => this.maxBytes(),
    onFinish: (file) => {
      this.recordedFile.set(file);
      this.recorded.emit(file);
    },
    onTooShort: (msg) => this.toast?.show('warning', msg),
    onSizeLimit: (msg) => this.toast?.show('warning', msg),
    onError: (msg) => this.toast?.error(msg),
  });

  public formatDuration(seconds?: number | null): string {
    return formatVoiceDurationFa(seconds);
  }

  public async start(): Promise<void> {
    if (this.disabled()) return;
    await this.controller.start();
  }

  public finish(): void {
    this.controller.stop('review');
  }

  public cancel(): void {
    this.controller.stop('discard');
  }

  public clear(): void {
    this.recordedFile.set(null);
    this.cleared.emit();
  }

  public takeNow(): File | null {
    const file = this.controller.takeNow();
    if (file) {
      this.recordedFile.set(file);
      this.recorded.emit(file);
    }
    return file;
  }

  public ngOnDestroy(): void {
    this.controller.release();
  }
}
