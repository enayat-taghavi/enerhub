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
import { ModuleRegistryService } from '../../../../core/modules/module-registry.service';
import { WorkflowTaskCard } from '../../../../core/models/workflow.model';

/** کارهای هم‌گروه (task_group خلاصه) زیر کارت گروه مشارکتی ماژول؛ نام‌ها عمومی‌اند (پوسته نام ماژول نمی‌داند) */
describe('MyTasksComponent — group cards from extensions.myTasks.taskGroups', () => {
  let component: MyTasksComponent;
  let tasks: ReturnType<typeof signal<WorkflowTaskCard[]>>;
  const loader = vi.fn().mockResolvedValue(class DemoGroupCard {});

  const task = (id: number, extra: Partial<WorkflowTaskCard> = {}): WorkflowTaskCard => ({
    task_id: id, instance_id: id, revision: 1, workflow_key: 'demo_wf', workflow_title_fa: 'گردش نمونه',
    entity_kind: 'demo', entity_id: 500 + id, step_key: 'step_a', step_title_fa: 'مرحله', step_kind: 'approve',
    actions: ['act'], summary: { title: `سند ${id}` }, route: null, company: { id: 1, name: 'شرکت' }, section: null,
    amount: '100', opened_at: null, opened_at_shamsi: '', waiting_hours: 1, has_recipients: true, on_behalf_of: null,
    valid_from: null, valid_to: null, valid_from_shamsi: '', valid_to_shamsi: '', can_cancel: false, ...extra,
  });
  const inGroup = (id: number, gid: number, extra: Partial<WorkflowTaskCard> = {}) =>
    task(id, { summary: { title: `سند ${id}`, task_group: { kind: 'demo_group', id: gid, title: `گروه ${gid}` } }, ...extra });

  beforeEach(() => {
    tasks = signal<WorkflowTaskCard[]>([]);
    const injector = Injector.create({
      providers: [
        { provide: WorkflowTasksService, useValue: {
          tasks, count: signal(0), isStale: signal(false), loading: signal(false), loaded: signal(true),
          cachedAt: signal(null), pendingTaskIds: signal(new Set()), notices: signal([]), isEmpty: signal(false),
          start: vi.fn(), refresh: vi.fn(), markRead: vi.fn(), dismissNotice: vi.fn() } },
        { provide: WorkflowApiService, useValue: { getUnassignedTasks: vi.fn().mockReturnValue(of({ results: [] })) } },
        { provide: PermissionService, useValue: { isSuperuser: signal(false) } },
        { provide: ActivatedRoute, useValue: { queryParams: of({ tab: 'my-tasks' }) } },
        { provide: Router, useValue: { navigate: vi.fn(), navigateByUrl: vi.fn() } },
        { provide: ToastService, useValue: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() } },
        { provide: CommunicationService, useValue: { isChatDrawerOpen: signal(false), isChatAvailable: signal(false) } },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: () => {} } },
        { provide: ChatTasksService, useValue: { list: vi.fn().mockResolvedValue([]), act: vi.fn(), get: vi.fn() } },
        { provide: ChangeDetectorRef, useValue: { detectChanges: vi.fn(), markForCheck: vi.fn() } },
        { provide: ModuleRegistryService, useValue: { getExtensions: () => [{ moduleCode: 'demo', extension: { taskGroups: [{
          kind: 'demo_group', groupWhen: (t: WorkflowTaskCard) => t.step_key !== 'step_pay', loadComponent: loader,
        }] } }] } },
      ],
    });
    runInInjectionContext(injector, () => { component = new MyTasksComponent(); });
    component.ngOnInit();
  });

  const shape = () => component.displayItems.map(it => ('tasks' in it ? `G[${it.tasks.map(t => t.task_id).join(',')}]` : `T${it.card.task_id}`));

  it('tasks of one group, step and company sit under one group card at the first task place; others stay single', () => {
    tasks.set([task(1), inGroup(2, 7), task(3), inGroup(4, 7), inGroup(5, 8)]);
    // گروه ۸ فقط یک کار دارد و تکی می‌ماند
    expect(shape()).toEqual(['T1', 'G[2,4]', 'T3', 'T5']);
    const grp = component.displayItems[1] as any;
    expect(grp.group).toEqual({ kind: 'demo_group', id: 7, title: 'گروه 7' });
  });

  it('different steps or companies make separate groups; groupWhen keeps excluded steps single', () => {
    tasks.set([
      inGroup(1, 7), inGroup(2, 7), inGroup(3, 7, { step_key: 'step_b' }), inGroup(4, 7, { step_key: 'step_b' }),
      inGroup(5, 7, { company: { id: 2, name: 'دیگر' } }), inGroup(6, 7, { step_key: 'step_pay' }), inGroup(7, 7, { step_key: 'step_pay' }),
    ]);
    expect(shape()).toEqual(['G[1,2]', 'G[3,4]', 'T5', 'T6', 'T7']);
  });

  it('an unknown group kind (module not installed) stays single, and the company filter applies before grouping', () => {
    tasks.set([inGroup(1, 7), inGroup(2, 7, { company: { id: 2, name: 'دیگر' } }), inGroup(3, 7),
      task(4, { summary: { title: 'x', task_group: { kind: 'other', id: 1 } } }), task(5, { summary: { title: 'y', task_group: { kind: 'other', id: 1 } } })]);
    expect(shape()).toEqual(['G[1,3]', 'T2', 'T4', 'T5']);
    component.selectedCompany = '2';
    expect(shape()).toEqual(['T2']);
  });

  it('the group component is loaded lazily once per kind', async () => {
    tasks.set([inGroup(1, 7), inGroup(2, 7), inGroup(3, 9), inGroup(4, 9)]);
    const groups = component.displayItems as any[];
    expect(component.groupComponent(groups[0])).toBeNull();
    await Promise.resolve();
    await Promise.resolve();
    expect(component.groupComponent(groups[1])).not.toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('task_group is not shown as a plain summary row', () => {
    const rows = component.getSummaryEntries(inGroup(1, 7).summary);
    expect(rows.map(r => r.key)).not.toContain('task_group');
  });
});
