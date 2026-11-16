// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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

function chatCard(taskId: number, entityId: number, summary: Record<string, unknown>): WorkflowTaskCard {
  return {
    task_id: taskId,
    instance_id: 300 + taskId,
    revision: 3,
    workflow_key: 'communications.chat_task',
    workflow_title_fa: 'کار چت',
    entity_kind: 'chat_task',
    entity_id: entityId,
    step_key: 'assignee',
    step_title_fa: 'اقدام',
    step_kind: 'assignee',
    actions: ['done'],
    summary,
    route: '',
    company: { id: 1, name: 'شرکت اصلی' },
    section: null,
    amount: null,
    opened_at: '2026-11-07T08:00:00Z',
    opened_at_shamsi: '',
    waiting_hours: 1,
    has_recipients: true,
    on_behalf_of: null,
    valid_from: null,
    valid_to: null,
    valid_from_shamsi: '',
    valid_to_shamsi: '',
    can_cancel: false
  } as unknown as WorkflowTaskCard;
}

describe('MyTasksComponent chat tasks DOM Spec', () => {
  let component: MyTasksComponent;
  let tasksSignal: any;
  let tasksService: any;
  let chatTasks: any;
  let toast: any;
  const normal = chatCard(1, 11, { title: 'عادی' });
  const urgent = chatCard(2, 12, { title: 'فوری', priority: 'urgent' });

  function build(params: Record<string, unknown> = {}): void {
    tasksSignal = signal<WorkflowTaskCard[]>([normal, urgent]);
    tasksService = {
      tasks: tasksSignal,
      count: signal(2),
      isStale: signal(false),
      loading: signal(false),
      loaded: signal(true),
      cachedAt: signal<number | null>(Date.now()),
      pendingTaskIds: signal<ReadonlySet<number>>(new Set()),
      notices: signal([]),
      isEmpty: signal(false),
      start: vi.fn(),
      refresh: vi.fn().mockResolvedValue(true),
      act: vi.fn(),
      markRead: vi.fn(),
      dismissNotice: vi.fn()
    };
    chatTasks = { list: vi.fn().mockResolvedValue([]), act: vi.fn().mockResolvedValue({}), get: vi.fn() };
    toast = { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() };
    const injector = Injector.create({
      providers: [
        { provide: WorkflowTasksService, useValue: tasksService },
        { provide: WorkflowApiService, useValue: { getUnassignedTasks: vi.fn().mockReturnValue(of({ results: [] })) } },
        { provide: PermissionService, useValue: { isSuperuser: signal(false) } },
        { provide: ActivatedRoute, useValue: { queryParams: of(params) } },
        { provide: Router, useValue: { navigate: vi.fn(), navigateByUrl: vi.fn() } },
        { provide: ToastService, useValue: toast },
        { provide: CommunicationService, useValue: { isChatDrawerOpen: signal(false), isChatAvailable: signal(false) } },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: () => {} } },
        { provide: ChatTasksService, useValue: chatTasks },
        { provide: ChangeDetectorRef, useValue: { detectChanges: vi.fn(), markForCheck: vi.fn() } }
      ]
    });
    runInInjectionContext(injector, () => {
      component = new MyTasksComponent();
    });
  }

  beforeEach(() => build());

  afterEach(() => {
    // remove the own-property override so jsdom's default (online) getter applies again
    delete (navigator as any).onLine;
    component.ngOnDestroy();
  });

  it('sorts the urgent chat card first', () => {
    expect(component.filteredCards.map(c => c.task_id)).toEqual([2, 1]);
    expect(component.isUrgent(urgent)).toBe(true);
    expect(component.isUrgent(normal)).toBe(false);
  });

  it("onChatAction 'done' calls chatTasks.act with branch/revision and refreshes", async () => {
    component.replyText[normal.task_id] = 'انجام شد';
    component.onChatAction(normal, 'done');
    await vi.waitFor(() => expect(tasksService.refresh).toHaveBeenCalled());
    expect(chatTasks.act).toHaveBeenCalledWith(11, 'done', { branchId: 1, reason: 'انجام شد', revision: 3 });
    expect(toast.success).toHaveBeenCalledWith('کار انجام شد');
  });

  it("onChatAction 'done' without a reply passes an empty reason", async () => {
    component.onChatAction(normal, 'done');
    await vi.waitFor(() => expect(chatTasks.act).toHaveBeenCalled());
    expect(chatTasks.act).toHaveBeenCalledWith(11, 'done', { branchId: 1, reason: '', revision: 3 });
  });

  it("'decline' opens the reason dialog first, then acts with the reason", async () => {
    component.onChatAction(normal, 'decline');
    expect(component.reasonDialogOpen).toBe(true);
    expect(chatTasks.act).not.toHaveBeenCalled();
    component.onReasonConfirmed('x');
    await vi.waitFor(() => expect(chatTasks.act).toHaveBeenCalled());
    expect(chatTasks.act).toHaveBeenCalledWith(11, 'decline', { branchId: 1, reason: 'x', revision: 3 });
    await vi.waitFor(() => expect(tasksService.refresh).toHaveBeenCalled());
    expect(component.reasonDialogOpen).toBe(false);
  });

  it('offline: warns and does not call act', () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    component.onChatAction(normal, 'done');
    expect(toast.warning).toHaveBeenCalledWith('اقدام روی کار نیاز به اتصال به اینترنت دارد');
    expect(chatTasks.act).not.toHaveBeenCalled();
  });

  it('?tab=created loads the created list', async () => {
    build({ tab: 'created' });
    component.ngOnInit();
    await vi.waitFor(() => expect(chatTasks.list).toHaveBeenCalledWith({ role: 'created' }));
    expect(component.activeTab).toBe('created');
  });

  it('?chatTask=5 sets detailTaskId', () => {
    build({ chatTask: '5' });
    component.ngOnInit();
    expect(component.detailTaskId).toBe(5);
  });

  it('ignores an invalid chatTask param', () => {
    build({ chatTask: 'abc' });
    component.ngOnInit();
    expect(component.detailTaskId).toBeNull();
  });
});
