"""
ساخت پاسخ‌های JSON کارها مطابق قرارداد بخش ۴.۹ طرح کارها (شکل‌های P، F، E، A، L، D).
"""
from communications.access import can_read_conversation
from communications.models import Conversation
from workflow import engine
from workflow.serializers import _dt, _shamsi_dt
from workflow.substitutes import person

from .engine_bridge import is_company_member
from .services import OPEN_STATES, available_actions


def _can_open_message(user, task) -> bool:
    if not (task.source_message_id and task.conversation_id):
        return False
    conv = Conversation.objects.filter(pk=task.conversation_id).first()
    return conv is not None and can_read_conversation(user, conv)


def can_see_source_message(user, task) -> bool:
    """متن، فرستنده و فایل‌های پیام منبع فقط برای سازندهٔ کار و اعضای همان گفتگو (تصمیم کاربر، 19 Nov 2026)."""
    return task.created_by_id == user.pk or _can_open_message(user, task)


def file_payload(event_file) -> dict:
    att = event_file.attachment
    return {
        'id': att.pk,
        'kind': event_file.kind,
        'name': att.original_name,
        'size': att.size,
        'content_type': att.content_type,
        'duration_seconds': event_file.duration_seconds,
        'download_url': f'/api/attachments/{att.pk}/download/',
    }


def event_payload(event) -> dict:
    return {
        'id': event.pk,
        'kind': event.kind,
        'kind_fa': event.get_kind_display(),
        'actor': person(event.actor) if event.actor_id else None,
        'on_behalf_of': person(event.on_behalf_of) if event.on_behalf_of_id else None,
        'text': event.text,
        'round': event.round,
        'created_at': _dt(event.created_at),
        'created_at_shamsi': _shamsi_dt(event.created_at),
        'files': [file_payload(ef) for ef in event.files.all()],
    }


def _can_act_wf(user, wf_task_id, can_act_map=None) -> bool:
    if not wf_task_id:
        return False
    if can_act_map is not None:
        return bool(can_act_map.get(wf_task_id, False))
    return bool(engine.can_act_referral(user, wf_task_id))


def _assignment_waiting_me(user, task, assignment, *, member_checked=None, can_act_map=None) -> bool:
    if assignment.state not in OPEN_STATES or not assignment.current_wf_task_id:
        return False
    is_member = member_checked if member_checked is not None else is_company_member(user, task.company_id)
    if not is_member:
        return False
    return _can_act_wf(user, assignment.current_wf_task_id, can_act_map)


def assignment_payload(user, task, assignment, *, include_events=False, member_checked=None, can_act_map=None) -> dict:
    is_open = assignment.state in OPEN_STATES
    is_member = member_checked if member_checked is not None else is_company_member(user, task.company_id)
    can_act_current = (
        _can_act_wf(user, assignment.current_wf_task_id, can_act_map)
        if (is_open and is_member and assignment.current_wf_task_id)
        else False
    )
    data = {
        'id': assignment.pk,
        'assignee': person(assignment.assignee),
        'state': assignment.state,
        'state_fa': assignment.get_state_display(),
        'holder': assignment.holder,
        'round': assignment.round,
        'revision': assignment.revision,
        'is_open': is_open,
        'waiting_me': bool(is_open and is_member and can_act_current),
        'due_at': _dt(assignment.due_at),
        'due_at_shamsi': _shamsi_dt(assignment.due_at),
        'started_at': _dt(assignment.started_at),
        'submitted_at': _dt(assignment.submitted_at),
        'closed_at': _dt(assignment.closed_at),
        'actions': available_actions(
            user,
            task,
            assignment,
            member_checked=is_member,
            can_act_current=can_act_current,
        ),
    }
    if include_events:
        data['events'] = [event_payload(ev) for ev in assignment.events.all()]
    return data


def _visible_assignments(user, task, all_assignments, *, member_checked=None, can_act_map=None):
    if task.created_by_id == user.pk:
        return list(all_assignments)
    is_member = member_checked if member_checked is not None else is_company_member(user, task.company_id)
    out = []
    for asg in all_assignments:
        if asg.assignee_id == user.pk:
            out.append(asg)
        elif (
            is_member
            and asg.state in OPEN_STATES
            and asg.current_wf_task_id
            and _can_act_wf(user, asg.current_wf_task_id, can_act_map)
        ):
            out.append(asg)
    return out


def _pick_my_assignment(user, visible_payloads):
    own = next((a for a in visible_payloads if a['assignee'] and a['assignee']['id'] == user.pk), None)
    if own is not None:
        return own
    if len(visible_payloads) == 1:
        return visible_payloads[0]
    return None


def _base_list_payload(user, task, all_assignments, *, member_checked=None, can_act_map=None) -> tuple[dict, list]:
    vis = _visible_assignments(
        user,
        task,
        all_assignments,
        member_checked=member_checked,
        can_act_map=can_act_map,
    )
    vis_list_items = [
        assignment_payload(
            user,
            task,
            asg,
            include_events=False,
            member_checked=member_checked,
            can_act_map=can_act_map,
        )
        for asg in vis
    ]
    open_count = sum(1 for a in vis_list_items if a['is_open'])
    waiting_count = sum(1 for a in vis_list_items if a['waiting_me'])
    payload = {
        'id': task.pk,
        'title': task.title,
        'priority': task.priority,
        'source': task.source,
        'company': {'id': task.company_id, 'name': task.company.name},
        'section': {'id': task.section_id, 'name': task.section.name} if task.section_id and task.section else None,
        'created_by': person(task.created_by) if task.created_by_id else None,
        'is_creator': task.created_by_id == user.pk,
        'is_closed': task.is_closed,
        'due_at': _dt(task.due_at),
        'due_at_shamsi': _shamsi_dt(task.due_at),
        'created_at': _dt(task.created_at),
        'created_at_shamsi': _shamsi_dt(task.created_at),
        'closed_at': _dt(task.closed_at),
        'waiting_me': waiting_count > 0,
        'my_assignment': _pick_my_assignment(user, vis_list_items),
        'assignments_summary': {
            'total': len(vis_list_items),
            'open': open_count,
            'waiting_me': waiting_count,
        },
        'conversation_id': task.conversation_id,
        'message_id': task.source_message_id,
    }
    return payload, vis


