// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Injector, runInInjectionContext, ChangeDetectorRef, ElementRef } from '@angular/core';
import { Router } from '@angular/router';

import { OfflinePendingBadgeComponent } from './offline-pending-badge.component';
import { StateService } from '../../../core/services/state.service';
import { resolveHumanSyncDetails, outboxRowTitle } from '../outbox/outbox-labels';

/**
 * رفتار صف (لغو با تأیید، فقط ردیف‌های خود کاربر، appScope ردیف) به صفحهٔ صندوق خروجی رفت:
 * modules/common/components/outbox/outbox-page.dom.spec.ts. اینجا فقط قرص سربرگ و عنوان‌های مشترک می‌ماند.
 */
describe('OfflinePendingBadgeComponent: header chip and shared labels', () => {
  let component: OfflinePendingBadgeComponent;
  let mockRouter: { navigate: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mockRouter = { navigate: vi.fn() };
    const injector = Injector.create({ providers: [{ provide: Router, useValue: mockRouter }] });
    runInInjectionContext(injector, () => {
      component = new OfflinePendingBadgeComponent(
        { nativeElement: document.createElement('div') } as ElementRef,
        { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef,
        { appState: {} } as unknown as StateService
      );
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('openOutbox navigates to the outbox page', () => {
    component.openOutbox();
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/app/outbox']);
  });

  it('the tooltip names the unreachable server, queued count and last sync time', () => {
    component.networkState = 'server-unreachable';
    component.pendingCount = 4;
    component.lastSyncTime = Date.now();
    expect(component.tooltipText).toContain('سرور در دسترس نیست');
    expect(component.tooltipText).toContain('4 مورد');
    expect(component.tooltipText).toContain('آخرین همگام‌سازی');
  });

  it('shared labels: labelFa wins; otherwise the human title comes from url and method', () => {
    expect(outboxRowTitle({ labelFa: 'هزینهٔ تنخواه', url: '/api/users/3/', method: 'DELETE' })).toBe('هزینهٔ تنخواه');
    const d = resolveHumanSyncDetails({ url: '/api/users/3/', method: 'DELETE', body: { username: 'ali' } });
    expect(d.title).toContain('حذف حساب کاربر');
    expect(resolveHumanSyncDetails({ url: '/api/zzz/', method: 'POST' }).title).toBe('ثبت اطلاعات جدید در سیستم');
  });
});
