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
import { WorkflowTaskCard } from '../../../../core/models/workflow.model';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { throwError } from 'rxjs';

describe('MyTasksComponent — delete document from the card', () => {
  let component: MyTasksComponent;
  let mockTasksService: any;
  let mockApiService: any;
  let mockPermissionService: any;
  let mockRouter: any;
  let mockToast: any;
  let mockConfirm: any;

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
    can_cancel: false,
    can_delete_document: true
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
      error: vi.fn(),
      show: vi.fn()
    };
    mockConfirm = { open: vi.fn().mockResolvedValue(true) };
    mockApiService.deleteTaskDocument = vi.fn().mockReturnValue(of({ message: 'ok' }));

    const injector = Injector.create({
      providers: [
        { provide: WorkflowTasksService, useValue: mockTasksService },
        { provide: WorkflowApiService, useValue: mockApiService },
        { provide: PermissionService, useValue: mockPermissionService },
        { provide: ActivatedRoute, useValue: { queryParams: of({ tab: 'my-tasks' }) } },
        { provide: Router, useValue: mockRouter },
        { provide: ToastService, useValue: mockToast },
        { provide: ConfirmDialogService, useValue: mockConfirm },
        { provide: CommunicationService, useValue: { isChatDrawerOpen: signal(false), isChatAvailable: signal(false) } },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: () => {} } },
        { provide: ChangeDetectorRef, useValue: { detectChanges: vi.fn(), markForCheck: vi.fn() } }
      ]
    });

    runInInjectionContext(injector, () => {
      component = new MyTasksComponent();
    });
  });

  it('asks first, deletes through the task endpoint and refreshes; cancel does nothing', async () => {
    mockConfirm.open.mockResolvedValueOnce(false);
    await component.deleteDocument(sampleCard);
    expect(mockApiService.deleteTaskDocument).not.toHaveBeenCalled();

    await component.deleteDocument(sampleCard);
    expect(mockConfirm.open).toHaveBeenCalledTimes(2);
    expect(mockApiService.deleteTaskDocument).toHaveBeenCalledWith(101);
    expect(mockTasksService.refresh).toHaveBeenCalled();
    expect(component.deletingTaskId).toBeNull();
  });

  it('a card without can_delete_document never deletes; a server refusal shows its message', async () => {
    await component.deleteDocument({ ...sampleCard, can_delete_document: false });
    expect(mockConfirm.open).not.toHaveBeenCalled();
    mockApiService.deleteTaskDocument.mockReturnValueOnce(throwError(() => ({ status: 403, error: { error: 'no' } })));
    await component.deleteDocument(sampleCard);
    expect(mockToast.show).toHaveBeenCalledWith('error', 'no');
    expect(component.deletingTaskId).toBeNull();
  });
});
