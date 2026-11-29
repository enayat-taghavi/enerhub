// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';

import { VoiceRecorderComponent } from './voice-recorder.component';
import { ToastService } from '../toast/toast.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const flush = async (fixture: ComponentFixture<any>) => {
  for (let i = 0; i < 3; i++) {
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();
  }
};

let lastRecorder: FakeMediaRecorder | null = null;
let fakeTrack: { stop: ReturnType<typeof vi.fn> };
let fakeGetUserMedia: ReturnType<typeof vi.fn>;

class FakeMediaRecorder {
  static isTypeSupported(mime: string): boolean {
    return mime === 'audio/webm;codecs=opus';
  }

  mimeType = 'audio/webm;codecs=opus';
  ondataavailable: ((ev: any) => void) | null = null;
  onstop: (() => void) | null = null;
  start = vi.fn((_timeslice?: number) => {});

  constructor(public stream: any, public options?: any) {
    lastRecorder = this;
  }

  stop(): void {
    this.onstop?.();
  }

  emit(bytes: number): void {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) });
  }
}

describe('VoiceRecorderComponent (DOM)', () => {
  let fixture: ComponentFixture<VoiceRecorderComponent>;
  let component: VoiceRecorderComponent;
  let toast: { show: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

  const q = (sel: string) => fixture.nativeElement.querySelector(sel) as HTMLElement | null;

  beforeEach(async () => {
    lastRecorder = null;
    fakeTrack = { stop: vi.fn() };
    fakeGetUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [fakeTrack] });
    (globalThis as any).MediaRecorder = FakeMediaRecorder;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: { getUserMedia: fakeGetUserMedia },
    });

    toast = { show: vi.fn(), error: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [VoiceRecorderComponent],
      providers: [{ provide: ToastService, useValue: toast }],
    }).compileComponents();

    fixture = TestBed.createComponent(VoiceRecorderComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as any).MediaRecorder;
    delete (navigator as any).mediaDevices;
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('denseMobile: the start button is icon-only on mobile (label kept for screen readers); off by default', () => {
    const start = () => q('[data-testid="voice-record-start"]') as HTMLElement;
    expect(start().className).toContain('px-3');
    expect(start().querySelector('span')?.className || '').not.toContain('sr-only');
    fixture.componentRef.setInput('denseMobile', true);
    fixture.detectChanges();
    expect(start().className).toContain('w-10');
    expect(start().className).toContain('sm:px-3');
    expect(start().querySelector('span')?.className).toContain('sr-only sm:not-sr-only');
    expect(start().getAttribute('aria-label')).toBe('ضبط صدا');
  });

  it('shows «ضبط صدا» button when recording is supported and hides it when unsupported', () => {
    expect(q('[data-testid="voice-record-start"]')?.textContent).toContain('ضبط صدا');

    delete (globalThis as any).MediaRecorder;
    const unsupportedFixture = TestBed.createComponent(VoiceRecorderComponent);
    unsupportedFixture.detectChanges();
    expect(unsupportedFixture.nativeElement.querySelector('[data-testid="voice-record-start"]')).toBeNull();
  });

  it('renders recording bar with timer, «پایان» and «لغو» while recording', async () => {
    vi.useFakeTimers();
    q('[data-testid="voice-record-start"]')?.click();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    expect(q('[data-testid="voice-recorder-bar"]')).not.toBeNull();
    expect(q('[data-testid="voice-record-stop"]')?.textContent).toContain('پایان');
    expect(q('[data-testid="voice-record-cancel"]')?.textContent).toContain('لغو');

    await vi.advanceTimersByTimeAsync(3000);
    fixture.detectChanges();
    expect(q('[data-testid="voice-record-time"]')?.textContent?.trim()).toBe('۰:۰۳');
  });

  it('emits recorded File and renders app-voice-player preview with «حذف» on finish, then emits cleared on remove', async () => {
    vi.useFakeTimers();
    const recordedSpy = vi.fn();
    const clearedSpy = vi.fn();
    component.recorded.subscribe(recordedSpy);
    component.cleared.subscribe(clearedSpy);

    q('[data-testid="voice-record-start"]')?.click();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    lastRecorder?.emit(1500);
    await vi.advanceTimersByTimeAsync(4000);
    fixture.detectChanges();

    q('[data-testid="voice-record-stop"]')?.click();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    expect(recordedSpy).toHaveBeenCalledTimes(1);
    const emittedFile = recordedSpy.mock.calls[0][0] as File;
    expect(emittedFile.name).toMatch(/^voice_\d{8}-\d{6}_4s\.webm$/);

    expect(q('[data-testid="voice-recorder-preview"]')).not.toBeNull();
    expect(q('app-voice-player')).not.toBeNull();
    expect(q('[data-testid="audio-time"]')?.textContent).toContain('۰:۰۴');

    q('[data-testid="voice-record-clear"]')?.click();
    fixture.detectChanges();

    expect(clearedSpy).toHaveBeenCalledTimes(1);
    expect(q('[data-testid="voice-recorder-preview"]')).toBeNull();
    expect(q('[data-testid="voice-record-start"]')).not.toBeNull();
  });

  it('discards recording without emitting recorded when «لغو» is clicked', async () => {
    vi.useFakeTimers();
    const recordedSpy = vi.fn();
    component.recorded.subscribe(recordedSpy);

    q('[data-testid="voice-record-start"]')?.click();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    lastRecorder?.emit(1500);
    await vi.advanceTimersByTimeAsync(2000);
    q('[data-testid="voice-record-cancel"]')?.click();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    expect(recordedSpy).not.toHaveBeenCalled();
    expect(fakeTrack.stop).toHaveBeenCalled();
    expect(q('[data-testid="voice-recorder-preview"]')).toBeNull();
    expect(q('[data-testid="voice-record-start"]')).not.toBeNull();
  });
});
