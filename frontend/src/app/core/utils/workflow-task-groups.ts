import { WorkflowTaskCard, WorkflowTaskGroupRef } from '../models/workflow.model';
import { MyTasksGroupSpec } from '../modules/module-contract';

/** کارت گروه: کارهای هم‌گروه زیر کامپوننت مشارکتی ماژول */
export interface MyTasksGroupItem {
  key: string;
  spec: MyTasksGroupSpec;
  group: WorkflowTaskGroupRef;
  tasks: WorkflowTaskCard[];
}

/** یک خانهٔ فهرست «کارهای من»: یک کار تکی یا یک کارت گروه */
export type MyTasksItem = { key: string; card: WorkflowTaskCard } | MyTasksGroupItem;

/**
 * کارها با کارهای هم‌گروه (همان `task_group`، مرحله و شرکت) جمع‌شده زیر یک کارت گروه، سر جای نخستین کارشان؛
 * گروه کمتر از `minTasks` کار و کارهای دیگر تکی می‌مانند. هم فهرست «کارهای من» و هم شمارنده‌ها از همین می‌خوانند.
 */
export function groupTaskCards(cards: readonly WorkflowTaskCard[], specs: readonly MyTasksGroupSpec[]): MyTasksItem[] {
  const groups = new Map<string, MyTasksGroupItem>();
  const items: MyTasksItem[] = [];
  for (const card of cards) {
    const ref = card.summary?.['task_group'] as WorkflowTaskGroupRef | undefined;
    const spec = ref && ref.kind ? specs.find(s => s.kind === ref.kind) : undefined;
    if (!ref || !spec || (spec.groupWhen && !spec.groupWhen(card))) {
      items.push({ key: `task:${card.task_id}`, card });
      continue;
    }
    const gkey = `group:${ref.kind}:${ref.id}:${card.step_key}:${card.company?.id ?? ''}`;
    let grp = groups.get(gkey);
    if (!grp) {
      grp = { key: gkey, spec, group: ref, tasks: [] };
      groups.set(gkey, grp);
      items.push(grp);
    }
    grp.tasks.push(card);
  }
  // گروه کوچک‌تر از minTasks: کارهایش سر جای همان گروه تکی می‌آیند
  return items.flatMap(it => ('tasks' in it && it.tasks.length < (it.spec.minTasks ?? 2))
    ? it.tasks.map(card => ({ key: `task:${card.task_id}`, card }))
    : [it]);
}

/**
 * شمار کارت‌های «کارهای من»: هر کارت گروه یک کار. کارهای بارشده با همان گروه‌بندی صفحه شمرده می‌شوند و
 * کارهایی که سرور فرستاده ولی در صفحهٔ بارشده نیستند (بیش از سقف صفحه) هر کدام یکی.
 */
export function taskCardCount(total: number, loaded: readonly WorkflowTaskCard[], specs: readonly MyTasksGroupSpec[]): number {
  return Math.max(0, total - loaded.length) + groupTaskCards(loaded, specs).length;
}
