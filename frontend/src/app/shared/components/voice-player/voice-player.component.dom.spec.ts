// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';

import { VoicePlayerComponent } from './voice-player.component';
import { ToastService } from '../toast/toast.component';
import { AuthService } from '../../../core/auth/auth.service';
import { putChatAudio } from '../../../modules/common/components/communications/chat-drawer/chat-audio-cache';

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

describe('VoicePlayerComponent (DOM)', () => {
  let fixture: ComponentFixture<VoicePlayerComponent>;
  let component: VoicePlayerComponent;
  let toast: { show: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  let playSpy: ReturnType<typeof vi.spyOn>;
  let pauseSpy: ReturnType<typeof vi.spyOn>;

  const q = (sel: string) => fixture.nativeElement.querySelector(sel) as HTMLElement | null;

  beforeEach(async () => {
    toast = { show: vi.fn(), error: vi.fn() };
    (URL as any).createObjectURL = vi.fn(() => 'blob:voice-test');
    (URL as any).revokeObjectURL = vi.fn();
    playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);

    await TestBed.configureTestingModule({
      imports: [VoicePlayerComponent],
      providers: [
        { provide: ToastService, useValue: toast },
        { provide: AuthService, useValue: { user: () => ({ id: 42 }) } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(VoicePlayerComponent);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('renders duration in Persian and loads blob once on play toggle', async () => {
    const loader = vi.fn().mockResolvedValue(new Blob(['audio'], { type: 'audio/webm' }));
    fixture.componentRef.setInput('load', loader);
    fixture.componentRef.setInput('duration', 65);
    await flush(fixture);

    expect(q('[data-testid="audio-time"]')?.textContent).toContain('۱:۰۵');
    expect((q('[data-testid="audio-seek"]') as HTMLInputElement).disabled).toBe(true);

    q('[data-testid="audio-toggle"]')?.click();
    await flush(fixture);

    expect(loader).toHaveBeenCalledTimes(1);
    expect(playSpy).toHaveBeenCalledTimes(1);

    // Toggle pause / play again without calling load again
    q('[data-testid="audio-toggle"]')?.click();
    await flush(fixture);
    expect(pauseSpy).toHaveBeenCalled();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('cycles playback speed 1× -> 1.5× -> 2× -> 1× and updates audio playbackRate', async () => {
    const loader = vi.fn().mockResolvedValue(new Blob(['audio'], { type: 'audio/webm' }));
    fixture.componentRef.setInput('load', loader);
    fixture.componentRef.setInput('duration', 12);
    await flush(fixture);

    const speedBtn = q('[data-testid="audio-speed"]') as HTMLButtonElement;
    expect(speedBtn.getAttribute('title')).toBe('سرعت پخش');
    expect(speedBtn.textContent?.trim()).toBe('1×');

    q('[data-testid="audio-toggle"]')?.click();
    await flush(fixture);

    speedBtn.click();
    fixture.detectChanges();
    expect(speedBtn.textContent?.trim()).toBe('1.5×');
    expect(component.audio.speed()).toBe(1.5);

    speedBtn.click();
    fixture.detectChanges();
    expect(speedBtn.textContent?.trim()).toBe('2×');
    expect(component.audio.speed()).toBe(2);

    speedBtn.click();
    fixture.detectChanges();
    expect(speedBtn.textContent?.trim()).toBe('1×');
    expect(component.audio.speed()).toBe(1);
  });

  it('seeks active audio when audio-seek input fires', async () => {
    const loader = vi.fn().mockResolvedValue(new Blob(['audio'], { type: 'audio/webm' }));
    fixture.componentRef.setInput('load', loader);
    fixture.componentRef.setInput('duration', 30);
    await flush(fixture);

    q('[data-testid="audio-toggle"]')?.click();
    await flush(fixture);

    const range = q('[data-testid="audio-seek"]') as HTMLInputElement;
    expect(range.disabled).toBe(false);
    Object.defineProperty(range, 'valueAsNumber', { configurable: true, value: 14.5 });
    range.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(component.audio.currentTime()).toBe(14.5);
  });

  it('reuses chat-audio-cache when cacheKey is set and shows warning toast on OFFLINE_AUDIO_NOT_CACHED', async () => {
    const store = new Map<string, Blob>();
    const cache = {
      put: vi.fn(async (key: string, res: Response) => { store.set(key, await res.blob()); }),
      match: vi.fn(async (key: string) => (store.has(key) ? new Response(store.get(key)!) : undefined)),
      delete: vi.fn(async (key: string) => store.delete(key)),
    };
    vi.stubGlobal('caches', { open: vi.fn(async () => cache) });
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
      setItem: (k: string, v: string) => { mem.set(k, String(v)); },
      removeItem: (k: string) => { mem.delete(k); },
      clear: () => mem.clear(),
    });

    await putChatAudio(42, 'att-77', new Blob(['cached'], { type: 'audio/webm' }));
    const loader = vi.fn().mockRejectedValue(new Error('OFFLINE_AUDIO_NOT_CACHED'));

    fixture.componentRef.setInput('load', loader);
    fixture.componentRef.setInput('duration', 10);
    fixture.componentRef.setInput('cacheKey', 'att-77');
    await flush(fixture);

    q('[data-testid="audio-toggle"]')?.click();
    await flush(fixture);

    expect(cache.match).toHaveBeenCalled();
    expect(loader).not.toHaveBeenCalled();
    expect(playSpy).toHaveBeenCalledTimes(1);

    // Cache miss + offline failure
    fixture.componentRef.setInput('cacheKey', 'att-78');
    await flush(fixture);

    q('[data-testid="audio-toggle"]')?.click();
    await flush(fixture);

    expect(loader).toHaveBeenCalledTimes(1);
    expect(toast.show).toHaveBeenCalledWith('warning', expect.stringContaining('هنوز روی دستگاه ذخیره نشده'));
  });
});
