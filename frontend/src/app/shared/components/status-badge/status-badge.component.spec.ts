// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { StatusBadgeComponent } from './status-badge.component';
import { getModuleRegistry } from '../../../core/modules/module-registry.service';
import { statusLabel } from '../../../core/modules/status-sets';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('StatusBadgeComponent (statusSets extension)', () => {
  let fixture: ComponentFixture<StatusBadgeComponent>;
  let component: StatusBadgeComponent;

  beforeEach(async () => {
    getModuleRegistry().registerModule({
      code: 'status_test',
      titleFa: 'آزمون',
      icon: 'check',
      routePrefix: '/app/status-test',
      defaultRoute: '/app/status-test',
      extensions: {
        statusSets: {
          test_domain: {
            settled_outside: { label: 'پرداخت بیرونی', color: 'emerald', title: 'تأییدشده، پرداخت بیرون از سامانه' },
            rejected: { label: 'رد شده', color: 'rose' },
          },
        },
      },
    } as any);
    await TestBed.configureTestingModule({ imports: [StatusBadgeComponent] }).compileComponents();
    fixture = TestBed.createComponent(StatusBadgeComponent);
    component = fixture.componentInstance;
  });

  it('reads the short label, colour and full title from the module domain', () => {
    component.domain = 'test_domain';
    component.status = 'settled_outside';
    fixture.detectChanges();
    const span = fixture.nativeElement.querySelector('span') as HTMLElement;
    expect(span.textContent).toContain('پرداخت بیرونی');
    expect(span.getAttribute('title')).toBe('تأییدشده، پرداخت بیرون از سامانه');
    expect(span.className).toContain('text-emerald-700');
  });

  it('custom label and colour win over the domain', () => {
    component.domain = 'test_domain';
    component.status = 'rejected';
    component.label = 'سفارشی';
    component.color = 'purple';
    fixture.detectChanges();
    const span = fixture.nativeElement.querySelector('span') as HTMLElement;
    expect(span.textContent).toContain('سفارشی');
    expect(span.className).toContain('text-purple-700');
  });

  it('unknown status shows the raw key in slate; helper falls back the same way', () => {
    component.domain = 'test_domain';
    component.status = 'odd_state';
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('odd_state');
    expect(statusLabel('test_domain', 'rejected')).toBe('رد شده');
    expect(statusLabel('missing', null)).toBe('—');
  });
});
