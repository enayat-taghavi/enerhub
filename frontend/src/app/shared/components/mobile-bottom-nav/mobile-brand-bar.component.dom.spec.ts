// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MobileBrandBarComponent } from './mobile-brand-bar.component';

describe('MobileBrandBarComponent (DOM specs)', () => {
  let fixture: ComponentFixture<MobileBrandBarComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MobileBrandBarComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(MobileBrandBarComponent);
    fixture.detectChanges();
  });

  it('renders "اتوماسیون" text without the word «شرکت» in mobile brand bar', () => {
    const bar = fixture.nativeElement.querySelector('[data-testid="mobile-brand-bar"]') as HTMLElement;
    expect(bar).not.toBeNull();
    expect(bar.textContent).toContain('اتوماسیون');
    expect(bar.textContent).not.toContain('شرکت');
  });

  it('renders no badge by default', () => {
    const badge = fixture.nativeElement.querySelector('[data-testid="mobile-brand-badge"]');
    expect(badge).toBeNull();
  });

  it('renders the badge with text when badge input is set', () => {
    fixture.componentRef.setInput('badge', 'انبار مرکزی');
    fixture.detectChanges();

    const badge = fixture.nativeElement.querySelector('[data-testid="mobile-brand-badge"]') as HTMLElement;
    expect(badge).not.toBeNull();
    expect(badge.textContent?.trim()).toBe('انبار مرکزی');
  });

  it('has no menu button (the menu button lives in the header second row)', () => {
    expect(fixture.nativeElement.querySelector('[data-testid="mobile-brand-menu"]')).toBeNull();
  });
});
