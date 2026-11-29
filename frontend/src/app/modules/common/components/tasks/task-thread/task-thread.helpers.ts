import {
  TASK_ACTION_LABELS,
  TASK_STATE_LABELS,
  TaskAction,
  TaskAssignment,
  TaskAssignmentState,
  TaskDetail,
  TaskFile,
} from '../../../../../core/models/tasks.model';
import { faNumber } from '../../../../../core/utils/fa-number';

export const TASK_STATE_BADGE_CLASSES: Record<TaskAssignmentState, string> = {
  open: 'bg-sky-50 text-sky-700 border-sky-200/80',
  in_progress: 'bg-indigo-50 text-indigo-700 border-indigo-200/80',
  returned: 'bg-amber-50 text-amber-800 border-amber-200/80',
  submitted: 'bg-purple-50 text-purple-700 border-purple-200/80',
  info_requested: 'bg-amber-50 text-amber-800 border-amber-200/80',
  approved: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
  done: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
  declined: 'bg-rose-50 text-rose-700 border-rose-200/80',
  cancelled: 'bg-slate-100 text-slate-600 border-slate-200',
};

export function stateBadgeClass(state: TaskAssignmentState): string {
  return TASK_STATE_BADGE_CLASSES[state] || 'bg-slate-100 text-slate-700 border-slate-200';
}

export function stateLabel(asg: TaskAssignment): string {
  return asg.state_fa || TASK_STATE_LABELS[asg.state] || asg.state;
}

export function holderLabel(asg: TaskAssignment, task: TaskDetail): string {
  if (!asg.is_open) return '';
  if (asg.waiting_me) return 'نوبت شما';
  if (asg.holder === 'creator') {
    return task.created_by?.name ? `نوبت ${task.created_by.name}` : 'نوبت ایجادکننده';
  }
  if (asg.holder === 'assignee') {
    return asg.assignee?.name ? `نوبت ${asg.assignee.name}` : 'نوبت مسئول';
  }
  return '';
}

export function isDueOverdue(dueAt: string | null | undefined, isOpenOrNotClosed: boolean): boolean {
  if (!isOpenOrNotClosed || !dueAt) return false;
  const ts = Date.parse(dueAt);
  return Number.isFinite(ts) && ts < Date.now();
}

export function requiresCreatorApproval(task: TaskDetail, asg: TaskAssignment): boolean {
  return Boolean(task.needs_approval && asg.assignee?.id !== task.created_by?.id);
}

export function taskActionLabel(action: TaskAction, task: TaskDetail, asg: TaskAssignment): string {
  if (action === 'submit' && !requiresCreatorApproval(task, asg)) {
    return 'انجام شد';
  }
  return TASK_ACTION_LABELS[action] || action;
}

export function formatFaCount(n: number): string {
  return faNumber(n);
}

export function isVoiceTaskFile(file: TaskFile): boolean {
  return file.kind === 'voice';
}
