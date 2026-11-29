import { describe, it, expect } from 'vitest';
import { WorkflowTaskCard } from '../models/workflow.model';
import { MyTasksGroupSpec } from '../modules/module-contract';
import { groupTaskCards, taskCardCount } from './workflow-task-groups';

const card = (id: number, group: number | null, step = 'manager_ok', company = 1): WorkflowTaskCard => ({
  task_id: id, step_key: step, company: { id: company },
  summary: group === null ? {} : { task_group: { kind: 'g', id: group, title: 'x' } },
} as unknown as WorkflowTaskCard);

const specs: MyTasksGroupSpec[] = [{ kind: 'g', groupWhen: c => c.step_key !== 'draft', loadComponent: () => Promise.resolve(class {}) } as MyTasksGroupSpec];

describe('workflow task groups', () => {
  it('a group payment order with five rows counts as one task', () => {
    const tasks = [1, 2, 3, 4, 5].map(id => card(id, 7));
    expect(groupTaskCards(tasks, specs).length).toBe(1);
    expect(taskCardCount(5, tasks, specs)).toBe(1);
  });

  it('single tasks, ungroupable steps and one-row groups count one each; other companies/steps split groups', () => {
    const tasks = [card(1, null), card(2, 7, 'draft'), card(3, 8), card(4, 9), card(5, 9), card(6, 9, 'manager_ok', 2)];
    // 1 تکی، 2 مرحلهٔ گروه‌ناپذیر، 3 گروه تک‌ردیفی، 4+5 یک کارت، 6 شرکت دیگر
    expect(taskCardCount(6, tasks, specs)).toBe(5);
  });

  it('tasks beyond the loaded page count one each', () => {
    const tasks = [card(1, 7), card(2, 7)];
    expect(taskCardCount(150, tasks, specs)).toBe(149);
  });

  it('without module specs nothing is grouped', () => {
    expect(taskCardCount(2, [card(1, 7), card(2, 7)], [])).toBe(2);
  });
});
