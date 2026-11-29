"""
انتقال داده‌های کارهای پیشین چت به ساختار مستقل (تخصیص‌ها، رویدادها و کلید گردش تازه).
گام ۴ از بخش ۴.۱۲ طرح کارها.
"""
from django.db import migrations
from django.utils import timezone

OLD_WORKFLOW_KEY = 'communications.chat_task'
NEW_WORKFLOW_KEY = 'tasks.task'
OLD_ENTITY_KIND = 'communications_chat_task'
NEW_ENTITY_KIND = 'tasks_task'
CLOSED_STATES = ('approved', 'done', 'declined', 'cancelled')


def _map_state(wt):
    if wt.is_open:
        return ('in_progress' if wt.started_at else 'open'), 'assignee', wt.pk, None
    if wt.outcome == 'acted':
        state = 'done'
    elif wt.outcome == 'declined':
        state = 'declined'
    elif wt.outcome == 'cancelled':
        state = 'cancelled'
    else:
        state = 'cancelled'
    return state, '', None, wt.closed_at


def _closing_event_kind(outcome):
    if outcome == 'acted':
        return 'submitted'
    if outcome == 'declined':
        return 'declined'
    return 'cancelled'


def forward(apps, schema_editor):
    Task = apps.get_model('tasks', 'Task')
    TaskAssignment = apps.get_model('tasks', 'TaskAssignment')
    TaskEvent = apps.get_model('tasks', 'TaskEvent')
    WorkflowInstance = apps.get_model('workflow', 'WorkflowInstance')
    WorkflowTask = apps.get_model('workflow', 'WorkflowTask')
    WorkflowPolicy = apps.get_model('workflow', 'WorkflowPolicy')
    WorkflowThreshold = apps.get_model('workflow', 'WorkflowThreshold')

    for inst in WorkflowInstance.objects.filter(workflow_key=OLD_WORKFLOW_KEY).order_by('pk'):
        summary = dict(inst.summary or {})
        summary['task_id'] = inst.entity_id
        inst.workflow_key = NEW_WORKFLOW_KEY
        inst.entity_kind = NEW_ENTITY_KIND
        inst.summary = summary
        inst.save(update_fields=['workflow_key', 'entity_kind', 'summary'])

    for policy in WorkflowPolicy.objects.filter(workflow_key=OLD_WORKFLOW_KEY).order_by('pk'):
        if not WorkflowPolicy.objects.filter(company_id=policy.company_id, workflow_key=NEW_WORKFLOW_KEY).exists():
            policy.workflow_key = NEW_WORKFLOW_KEY
            policy.save(update_fields=['workflow_key'])

    for threshold in WorkflowThreshold.objects.filter(workflow_key=OLD_WORKFLOW_KEY).order_by('pk'):
        conflict = WorkflowThreshold.objects.filter(
            workflow_key=NEW_WORKFLOW_KEY,
            step_key=threshold.step_key,
            company_id=threshold.company_id,
            section_id=threshold.section_id,
        ).exists()
        if not conflict:
            threshold.workflow_key = NEW_WORKFLOW_KEY
            threshold.save(update_fields=['workflow_key'])

    assigned_task_ids = TaskAssignment.objects.values_list('task_id', flat=True)
    for task in Task.objects.exclude(pk__in=assigned_task_ids).order_by('pk'):
        if not TaskEvent.objects.filter(task_id=task.pk, assignment__isnull=True, kind='created').exists():
            TaskEvent.objects.create(
                task_id=task.pk,
                assignment=None,
                actor_id=task.created_by_id,
                kind='created',
                text=task.description or '',
                round=1,
                created_at=task.created_at,
            )

        inst = WorkflowInstance.objects.filter(
            workflow_key=NEW_WORKFLOW_KEY,
            entity_kind=NEW_ENTITY_KIND,
            entity_id=task.pk,
        ).first()
        if inst is None:
            continue

        root_tasks = list(
            WorkflowTask.objects.filter(
                instance_id=inst.pk,
                track='referral',
                parent_task__isnull=True,
                step_kind='refer',
            ).order_by('opened_at', 'id')
        )

        # One assignment per assignee (task_assignment_unique): keep the open root referral when the
        # same person was referred more than once, otherwise the latest one, so an open workflow task
        # is never left without its assignment.
        chosen = {}
        for wt in root_tasks:
            if not wt.target_user_id:
                continue
            prev = chosen.get(wt.target_user_id)
            if prev is None or wt.is_open or not prev.is_open:
                chosen[wt.target_user_id] = wt
        chosen_ids = {wt.pk for wt in chosen.values()}

        created_assignments = []
        for wt in root_tasks:
            if wt.pk not in chosen_ids:
                continue
            state, holder, current_wf_task_id, closed_at = _map_state(wt)
            assignment = TaskAssignment.objects.create(
                task_id=task.pk,
                assignee_id=wt.target_user_id,
                state=state,
                holder=holder,
                round=1,
                revision=0,
                current_wf_task_id=current_wf_task_id,
                root_wf_task_id=wt.pk,
                due_at=wt.due_at,
                started_at=wt.started_at,
                closed_at=closed_at,
                created_at=wt.opened_at or task.created_at,
            )
            created_assignments.append(assignment)

            if wt.started_at is not None:
                TaskEvent.objects.create(
                    task_id=task.pk,
                    assignment=assignment,
                    actor_id=wt.target_user_id,
                    kind='started',
                    text='',
                    round=1,
                    wf_task_id=wt.pk,
                    created_at=wt.started_at,
                )

            if not wt.is_open:
                TaskEvent.objects.create(
                    task_id=task.pk,
                    assignment=assignment,
                    actor_id=wt.closed_by_id,
                    kind=_closing_event_kind(wt.outcome),
                    text=wt.reply or '',
                    round=1,
                    wf_task_id=wt.pk,
                    created_at=wt.closed_at or wt.opened_at or task.created_at,
                )

        if created_assignments and all(a.state in CLOSED_STATES for a in created_assignments):
            closed_times = [a.closed_at for a in created_assignments if a.closed_at is not None]
            task.is_closed = True
            task.closed_at = max(closed_times) if closed_times else timezone.now()
            task.save(update_fields=['is_closed', 'closed_at'])
        elif task.is_closed or task.closed_at is not None:
            task.is_closed = False
            task.closed_at = None
            task.save(update_fields=['is_closed', 'closed_at'])


