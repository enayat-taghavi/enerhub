import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  TASK_PRIORITY_LABELS,
  TaskAssignment,
  TaskDetail,
  parseTaskHttpError,
} from '../../../../../core/models/tasks.model';
import { NavigationHistoryService } from '../../../../../core/services/navigation-history.service';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';
import { OfflineSyncService } from '../../../../../core/services/offline-sync.service';
import { TasksService } from '../../../../../core/services/tasks.service';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { CommandCenterComponent } from '../../../../../shared/components/command-center/command-center.component';
import { LoadingSkeletonComponent } from '../../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { TaskThreadComponent } from '../task-thread/task-thread';
import { isDueOverdue } from '../task-thread/task-thread.helpers';

/**
 * صفحهٔ رشتهٔ گفت‌وگو و اقدام یک مسئول کار (`/app/tasks/:id/thread/:assignmentId`).
 */
@Component({
  selector: 'app-task-thread-page',
  standalone: true,
  imports: [
    CommonModule,
    CommandCenterComponent,
    ActionButtonComponent,
    LoadingSkeletonComponent,
    TaskThreadComponent,
    SvgIconDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './task-thread-page.html',
})
export class TaskThreadPageComponent implements OnInit {
  private readonly tasksService = inject(TasksService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly navHistory = inject(NavigationHistoryService, { optional: true });
  private readonly sync = inject(OfflineSyncService, { optional: true });
  private readonly destroyRef = inject(DestroyRef);

  readonly TASK_PRIORITY_LABELS = TASK_PRIORITY_LABELS;

  readonly taskId = signal<number | null>(null);
  readonly assignmentId = signal<number | null>(null);
  readonly task = signal<TaskDetail | null>(null);
  readonly loading = signal<boolean>(true);
  readonly notFound = signal<boolean>(false);
  readonly errorMessage = signal<string>('');
  readonly isOnline = signal<boolean>(true);

  private loadSeq = 0;

  readonly assignment = computed<TaskAssignment | null>(() => {
    const t = this.task();
    const aid = this.assignmentId();
    if (!t || !aid) return null;
    return t.assignments.find((a) => a.id === aid) ?? null;
  });

  ngOnInit(): void {
    const network = NetworkStatusService.getInstance();
    this.isOnline.set(network.isOnline);
    network.state$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((state) => {
        this.isOnline.set(state === 'online');
      });

    this.tasksService.events$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev: any) => {
        const id = this.taskId();
        if (!id) return;
        const docId = ev?.doc_id !== undefined ? Number(ev.doc_id) : null;
        if (docId === null || docId === id) {
          void this.load(id, true);
        }
      });

    if (this.sync?.syncOutcome$) {
      this.sync.syncOutcome$
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((outcome) => {
          const id = this.taskId();
          if (id && 'synced' in outcome && outcome.synced > 0) {
            void this.load(id, true);
          }
        });
    }

    this.route.paramMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const tid = Number(params.get('id'));
        const aid = Number(params.get('assignmentId'));
        if (!Number.isInteger(tid) || tid <= 0 || !Number.isInteger(aid) || aid <= 0) {
          this.taskId.set(null);
          this.assignmentId.set(null);
          this.task.set(null);
          this.loading.set(false);
          this.notFound.set(true);
          this.errorMessage.set('');
          return;
        }
        this.taskId.set(tid);
        this.assignmentId.set(aid);
        void this.load(tid);
      });
  }

  async load(id: number, silent = false): Promise<void> {
    const seq = ++this.loadSeq;
    if (!silent) {
      this.loading.set(true);
      this.errorMessage.set('');
      this.notFound.set(false);
    }

    try {
      const detail = await this.tasksService.get(id);
      if (seq !== this.loadSeq) return;
      this.task.set(detail);
      const aid = this.assignmentId();
      const foundAsg = aid ? detail.assignments.some((a) => a.id === aid) : false;
      this.notFound.set(!foundAsg);
      this.errorMessage.set('');
    } catch (err: any) {
      if (seq !== this.loadSeq) return;
      const status = typeof err?.status === 'number' ? err.status : 0;
      if (status === 404) {
        this.task.set(null);
        this.notFound.set(true);
        this.errorMessage.set('');
      } else {
        const parsed = parseTaskHttpError(status, err, 'دریافت رشتهٔ کار انجام نشد.');
        this.errorMessage.set(parsed.message);
        if (!silent) {
          this.task.set(null);
        }
      }
    } finally {
      if (seq === this.loadSeq) {
        this.loading.set(false);
      }
    }
  }

  refresh(): void {
    const id = this.taskId();
    if (id) void this.load(id);
  }

  onTaskChanged(updated: TaskDetail): void {
    this.task.set(updated);
  }

  goBack(): void {
    if (this.navHistory?.canGoBack()) {
      this.navHistory.back();
    } else if (this.taskId()) {
      void this.router.navigate(['/app/tasks', this.taskId()]);
    } else {
      void this.router.navigate(['/app/tasks']);
    }
  }

  goToList(): void {
    void this.router.navigate(['/app/tasks']);
  }

  isOverdue(dueAt: string | null | undefined, closed: boolean): boolean {
    return isDueOverdue(dueAt, !closed);
  }
}