def task_list_payload(user, task) -> dict:
    """شکل L برای فهرست کارها و فیلتر گفتگو."""
    member_checked = is_company_member(user, task.company_id)
    all_assignments = sorted(task.assignments.all(), key=lambda a: a.pk)
    payload, _ = _base_list_payload(user, task, all_assignments, member_checked=member_checked)
    return payload


def batch_list_payloads(user, tasks) -> list[dict]:
    """
    ساخت دسته‌ای شکل L برای فهرست کارها بدون کوئری تکراری (N+1) روی عضویت شرکت و کارتابل موتور.
    """
    if not tasks:
        return []
    from django.utils import timezone
    from workflow.models import WorkflowTask, WorkflowTaskRecipient
    from workflow.recipients import company_member_pairs, compute_recipients_batch, row_valid_on, valid_rows_q

    company_ids = list({t.company_id for t in tasks})
    pairs = company_member_pairs([user.pk], company_ids)
    member_cids = {cid for uid, cid in pairs if uid == user.pk}

    open_wf_ids = {
        asg.current_wf_task_id
        for t in tasks
        for asg in t.assignments.all()
        if asg.state in OPEN_STATES and asg.current_wf_task_id
    }
    can_act_map: dict[int, bool] = {}
    if open_wf_ids and getattr(user, 'is_active', False) and getattr(user, 'pk', None) and not getattr(user, 'is_superuser', False):
        today = timezone.localdate()
        candidate_wf_ids = set(
            WorkflowTaskRecipient.objects.filter(
                user_id=user.pk,
                task_id__in=open_wf_ids,
                task__is_open=True,
            ).filter(valid_rows_q(today)).values_list('task_id', flat=True)
        )
        if candidate_wf_ids:
            wf_tasks = list(
                WorkflowTask.objects.select_related('instance').filter(
                    pk__in=candidate_wf_ids,
                    is_open=True,
                    track=WorkflowTask.TRACK_REFERRAL,
                ).exclude(instance__status__in=engine.REFERRAL_CLOSED_STATUSES)
            )
            items = [
                (
                    wf_task.pk,
                    (None, None, wf_task.instance.company_id),
                    '',
                    '',
                    wf_task.instance.created_by_id,
                    wf_task.target_user_id,
                    wf_task.instance.allow_substitute,
                )
                for wf_task in wf_tasks
                if wf_task.target_user_id
            ]
            if items:
                recipients_by_wf = compute_recipients_batch(items, today=today)
                for wf_task in wf_tasks:
                    res = recipients_by_wf.get(wf_task.pk)
                    if not res:
                        continue
                    principals, subs, _holders = res
                    if user.pk in principals:
                        can_act_map[wf_task.pk] = True
                    else:
                        behalf = min(
                            (p for s, p, start, end in subs if s == user.pk and row_valid_on(p, start, end, today)),
                            default=None,
                        )
                        can_act_map[wf_task.pk] = behalf is not None

    out = []
    for t in tasks:
        all_assignments = sorted(t.assignments.all(), key=lambda a: a.pk)
        payload, _ = _base_list_payload(
            user,
            t,
            all_assignments,
            member_checked=(t.company_id in member_cids),
            can_act_map=can_act_map,
        )
        out.append(payload)
    return out


def task_detail_payload(user, task) -> dict:
    """شکل D برای جزئیات کار و خروجی ساخت و اقدام."""
    member_checked = is_company_member(user, task.company_id)
    all_assignments = list(
        task.assignments.select_related('assignee')
        .prefetch_related('events__actor', 'events__on_behalf_of', 'events__files__attachment')
        .order_by('id')
    )
    payload, vis = _base_list_payload(user, task, all_assignments, member_checked=member_checked)

    task_events = list(
        task.events.filter(assignment__isnull=True)
        .select_related('actor', 'on_behalf_of')
        .prefetch_related('files__attachment')
        .order_by('created_at', 'pk')
    )

    can_open_message = _can_open_message(user, task)
    show_message = task.created_by_id == user.pk or can_open_message

    any_open = any(asg.state in OPEN_STATES for asg in all_assignments)
    can_task_act = (
        task.created_by_id == user.pk
        and not getattr(user, 'is_superuser', False)
        and member_checked
        and any_open
    )

    payload.update({
        'description': task.description,
        'needs_approval': task.needs_approval,
        'message_text': task.message_text if show_message else '',
        'sender_name': task.sender_name if show_message else '',
        'message_sent_at': _dt(task.message_sent_at) if show_message else None,
        'can_open_message': can_open_message,
        'message_files': [
            {
                'id': mf.pk,
                'file_name': mf.file_name,
                'file_size': mf.file_size,
                'content_type': mf.content_type,
                'download_url': f'/api/tasks/{task.pk}/message-files/{mf.pk}/download/',
            }
            for mf in task.message_files.all()
        ] if show_message else [],
        'events': [event_payload(ev) for ev in task_events],
        'assignments': [
            assignment_payload(user, task, asg, include_events=True, member_checked=member_checked)
            for asg in vis
        ],
        'task_actions': ['cancel', 'set_due'] if can_task_act else [],
    })
    return payload