def backward(apps, schema_editor):
    WorkflowInstance = apps.get_model('workflow', 'WorkflowInstance')
    WorkflowPolicy = apps.get_model('workflow', 'WorkflowPolicy')
    WorkflowThreshold = apps.get_model('workflow', 'WorkflowThreshold')

    for inst in WorkflowInstance.objects.filter(workflow_key=NEW_WORKFLOW_KEY).order_by('pk'):
        summary = dict(inst.summary or {})
        summary.pop('task_id', None)
        inst.workflow_key = OLD_WORKFLOW_KEY
        inst.entity_kind = OLD_ENTITY_KIND
        inst.summary = summary
        inst.save(update_fields=['workflow_key', 'entity_kind', 'summary'])

    for policy in WorkflowPolicy.objects.filter(workflow_key=NEW_WORKFLOW_KEY).order_by('pk'):
        if not WorkflowPolicy.objects.filter(company_id=policy.company_id, workflow_key=OLD_WORKFLOW_KEY).exists():
            policy.workflow_key = OLD_WORKFLOW_KEY
            policy.save(update_fields=['workflow_key'])

    for threshold in WorkflowThreshold.objects.filter(workflow_key=NEW_WORKFLOW_KEY).order_by('pk'):
        conflict = WorkflowThreshold.objects.filter(
            workflow_key=OLD_WORKFLOW_KEY,
            step_key=threshold.step_key,
            company_id=threshold.company_id,
            section_id=threshold.section_id,
        ).exists()
        if not conflict:
            threshold.workflow_key = OLD_WORKFLOW_KEY
            threshold.save(update_fields=['workflow_key'])


class Migration(migrations.Migration):

    dependencies = [
        ('tasks', '0002_standalone'),
        ('workflow', '0005_chat_task'),
    ]

    operations = [
        migrations.RunPython(forward, backward),
    ]
