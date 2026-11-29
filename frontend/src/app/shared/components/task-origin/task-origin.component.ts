import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { WorkflowOriginStep, WorkflowTaskOrigin } from '../../../core/models/workflow.model';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import { faNumber } from '../../../core/utils/fa-number';

interface ReasonLine {
  who: string;
  reason: string;
}

/** نام انجام‌دهنده و مرحلهٔ مبدأ یک قدم سابقه، مثل «علی رضایی · تأیید سرپرست» */
export function originSourceText(step: WorkflowOriginStep): string {
  const who = step.actor?.name || 'سامانه';
  const where = step.action === 'submit' ? 'ثبت سند' : step.from_step_title_fa;
  return where ? `${who} · ${where}` : who;
}

/**
 * دلیل پیش‌فرض برگشتِ دوباره: وقتی همهٔ کارها برگشتی‌اند و یک دلیل دارند همان دلیل، وگرنه ''.
 * برای کار تکی [origin] و برای کارت گروه مبدأ همهٔ کارها.
 */
export function previousReturnReason(origins: ReadonlyArray<WorkflowTaskOrigin | null | undefined>): string {
  const list = origins.filter((o): o is WorkflowTaskOrigin => !!o);
  if (!list.length || list.length !== origins.length || !list.every(o => o.returned)) return '';
  const reasons = new Set(list.map(o => (o.reason || '').trim()));
  const [only] = [...reasons];
  return reasons.size === 1 ? only : '';
}

/**
 * «از کجا آمده» و دلیل برگشت کار، روی کارت «کارهای من» و کارت گروه (چند کار با هم).
 * برای چند کار: مبدأ مشترک یک بار، و دلیل‌های برگشت جدا (تکراری‌ها یک بار).
 */
@Component({
  selector: 'app-task-origin',
  standalone: true,
  imports: [SvgIconDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (source) {
      <p class="flex items-center gap-1 text-xs text-fg-muted min-w-0" data-task-origin [title]="'از: ' + source">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" appIcon="user" aria-hidden="true"></svg>
        <span class="shrink-0">از:</span>
        <span class="font-bold text-fg truncate">{{ source }}</span>
      </p>
    }
    @for (line of returned; track $index) {
      <div class="flex items-start gap-1.5 rounded-xl border border-rose-200 bg-rose-50 p-2 text-xs text-rose-800" role="note" data-task-returned>
        <span class="shrink-0 rounded-md bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">برگشتی</span>
        <span class="min-w-0 break-words line-clamp-2" [title]="'دلیل برگشت: ' + line.reason + ' — ' + line.who">
          <span class="font-bold">دلیل:</span> {{ line.reason }} <span class="text-rose-600">({{ line.who }})</span>
        </span>
      </div>
    }
    @for (line of priorReturns; track $index) {
      <div class="flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900" role="note" data-task-prior-return>
        <span class="shrink-0 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 border border-amber-200">اصلاح‌شده</span>
        <span class="min-w-0 break-words line-clamp-2" [title]="'دلیل عودت قبلی: ' + line.reason + ' — ' + line.who">
          <span class="font-bold">عودت قبلی:</span> {{ line.reason }} <span class="text-amber-700">({{ line.who }})</span>
        </span>
      </div>
    }
  `,
  host: { class: 'flex flex-col gap-1.5 empty:hidden' },
})
export class TaskOriginComponent {
  source = '';
  returned: ReasonLine[] = [];
  priorReturns: ReasonLine[] = [];

  /** مبدأ کارها؛ null و undefined (نسخهٔ کهنه یا ارجاع) نادیده گرفته می‌شوند */
  @Input({ required: true }) set origins(value: ReadonlyArray<WorkflowTaskOrigin | null | undefined> | null) {
    const list = (value ?? []).filter((o): o is WorkflowTaskOrigin => !!o);
    const sources = new Set(list.map(originSourceText));
    this.source = sources.size === 1 ? [...sources][0] : sources.size > 1 ? `${faNumber(sources.size)} مبدأ` : '';
    this.returned = distinctLines(list.filter(o => o.returned));
    this.priorReturns = distinctLines(list.map(o => o.prior_return).filter((p): p is WorkflowOriginStep => !!p));
  }
}

function distinctLines(steps: WorkflowOriginStep[]): ReasonLine[] {
  const seen = new Set<string>();
  const lines: ReasonLine[] = [];
  for (const s of steps) {
    const line = { who: s.actor?.name || 'سامانه', reason: (s.reason || '').trim() || 'بدون دلیل' };
    const key = `${line.who}\u0000${line.reason}`;
    if (!seen.has(key)) {
      seen.add(key);
      lines.push(line);
    }
  }
  return lines;
}
