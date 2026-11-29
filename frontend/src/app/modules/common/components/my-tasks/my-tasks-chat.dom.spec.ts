// @vitest-environment jsdom
import '@angular/compiler';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { signal, ɵresolveComponentResources } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { BehaviorSubject, Subject, of } from 'rxjs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

import { MyTasksComponent } from './my-tasks';
import { WorkflowTasksService } from '../../../../core/services/workflow-tasks.service';
import { WorkflowApiService } from '../../../../core/api/workflow-api.service';
import { PermissionService } from '../../../../core/services/permission.service';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { CommunicationService } from '../../../../core/services/communication.service';
import { NavigationHistoryService } from '../../../../core/services/navigation-history.service';
import { TasksAccessService } from '../../../../core/services/tasks-access.service';
import { TasksService } from '../../../../core/services/tasks.service';
import { WorkflowTaskCard } from '../../../../core/models/workflow.model';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function taskCard(
  taskId: number,
  entityId: number,
  summary: Record<string, unknown>,
  workflowKey = 'tasks.task'
): WorkflowTaskCard {
  return {
    task_id: taskId,
    instance_id: 300 + taskId,
    revision: 3,
    workflow_key: workflowKey,
    workflow_title_fa: 'کار',
    entity_kind: workflowKey === 'tasks.task' ? 'tasks_task' : 'communications_chat_task',
    entity_id: entityId,
    step_key: 'assignee',
    step_title_fa: 'اقدام',
    step_kind: 'refer',
    actions: ['done'],
    track: 'referral',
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
    can_cancel: false,
  } as unknown as WorkflowTaskCard;
}

