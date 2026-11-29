// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { By } from '@angular/platform-browser';
import { BehaviorSubject, Subject } from 'rxjs';

import { TaskThreadPageComponent } from './task-thread-page';
import { TaskDetail } from '../../../../../core/models/tasks.model';
import { AuthService } from '../../../../../core/auth/auth.service';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { ConnectionState, NetworkStatusService } from '../../../../../core/services/network-status.service';
import { OfflineSyncService } from '../../../../../core/services/offline-sync.service';
import { TasksService } from '../../../../../core/services/tasks.service';
import { TaskThreadComponent } from '../task-thread/task-thread';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

function makeDetail(): TaskDetail {
  return {
    id: 42,
    title: 'تحویل اسناد',
    priority: 'normal',
    source: 'menu',
    company: { id: 1, name: 'شرکت الف' },
    section: null,
    created_by: { id: 2, name: 'علی رضایی' },
    is_creator: true,
    is_closed: false,
    due_at: null,
    due_at_shamsi: '',
    created_at: '2026-11-19T08:00:00Z',
    created_at_shamsi: '۱۴۰۵/۰۸/۲۸',
    closed_at: null,
    waiting_me: true,
    my_assignment: null,
    assignments_summary: { total: 2, open: 2, waiting_me: 1 },
    conversation_id: null,
    message_id: null,
    description: '',
    needs_approval: true,
    message_text: '',
    sender_name: '',
    message_sent_at: null,
    can_open_message: false,
    message_files: [],
    events: [],
    assignments: [
      {
        id: 11,
        assignee: { id: 5, name: 'سارا محمدی' },
        state: 'submitted',
        state_fa: 'منتظر تأیید',
        holder: 'creator',
        round: 1,
        revision: 2,
        is_open: true,
        waiting_me: true,
        due_at: null,
        due_at_shamsi: '',
        started_at: null,
        submitted_at: null,
        closed_at: null,
        actions: ['approve', 'return', 'comment'],
        events: [],
      },
      {
        id: 12,
        assignee: { id: 6, name: 'رضا کریمی' },
        state: 'open',
        state_fa: 'باز',
        holder: 'assignee',
        round: 1,
        revision: 1,
        is_open: true,
        waiting_me: false,
        due_at: null,
        due_at_shamsi: '',
        started_at: null,
        submitted_at: null,
        closed_at: null,
        actions: ['comment'],
        events: [],
      },
    ],
    task_actions: ['cancel', 'set_due'],
  };
}

describe('TaskThreadPageComponent (DOM)', () => {
  let fixture: ComponentFixture<TaskThreadPageComponent>;
  let paramMap$: BehaviorSubject<any>;
  let online$: BehaviorSubject<ConnectionState>;
  let tasksServiceMock: any;
  let routerMock: any;

  async function render(id = '42', assignmentId = '12'): Promise<void> {
    paramMap$.next(convertToParamMap({ id, assignmentId }));
    fixture = TestBed.createComponent(TaskThreadPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    paramMap$ = new BehaviorSubject(convertToParamMap({ id: '42', assignmentId: '12' }));
    online$ = new BehaviorSubject<ConnectionState>('online');

    tasksServiceMock = {
      events$: new Subject<any>(),
      get: vi.fn().mockResolvedValue(makeDetail()),
      pendingActions: vi.fn().mockResolvedValue([]),
      act: vi.fn(),
    };
    routerMock = { navigate: vi.fn().mockResolvedValue(true) };

    vi.spyOn(NetworkStatusService, 'getInstance').mockReturnValue({
      get isOnline() { return online$.value === 'online'; },
      state$: online$,
    } as any);

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [TaskThreadPageComponent],
      providers: [
        { provide: TasksService, useValue: tasksServiceMock },
        { provide: ActivatedRoute, useValue: { paramMap: paramMap$.asObservable() } },
        { provide: Router, useValue: routerMock },
        { provide: NavigationHistoryService, useValue: { canGoBack: () => false, back: vi.fn() } },
        { provide: OfflineSyncService, useValue: { syncOutcome$: new Subject<any>() } },
        { provide: AuthService, useValue: { user: () => ({ id: 2, name: 'علی رضایی' }) } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('رشتهٔ مسئول مطابق مسیر را در app-task-thread نمایش می‌دهد', async () => {
    await render('42', '12');

    const threadDe = fixture.debugElement.query(By.directive(TaskThreadComponent));
    expect(threadDe).not.toBeNull();
    expect(threadDe.componentInstance.assignment().id).toBe(12);
    expect(threadDe.componentInstance.assignment().assignee.name).toBe('رضا کریمی');
  });

  it('دکمهٔ بازگشت در نبود سابقه به جزئیات کار برمی‌گردد', async () => {
    await render('42', '11');

    const backBtn = fixture.nativeElement.querySelector('[data-testid="task-thread-page-back"]') as HTMLButtonElement;
    backBtn.click();
    expect(routerMock.navigate).toHaveBeenCalledWith(['/app/tasks', 42]);
  });

  it('وقتی شناسهٔ مسئول در کار پیدا نشود حالت «کار یافت نشد» نمایش داده می‌شود', async () => {
    await render('42', '999');

    const nfEl = fixture.nativeElement.querySelector('[data-testid="task-thread-page-not-found"]') as HTMLElement;
    expect(nfEl).not.toBeNull();
    expect(nfEl.textContent).toContain('کار یافت نشد');
  });
});
