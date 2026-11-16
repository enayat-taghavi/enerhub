import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { WorkflowTaskOrigin } from '../../../core/models/workflow.model';
import { TaskOriginComponent, previousReturnReason } from './task-origin.component';
import { WorkflowReasonDialogComponent } from '../workflow-reason-dialog/workflow-reason-dialog.component';

function origin(over: Partial<WorkflowTaskOrigin> = {}): WorkflowTaskOrigin {
  return {
    action: 'act', actor: { id: 1, name: 'علی' }, from_step_title_fa: 'تأیید مدیر', at_shamsi: '', reason: '',
    returned: false, prior_return: null, ...over,
  };
}

function render(origins: (WorkflowTaskOrigin | null)[]): HTMLElement {
  const fixture = TestBed.createComponent(TaskOriginComponent);
  fixture.componentRef.setInput('origins', origins);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('TaskOriginComponent', () => {
  it('shows the sender and step, nothing about return for a normal hand-off', () => {
    const el = render([origin()]);
    expect(el.querySelector('[data-task-origin]')?.textContent).toContain('علی · تأیید مدیر');
    expect(el.querySelector('[data-task-returned]')).toBeNull();
  });

  it('shows submit as «ثبت سند»', () => {
    const el = render([origin({ action: 'submit', from_step_title_fa: '' })]);
    expect(el.querySelector('[data-task-origin]')?.textContent).toContain('علی · ثبت سند');
  });

  it('shows the return badge and reason for a sent-back task', () => {
    const el = render([origin({ action: 'send_back', returned: true, reason: 'مبلغ اشتباه' })]);
    const box = el.querySelector('[data-task-returned]');
    expect(box?.textContent).toContain('برگشتی');
    expect(box?.textContent).toContain('مبلغ اشتباه');
  });

  it('shows the prior return reason after resubmission', () => {
    const prior = { action: 'return', actor: { id: 2, name: 'مریم' }, from_step_title_fa: 'بررسی', at_shamsi: '', reason: 'پیوست ندارد' };
    const el = render([origin({ action: 'submit', prior_return: prior })]);
    expect(el.querySelector('[data-task-prior-return]')?.textContent).toContain('پیوست ندارد');
  });

  it('groups: one shared source once, repeated reasons once, null origins ignored', () => {
    const back = origin({ action: 'send_back', returned: true, reason: 'ناقص' });
    const el = render([back, { ...back }, null]);
    expect(el.querySelector('[data-task-origin]')?.textContent).toContain('علی · تأیید مدیر');
    expect(el.querySelectorAll('[data-task-returned]').length).toBe(1);
  });

  it('previousReturnReason: only a returned task, one shared reason', () => {
    const back = origin({ action: 'send_back', returned: true, reason: ' ناقص ' });
    expect(previousReturnReason([back])).toBe('ناقص');
    expect(previousReturnReason([back, { ...back }])).toBe('ناقص');
    expect(previousReturnReason([origin()])).toBe('');
    expect(previousReturnReason([back, { ...back, reason: 'دیگر' }])).toBe('');
    expect(previousReturnReason([back, origin()])).toBe('');
    expect(previousReturnReason([back, null])).toBe('');
    expect(previousReturnReason([])).toBe('');
  });

  it('reason dialog opens with the initial reason and the user can still change it', () => {
    const fixture = TestBed.createComponent(WorkflowReasonDialogComponent);
    fixture.componentRef.setInput('initialReason', 'مبلغ اشتباه');
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    expect(fixture.componentInstance.reason).toBe('مبلغ اشتباه');
    fixture.componentRef.setInput('initialReason', '');
    fixture.componentRef.setInput('open', false);
    fixture.detectChanges();
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    expect(fixture.componentInstance.reason).toBe('');
  });

  it('renders nothing without origins', () => {
    const el = render([null]);
    expect(el.querySelector('[data-task-origin]')).toBeNull();
    expect(el.children.length).toBe(0);
  });
});