describe('MyTasksComponent task cards DOM Spec', () => {
  let fixture: ComponentFixture<MyTasksComponent>;
  let component: MyTasksComponent;
  let tasksSignal: any;
  let tasksService: any;
  let standaloneTasks: any;
  let router: any;
  let queryParams$: BehaviorSubject<Record<string, unknown>>;

  const normal = taskCard(1, 11, { title: 'عادی' });
  const urgent = taskCard(2, 12, { title: 'فوری', priority: 'urgent' });
  const legacy = taskCard(3, 19, { title: 'قدیمی' }, 'communications.chat_task');

  beforeAll(async () => {
    await ɵresolveComponentResources(async (url) => {
      const filename = path.basename(url);
      const filePath = path.resolve(__dirname, filename);
      if (fs.existsSync(filePath)) {
        return fs.readFileSync(filePath, 'utf-8');
      }
      return '';
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  async function setup(cards: WorkflowTaskCard[], params: Record<string, unknown> = {}): Promise<void> {
    tasksSignal = signal<WorkflowTaskCard[]>(cards);
    queryParams$ = new BehaviorSubject<Record<string, unknown>>(params);
    tasksService = {
      tasks: tasksSignal,
      count: signal(cards.length),
      isStale: signal(false),
      loading: signal(false),
      loaded: signal(true),
      cachedAt: signal<number | null>(Date.now()),
      pendingTaskIds: signal<ReadonlySet<number>>(new Set()),
      notices: signal([]),
      isEmpty: signal(cards.length === 0),
      start: vi.fn(),
      refresh: vi.fn().mockResolvedValue(true),
      act: vi.fn(),
      markRead: vi.fn(),
      dismissNotice: vi.fn(),
    };
    standaloneTasks = {
      waitingMe: signal(0),
      countsState: signal({ waiting_me: 0, open_created: 2, open_assigned: 1 }),
      events$: new Subject<any>(),
      start: vi.fn(),
      refreshCounts: vi.fn().mockResolvedValue(undefined),
      pendingCreates: vi.fn().mockResolvedValue([]),
      list: vi.fn().mockResolvedValue({ count: 0, page: 1, page_size: 30, results: [] }),
    };
    router = {
      navigate: vi.fn().mockResolvedValue(true),
      navigateByUrl: vi.fn().mockResolvedValue(true),
    };

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [MyTasksComponent],
      providers: [
        { provide: WorkflowTasksService, useValue: tasksService },
        { provide: WorkflowApiService, useValue: { getUnassignedTasks: vi.fn().mockReturnValue(of({ results: [] })) } },
        { provide: PermissionService, useValue: { isSuperuser: signal(false) } },
        { provide: ActivatedRoute, useValue: { queryParams: queryParams$.asObservable() } },
        { provide: Router, useValue: router },
        { provide: ToastService, useValue: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() } },
        { provide: CommunicationService, useValue: { isChatDrawerOpen: signal(false), isChatAvailable: signal(false) } },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: () => {} } },
        { provide: TasksAccessService, useValue: { allowed: signal(true) } },
        { provide: TasksService, useValue: standaloneTasks },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(MyTasksComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  }

  it('1. a tasks.task card shows one button «باز کردن» and no «done» button', async () => {
    await setup([normal]);
    const el = fixture.nativeElement as HTMLElement;
    const openBtns = el.querySelectorAll('[data-testid="task-card-open"]');
    expect(openBtns.length).toBe(1);
    expect(openBtns[0].textContent).toContain('باز کردن');
    expect(el.querySelector('[data-testid="chat-card-done"]')).toBeNull();
    expect(el.querySelector('textarea')).toBeNull();
    const allButtons = Array.from(el.querySelectorAll('button')).map(b => (b.textContent || '').trim());
    expect(allButtons).not.toContain('انجام شد');
  });

  it('2. clicking «باز کردن» on a tasks.task card opens /app/tasks/<entity_id>', async () => {
    await setup([normal]);
    const btn = fixture.nativeElement.querySelector('[data-testid="task-card-open"]') as HTMLButtonElement;
    btn.click();
    expect(router.navigate).toHaveBeenCalledWith(['/app/tasks', 11]);
  });

  it('3. query parameter ?chatTask=<id> redirects to /app/tasks/<id> and ignores invalid ids', async () => {
    await setup([], { chatTask: '42' });
    expect(router.navigate).toHaveBeenCalledWith(['/app/tasks', 42], { replaceUrl: true });

    router.navigate.mockClear();
    queryParams$.next({ chatTask: 'abc' });
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('4. an old communications.chat_task card also shows «باز کردن» and opens /app/tasks/<entity_id>', async () => {
    await setup([legacy]);
    const el = fixture.nativeElement as HTMLElement;
    const btn = el.querySelector('[data-testid="task-card-open"]') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.textContent).toContain('باز کردن');
    expect(el.querySelector('[data-testid="chat-card-done"]')).toBeNull();
    btn.click();
    expect(router.navigate).toHaveBeenCalledWith(['/app/tasks', 19]);
  });

  it('5. sorts urgent task cards first and loads ?tab=created via embedded TasksListPageComponent', async () => {
    await setup([normal, urgent], { tab: 'created' });
    expect(component.filteredCards.length).toBe(0);
    await vi.waitFor(() => expect(standaloneTasks.list).toHaveBeenCalledWith('created', { q: undefined, page: 1 }));
    queryParams$.next({ tab: 'my-tasks' });
    fixture.detectChanges();
    expect(component.filteredCards.map(c => c.task_id)).toEqual([2, 1]);
  });

  it('6. switches across created/assigned/closed tabs and opens reminders pages from header and tab strip', async () => {
    await setup([normal]);
    const el = fixture.nativeElement as HTMLElement;

    (el.querySelector('#my-tasks-tab-assigned') as HTMLButtonElement).click();
    fixture.detectChanges();
    await vi.waitFor(() => expect(standaloneTasks.list).toHaveBeenCalledWith('assigned', { q: undefined, page: 1 }));

    (el.querySelector('#my-tasks-tab-closed') as HTMLButtonElement).click();
    fixture.detectChanges();
    await vi.waitFor(() => expect(standaloneTasks.list).toHaveBeenCalledWith('closed', { q: undefined, page: 1 }));

    (el.querySelector('#my-tasks-tab-my-tasks') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="tasks-list-page"]')).toBeNull();
    expect(el.querySelector('[data-testid="task-card-open"]')).not.toBeNull();

    (el.querySelector('#my-tasks-tab-reminders') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.componentInstance.activeTab).toBe('reminders');
    expect(el.querySelector('[data-testid="my-tasks-embedded-reminders"]')).not.toBeNull();

    (el.querySelector('[data-testid="my-tasks-new-reminder-btn"]') as HTMLButtonElement).click();
    expect(router.navigate).toHaveBeenCalledWith(['/app/tasks/reminders/new']);
  });
});
