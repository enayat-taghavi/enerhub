// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { VoiceRecorderController, formatVoiceDurationFa, parseVoiceNameSeconds } from './voice-recorder.controller';

let lastRecorder: FakeMediaRecorder | null = null;
let supportedMimes: Set<string>;
let fakeTrack: { stop: ReturnType<typeof vi.fn> };
let fakeGetUserMedia: ReturnType<typeof vi.fn>;

class FakeMediaRecorder {
  static isTypeSupported(mime: string): boolean {
    return supportedMimes.has(mime);
  }

  stream: any;
  options: any;
  mimeType: string;
  ondataavailable: ((ev: any) => void) | null = null;
  onstop: (() => void) | null = null;
  start = vi.fn((_timeslice?: number) => {});

  constructor(stream: any, options?: any) {
    this.stream = stream;
    this.options = options;
    this.mimeType = options?.mimeType || 'audio/webm';
    lastRecorder = this;
  }

  stop(): void {
    this.onstop?.();
  }

  emit(bytes: number): void {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) });
  }
}

describe('VoiceRecorderController', () => {
  beforeEach(() => {
    lastRecorder = null;
    supportedMimes = new Set(['audio/webm;codecs=opus']);
    fakeTrack = { stop: vi.fn() };
    fakeGetUserMedia = vi.fn().mockResolvedValue({
      getTracks: () => [fakeTrack],
    });
    (globalThis as any).MediaRecorder = FakeMediaRecorder;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: { getUserMedia: fakeGetUserMedia },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as any).MediaRecorder;
    delete (navigator as any).mediaDevices;
    delete (globalThis as any).Capacitor;
    vi.restoreAllMocks();
  });

  it('chooses supported mime in preference order with 32 kbps bitrate and 1000ms timeslice', async () => {
    supportedMimes = new Set(['audio/ogg;codecs=opus', 'audio/mp4']);
    const ctrl = new VoiceRecorderController();

    const started = await ctrl.start();

    expect(started).toBe(true);
    expect(ctrl.recording()).toBe(true);
    expect(lastRecorder?.options).toEqual({ mimeType: 'audio/ogg;codecs=opus', audioBitsPerSecond: 32000 });
    expect(lastRecorder?.start).toHaveBeenCalledWith(1000);

    ctrl.release();
  });

  it('stops automatically with send mode and invokes onSizeLimit when reaching 95% of maxBytes', async () => {
    vi.useFakeTimers();
    const onFinish = vi.fn();
    const onSizeLimit = vi.fn();
    const ctrl = new VoiceRecorderController({
      maxBytes: 1000,
      onFinish,
      onSizeLimit,
    });

    await ctrl.start();
    await vi.advanceTimersByTimeAsync(2000);
    lastRecorder?.emit(950);

    expect(onSizeLimit).toHaveBeenCalledWith('پیام صوتی به سقف حجم فایل رسید و فرستاده شد.');
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish.mock.calls[0][1]).toBe('send');
    expect(ctrl.recording()).toBe(false);
    expect(fakeTrack.stop).toHaveBeenCalled();
  });

  it('discards recordings shorter than 1 second and invokes onTooShort', async () => {
    vi.useFakeTimers();
    const onFinish = vi.fn();
    const onTooShort = vi.fn();
    const ctrl = new VoiceRecorderController({ onFinish, onTooShort });

    await ctrl.start();
    lastRecorder?.emit(512);
    ctrl.stop('send');

    expect(onFinish).not.toHaveBeenCalled();
    expect(onTooShort).toHaveBeenCalledWith('پیام صوتی خیلی کوتاه بود و فرستاده نشد.');
    expect(fakeTrack.stop).toHaveBeenCalled();
  });

  it('reports exact Persian error messages for each getUserMedia error name and native platform', async () => {
    const errors: string[] = [];
    const ctrl = new VoiceRecorderController({ onError: (m) => errors.push(m) });

    fakeGetUserMedia.mockRejectedValueOnce({ name: 'NotAllowedError' });
    await ctrl.start();
    expect(errors[0]).toBe('اجازهٔ میکروفون داده نشده. آن را از تنظیمات سایت در مرورگر روشن کنید.');

    (globalThis as any).Capacitor = { isNativePlatform: () => true };
    fakeGetUserMedia.mockRejectedValueOnce({ name: 'SecurityError' });
    await ctrl.start();
    expect(errors[1]).toBe('اجازهٔ میکروفون داده نشده. از تنظیمات گوشی › برنامه‌ها › کومنیج › مجوزها، میکروفون را روشن کنید.');
    delete (globalThis as any).Capacitor;

    fakeGetUserMedia.mockRejectedValueOnce({ name: 'NotFoundError' });
    await ctrl.start();
    expect(errors[2]).toBe('میکروفونی روی این دستگاه پیدا نشد.');

    fakeGetUserMedia.mockRejectedValueOnce({ name: 'NotReadableError' });
    await ctrl.start();
    expect(errors[3]).toBe('میکروفون در دست برنامهٔ دیگری است. آن را ببندید و دوباره تلاش کنید.');

    fakeGetUserMedia.mockRejectedValueOnce({ name: 'UnknownErr' });
    await ctrl.start();
    expect(errors[4]).toBe('دسترسی به میکروفون داده نشد. اجازهٔ میکروفون را در تنظیمات مرورگر یا برنامه روشن کنید.');
  });

  it('builds voice_<stamp>_<seconds>s.<ext> file name matching selected mime', async () => {
    vi.useFakeTimers();
    supportedMimes = new Set(['audio/mp4']);
    const onFinish = vi.fn();
    const ctrl = new VoiceRecorderController({ onFinish });

    await ctrl.start();
    lastRecorder?.emit(1200);
    await vi.advanceTimersByTimeAsync(4000);
    ctrl.stop('review');

    expect(onFinish).toHaveBeenCalledTimes(1);
    const [file, mode] = onFinish.mock.calls[0];
    expect(mode).toBe('review');
    expect(file.name).toMatch(/^voice_\d{8}-\d{6}_4s\.m4a$/);
    expect(file.type).toBe('audio/mp4');
    expect(parseVoiceNameSeconds(file.name)).toBe(4);
    expect(formatVoiceDurationFa(75)).toBe('۱:۱۵');
  });

  it('takeNow synchronously returns the recorded File, stops recording, and releases the mic without firing onFinish', async () => {
    vi.useFakeTimers();
    const onFinish = vi.fn();
    const ctrl = new VoiceRecorderController({ onFinish });

    await ctrl.start();
    lastRecorder?.emit(1024);
    await vi.advanceTimersByTimeAsync(3000);

    const file = ctrl.takeNow();

    expect(file).not.toBeNull();
    expect(file!.name).toMatch(/^voice_\d{8}-\d{6}_3s\.webm$/);
    expect(ctrl.recording()).toBe(false);
    expect(fakeTrack.stop).toHaveBeenCalled();
    expect(onFinish).not.toHaveBeenCalled();
  });
});
