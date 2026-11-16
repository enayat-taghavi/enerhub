// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Injector, runInInjectionContext, signal, ChangeDetectorRef } from '@angular/core';
import { of } from 'rxjs';
import { ActivatedRoute, Router } from '@angular/router';

import { MyTasksComponent } from './my-tasks';
import { WorkflowTasksService } from '../../../../core/services/workflow-tasks.service';
import { WorkflowApiService } from '../../../../core/api/workflow-api.service';
import { PermissionService } from '../../../../core/services/permission.service';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { CommunicationService } from '../../../../core/services/communication.service';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';
import { ChatTasksService } from '../../../../core/services/chat-tasks.service';
import { WorkflowTaskCard } from '../../../../core/models/workflow.model';

describe('MyTasksComponent — send_back action (R3)', () => {
  let component: MyTasksComponent;
  let mockTasksService: any;
  let mockApiService: any;
  let mockPermissionService: any;
  let mockRouter: any;
  let mockToast: any;

  const sampleCard: WorkflowTaskCard = {
    task_id: 101,
    instance_id: 201,
    revision: 1,
    workflow_key: 'expense_invoice',
    workflow_title_fa: 'گردش رسید پرداخت هزینه',
    entity_kind: 'expense_invoice',
    entity_id: 501,
    step_key: 'step_treasurer',
    step_title_fa: 'پرداخت خزانه‌دار',
    step_kind: 'approve',
    actions: ['act', 'send_back'],
    summary: { title: 'خرید تجهیزات شبکه' },
    route: '/app/accounting/finance/employee/invoices?invoice=501',
    company: { id: 1, name: 'شرکت اصلی' },
    section: { id: 10, name: 'بخش فناوری اطلاعات' },
    amount: '12500000',
    opened_at: '2026-10-24T08:00:00Z',
    opened_at_shamsi: '۱۴۰۵/۰۸/۰۲ ۰۸:۰۰',
    waiting_hours: 6,
    has_recipients: true,
    on_behalf_of: null,
    valid_from: null,
    valid_to: null,
    valid_from_shamsi: '',
    valid_to_shamsi: '',
    can_cancel: false
  };

  beforeEach(() => {
    mockTasksService = {
      tasks: signal<WorkflowTaskCard[]>([sampleCard]),
      count: signal(1),
      isStale: signal(false),
      loading: signal(false),
      loaded: signal(true),
      cachedAt: signal<number | null>(Date.now()),
      pendingTaskIds: signal<ReadonlySet<number>>(new Set()),
      notices: signal([]),
      isEmpty: signal(false),
      start: vi.fn(),
      refresh: vi.fn().mockResolvedValue(true),
      act: vi.fn().mockResolvedValue({ status: 'done', state: { instance_id: 201 } }),
      markRead: vi.fn(),
      dismissNotice: vi.fn()
    };

    mockApiService = {
      getUnassignedTasks: vi.fn().mockReturnValue(of({ count: 0, results: [], page: 1, page_size: 100 }))
    };

    mockPermissionService = {
      isSuperuser: signal(false)
    };

    mockRouter = {
      navigate: vi.fn(),
      navigateByUrl: vi.fn()
    };

    mockToast = {
      success: vi.fn(),
      info: vi.fn(),
      warning: vi.fn(),
      error: vi.fn()
    };

    const injector = Injector.create({
      providers: [
        { provide: WorkflowTasksService, useValue: mockTasksService },
        { provide: WorkflowApiService, useValue: mockApiService },
        { provide: PermissionService, useValue: mockPermissionService },
        { provide: ActivatedRoute, useValue: { queryParams: of({ tab: 'my-tasks' }) } },
        { provide: Router, useValue: mockRouter },
        { provide: ToastService, useValue: mockToast },
        { provide: CommunicationService, useValue: { isChatDrawerOpen: signal(false), isChatAvailable: signal(false) } },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: () => {} } },
        { provide: ChatTasksService, useValue: { list: vi.fn().mockResolvedValue([]), act: vi.fn(), get: vi.fn() } },
        { provide: ChangeDetectorRef, useValue: { detectChanges: vi.fn(), markForCheck: vi.fn() } }
      ]
    });

    runInInjectionContext(injector, () => {
      component = new MyTasksComponent();
    });
  });

  it('getActionLabel returns برگشت به before or send_back_to_fa', () => {
    expect(component.getActionLabel('send_back', 'approve')).toBe('برگشت به قبل');
    expect(component.getActionLabel('send_back', 'review', { send_back_to_fa: '' } as any)).toBe('برگشت به قبل');
    expect(component.getActionLabel('send_back', 'execute', { send_back_to_fa: 'مدیر' } as any)).toBe('برگشت به مدیر');
    expect(component.getActionLabel('send_back', 'review', { send_back_to_fa: 'حسابدار' } as any)).toBe('برگشت به حسابدار');
  });

  it('visible button text is one short word; mobile goes icon-only above three buttons', () => {
    expect(component.getActionShortLabel('return', 'approve')).toBe('عودت');
    expect(component.getActionShortLabel('send_back', 'execute', { send_back_to_fa: 'مدیر' } as any)).toBe('برگشت');
    expect(component.getActionShortLabel('reject', 'approve')).toBe('رد');
    expect(component.getActionShortLabel('act', 'approve')).toBe('تأیید');
    expect(component.actionsIconOnlyOnMobile({ actions: ['act', 'return', 'reject'] } as any)).toBe(false);
    expect(component.actionsIconOnlyOnMobile({ actions: ['act', 'return', 'send_back', 'reject'] } as any)).toBe(true);
    expect(component.actionsIconOnlyOnMobile({ actions: ['return', 'send_back', 'reject'], act_in_document: true } as any)).toBe(true);
  });

  it('onActionClick with send_back opens reason dialog with title, confirmLabel and calls act upon confirmation', async () => {
    component.ngOnInit();
    const card = component.filteredCards[0];

    // Clicking send_back opens reason dialog with appropriate title and confirmLabel
    component.onActionClick(card, 'send_back');
    expect(component.reasonDialogOpen).toBe(true);
    expect(component.reasonDialogTitle).toBe(`عودت به مرحلهٔ قبل: ${card.workflow_title_fa}`);
    expect(component.reasonDialogConfirmLabel).toBe('عودت');
    expect(component.reasonDialogAction).toBe('send_back');
    expect(mockTasksService.act).not.toHaveBeenCalled();

    // Confirming with reason executes act
    component.onReasonConfirmed('علت عودت به مدیر');
    expect(mockTasksService.act).toHaveBeenCalledWith(card, 'send_back', 'علت عودت به مدیر');
  });
});
