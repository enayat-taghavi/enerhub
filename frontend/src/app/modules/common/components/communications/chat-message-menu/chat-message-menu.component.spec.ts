// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';

import { ChatMessageMenuComponent } from './chat-message-menu.component';
import { ChatMessage } from '../../../../../core/services/communication.service';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('ChatMessageMenuComponent (C1)', () => {
  let fixture: ComponentFixture<ChatMessageMenuComponent>;

  const msg: ChatMessage = {
    id: '1',
    conversation: 'c1',
    sender: 1,
    text: 'متن پیام',
    created_at: new Date().toISOString(),
    is_me: true
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [ChatMessageMenuComponent] }).compileComponents();
    fixture = TestBed.createComponent(ChatMessageMenuComponent);
    fixture.componentRef.setInput('msg', msg);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  const q = (id: string): HTMLButtonElement | null =>
    fixture.nativeElement.querySelector(`[data-testid="${id}"]`);

  it('1. «اشتراک» is hidden without device support and visible with it', () => {
    fixture.detectChanges();
    expect(q('menu-share')).toBeNull();
    fixture.componentRef.setInput('canShare', true);
    fixture.detectChanges();
    expect(q('menu-share')?.textContent).toContain('اشتراک');
  });

  it('2. «اشتراک» is hidden for a message with neither text nor files', () => {
    fixture.componentRef.setInput('msg', { ...msg, text: '' });
    fixture.componentRef.setInput('canShare', true);
    fixture.detectChanges();
    expect(q('menu-share')).toBeNull();
  });

  it('3. share click emits share', () => {
    fixture.componentRef.setInput('canShare', true);
    fixture.detectChanges();
    const spy = vi.fn();
    fixture.componentInstance.share.subscribe(spy);
    q('menu-share')!.click();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('4. copy label follows the selection', () => {
    fixture.detectChanges();
    expect(q('menu-copy')?.textContent).toContain('کپی متن');
    fixture.componentRef.setInput('selectionText', 'پیام');
    fixture.detectChanges();
    expect(q('menu-copy')?.textContent).toContain('کپی انتخاب');
  });

  it('5. «انتخاب متن» only on touch devices, and it emits selectText', () => {
    fixture.detectChanges();
    expect(q('menu-select-text')).toBeNull();
    fixture.componentRef.setInput('showSelectText', true);
    fixture.detectChanges();
    const spy = vi.fn();
    fixture.componentInstance.selectText.subscribe(spy);
    q('menu-select-text')!.click();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('6. forward uses the message-forward icon, share keeps the share icon', () => {
    fixture.componentRef.setInput('canShare', true);
    fixture.detectChanges();
    const fwd = q('menu-forward')!.querySelector('svg')!;
    const share = q('menu-share')!.querySelector('svg')!;
    expect(fwd.getAttribute('appIcon') ?? fwd.getAttribute('appicon')).toBe('message-forward');
    expect(share.getAttribute('appIcon') ?? share.getAttribute('appicon')).toBe('share');
  });
});
