"""
موتور گردش کار هسته (طرح ۲.۳-الف): ارسال، اقدام، عودت، رد، لغو و دیدن سند از راه کار.

قاعده‌ها:
- ص۷ طرح ۳.۶: سند بی‌بخش با company_field «سطح شرکت» است (نمونه با section=None)؛ همهٔ قاعده‌ها روی زنجیرهٔ
  (None, None, company_id) یعنی فقط انتساب‌های سطح شرکت کار می‌کنند. ص۸: قلاب required مرحلهٔ «تأیید».
- ت۳: دریافت‌کننده = نقش مرحله در بخش ∩ مجوز مرحله در همان بخش − ثبت‌کننده؛ مدیر کل دریافت‌کننده نیست و از
  طرح نبودن نفر (بند ۴-۱) روی سند شرکت اقدام و ارجاع نمی‌کند (403 superuser_view_only؛ as_superuser فقط سابقهٔ
  قدیم). مرحلهٔ creator_may_act یا تنظیم دوسطحی «تأیید سند خود» ثبت‌کننده را کم نمی‌کند.
- ت۶ (فقط مرحله‌های «تأیید»): ۱. سقف، ۲. سطح ثبت‌کننده (هنگام ارسال، در skip_plan).
- طرح نبودن نفر (بند ۴-۳): مرحلهٔ بی‌دریافت‌کنندهٔ اصلی با تنظیم مؤثر (policy.missing_action) رد می‌شود
  (no_recipient یا no_second_approval) یا منتظر می‌ماند (wait_reason و خبر انتظار)؛ کار forced هرگز رد نمی‌شود.
  رد شدن مرحلهٔ پرداخت = پایان با settled_outside.
- ت۸: عودت و رد با دلیل؛ لغو فقط به دست ثبت‌کننده و پیش از اقدام نفر دیگر.
- ت۱۳: هر اقدام در transaction.atomic با select_for_update روی نمونه و کار (به همین ترتیب) و سنجش revision.
- ت۱۵: نمونهٔ باز با نسخهٔ قدیم پیش از هر اقدام به نسخهٔ تازه برده می‌شود.

قرارداد سابقه (WorkflowStep): هر جابه‌جایی یک ردیف دارد. مرحله‌هایی که در همان جابه‌جایی رد شدند در `skipped`
همان ردیف می‌آیند: ردیف submit رد شدن‌های قاعدهٔ ۱ و ۲ (به ترتیب مرحله) و سپس رد شدن‌های رسیدن (قاعدهٔ ۳)؛
ردیف act رد شدن‌های رسیدن پس از اقدام؛ ردیف auto رد شدن‌های تغییر نسخه. مرحله‌های skip_plan هنگام عبور بعدی
دوباره ثبت نمی‌شوند (یک بار در ردیف submit ثبت شده‌اند). to_step کلید مرحلهٔ رسیده یا وضعیت پایانی است.
"""
import json
import logging
from decimal import Decimal

from django.core.serializers.json import DjangoJSONEncoder
from django.db import IntegrityError, transaction
from django.db.models import Exists, OuterRef, Q
from django.utils import timezone

from companies.models import Project, ProjectSection, section_role_ranks
from platform_core.registry import contributions, is_entity_locked, resolve_entity

from . import events
from .errors import ReasonRequired, TaskAlreadyDone, WorkflowError, WorkflowPermissionDenied, WorkflowStateError
from .models import (
    WorkflowInstance, WorkflowStep, WorkflowTask, WorkflowTaskRecipient, WorkflowThreshold,
)
from .recipients import (
    clear_task_recipients, company_member_pairs, compute_recipients_batch, creator_rank as _creator_rank,
    row_valid_on, scope_triplet, sync_task_recipients, valid_rows_q,
)
from .registry import (
    ACT, APPROVE, CANCELLED, COMPLETED, REFER, REFERRAL_KINDS, REJECT, REJECTED, RETURN, RETURNED, SEND_BACK,
    SETTLED_OUTSIDE, SKIP, get_spec, workflow_specs,
)

logger = logging.getLogger(__name__)

# کدهای دلیل رد شدن مرحله (ت۱۴)
SKIP_THRESHOLD = 'threshold'
SKIP_CREATOR_LEVEL = 'creator_level'
SKIP_NO_RECIPIENT = 'no_recipient'
SKIP_NO_SECOND_APPROVAL = 'no_second_approval'
SKIP_VERSION_REMOVED = 'version_removed'
SKIP_NOT_REQUIRED = 'not_required'
SKIP_PAYMENT_OUTSIDE = 'payment_outside'

RESTARTABLE = (WorkflowInstance.RETURNED, WorkflowInstance.CANCELLED)


# ─── کمکی‌ها ───────────────────────────────────────────────────────────────────

class _Ctx:
    """
    دادهٔ مشترک یک اقدام: اعلام، سند، بخش (با پروژه)، پروژه (برای سند سطح پروژه؛ وگرنه از بخش)، شرکت و کش رتبه‌ها و بسته‌ها.
    """

    def __init__(self, spec, obj, section, company_id=None, project=None):
        self.spec = spec
        self.obj = obj
        self.section = section
        self.project = section.project if section is not None else project
        self.company_id = (section.project.company_id if section is not None
                           else (project.company_id if project is not None else company_id))
        self._ranks = None
        self._bundles = None
        self._policy = None

    @property
    def policy(self):
        """تنظیم مؤثر نبودن نفر و تأیید خود برای (شرکت، گردش) این سند؛ یک بار در هر اقدام."""
        if self._policy is None:
            from .policy import effective_policy
            self._policy = effective_policy(self.company_id, self.spec.key)
        return self._policy

    @property
    def ranks(self):
        if self._ranks is None:
            self._ranks = section_role_ranks()
        return self._ranks

    @property
    def bundles(self):
        if self._bundles is None:
            from accounts.scoped_permissions import effective_bundles
            self._bundles = effective_bundles()
        return self._bundles


def _json_safe(value):
    return json.loads(json.dumps(value, cls=DjangoJSONEncoder))


def _summary(spec, obj) -> dict:
    data = spec.summary(obj)
    if not isinstance(data, dict):
        data = {'title': str(data)}
    data.setdefault('title', str(obj))
    return _json_safe(data)


def _amount(spec, obj):
    if not spec.amount_field:
        return None
    value = getattr(obj, spec.amount_field, None)
    if value is None or value == '':
        return None
    return value if isinstance(value, Decimal) else Decimal(str(value))


def _load_section(section_id):
    section = ProjectSection.objects.select_related('project').filter(pk=section_id).first()
    if section is None:
        raise WorkflowError('no_section', 'بخش سند مشخص نیست', 400)
    return section


def _load_project(project_id):
    project = Project.objects.filter(pk=project_id).first()
    if project is None:
        raise WorkflowError('no_section', 'پروژهٔ سند مشخص نیست', 400)
    return project


def _load_scope(spec, obj):
    """
    (بخش یا None، پروژه یا None، شناسهٔ شرکت) سند.
    بخش‌دار: بخش با پروژه (project روی نمونه None می‌ماند).
    سطح پروژه: پروژه با شرکت (section روی نمونه None).
    سطح شرکت: هر دو None و company_field (ص۷ طرح ۳.۶).
    """
    section_id = getattr(obj, f'{spec.section_field}_id', None) if spec.section_field else None
    if section_id:
        section = _load_section(section_id)
        return section, None, section.project.company_id
    project_id = getattr(obj, f'{spec.project_field}_id', None) if spec.project_field else None
    if project_id:
        project = _load_project(project_id)
        return None, project, project.company_id
    company_id = getattr(obj, f'{spec.company_field}_id', None) if spec.company_field else None
    if company_id:
        return None, None, company_id
    raise WorkflowError('no_section', 'بخش سند مشخص نیست', 400)


def _resolve(spec, entity_id, obj):
    if obj is None:
        obj = resolve_entity(spec.entity_kind, entity_id)
    if obj is None:
        raise WorkflowError('entity_not_found', 'سند گردش کار پیدا نشد', 404)
    if entity_id is not None and str(getattr(obj, 'pk', None)) != str(entity_id):
        # سند دادهٔ فراخوان باید همان سند نمونه باشد (هرگز مجوز یا مبلغ سند دیگری)
        raise WorkflowError('entity_mismatch', 'سند با کار هم‌خوان نیست', 400)
    return obj


def _thresholds(workflow_key, section_id, company_id) -> dict:
    """{step_key: amount} سقف‌های مؤثر؛ سقف بخش بر سقف شرکت مقدم است. یک پرس‌وجو."""
    company, section = {}, {}
    # سند سطح شرکت (section_id=None) فقط سقف شرکت خودش را می‌گیرد؛ هرگز Q(section_id=None) که سقف شرکت‌های دیگر را هم دارد
    where = Q(company_id=company_id) if section_id is None else Q(section_id=section_id) | Q(company_id=company_id)
    rows = WorkflowThreshold.objects.filter(workflow_key=workflow_key).filter(where).values_list(
        'step_key', 'section_id', 'amount')
    for step_key, sec_id, amount in rows:
        (section if sec_id else company)[step_key] = amount
    return {**company, **section}


def _plan_skips(spec, amount, creator_rank, thresholds, ranks, obj=None) -> dict:
    """
    قاعدهٔ ۱ و ۲ ت۶ برای مرحله‌های تأیید: {step_key: reason} به ترتیب مرحله‌ها. پیش از آن‌ها قلاب required مرحله
    (ص۸ طرح ۳.۶): False یعنی not_required؛ چنین مرحله‌ای مثل مرحلهٔ زیر سقف در قاعدهٔ ۲ حساب نمی‌شود.
    """
    steps = spec.steps
    not_required = {s.key for s in steps if s.required is not None and not s.required(obj)}
    by_threshold = set(not_required)
    if amount is not None:
        for step in steps:
            limit = thresholds.get(step.key)
            if step.kind == APPROVE and step.amount_threshold and limit is not None and amount <= limit:
                by_threshold.add(step.key)
    plan = {}
    for i, step in enumerate(steps):
        if step.key in not_required:
            # «اجرا» هم (مرحلهٔ پرداختی که به سند دیگری رفته است)؛ این رد شدن پرداخت بیرون از سامانه نیست
            plan[step.key] = SKIP_NOT_REQUIRED
            continue
        if step.kind != APPROVE:
            continue
        if step.key in by_threshold:
            plan[step.key] = SKIP_THRESHOLD
            continue
        if step.assignees is not None:
            # ل-۰: امضاکنندهٔ انتخابی با رتبهٔ ثبت‌کننده رد نمی‌شود (نقش مرحله فقط برچسب است)
            continue
        rank = ranks.get(step.role) or 0
        if rank < creator_rank:
            plan[step.key] = SKIP_CREATOR_LEVEL
        elif rank == creator_rank:
            higher_later = any(
                s.kind == APPROVE and s.key not in by_threshold and s.assignees is None
                and (ranks.get(s.role) or 0) > rank
                for s in steps[i + 1:]
            )
            if higher_later:
                plan[step.key] = SKIP_CREATOR_LEVEL
    return plan


def _lock_instance(instance_id):
    return WorkflowInstance.objects.select_for_update().get(pk=instance_id)


def _lock_task(task_id):
    return WorkflowTask.objects.select_for_update().get(pk=task_id)


def _close_task(task, outcome, user=None, now=None) -> set:
    """بستن کار و حذف ردیف‌های دریافت‌کننده؛ خروجی کاربرانی که کار را داشتند."""
    task.is_open = False
    task.closed_at = now or timezone.now()
    task.closed_by = user
    task.outcome = outcome
    task.save(update_fields=['is_open', 'closed_at', 'closed_by', 'outcome'])
    return clear_task_recipients(task)


def creator_may_act(spec, step, company_id, policy=None) -> bool:
    """
    ثبت‌کننده دریافت‌کنندهٔ اصلی این مرحله می‌ماند و روی سند خودش اقدام می‌کند؟ مرحلهٔ creator_may_act، یا تنظیم
    دوسطحی «ایجادکننده می‌تواند سند خودش را تأیید کند» (گردش ← شرکت؛ طرح نبودن نفر بند ۴-۳). ستون قدیم
    WorkflowCompanySettings.creator_may_approve_own و company_self_approval دیگر خوانده نمی‌شوند.
    """
    if step is None:
        return False
    if step.creator_may_act:
        return True
    if not company_id:
        return False
    if policy is None:
        from .policy import effective_policy
        policy = effective_policy(company_id, spec.key)
    return bool(policy.creator_may_approve_own)


def _compute_recipients(ctx, instance, step, today=None, target=None):
    """
    (دریافت‌کنندگان اصلی، ردیف‌های جانشین، دارندگان نقش) مرحله برای این نمونه؛ همان قاعدهٔ مسیر دسته‌ای
    (compute_recipients_batch با یک کار).
    ل-۰: مرحلهٔ assignees فقط کاربر انتخاب‌شدهٔ کار (target) را می‌گیرد، اگر فعال و عضو فعال شرکت نمونه باشد (همان
    قاعدهٔ کار ارجاع، با جانشین طبق allow_substitute)؛ بی target هیچ گیرنده‌ای ندارد و هرگز به دارندگان نقش نمی‌رسد.
    """
    if step.assignees is not None:
        if not target:
            return set(), [], set()
        item = (0, scope_triplet(ctx.section, ctx.company_id, project=ctx.project), step.role, step.permission, instance.created_by_id,
                target, getattr(instance, "allow_substitute", True))
        return compute_recipients_batch([item], today=today)[0]
    item = (0, scope_triplet(ctx.section, ctx.company_id, project=ctx.project), step.role, step.permission, instance.created_by_id, None,
            getattr(instance, "allow_substitute", True),
            bool(step.creator_may_act or (ctx.company_id and ctx.spec is not None
                                          and ctx.policy.creator_may_approve_own)))
    return compute_recipients_batch([item], bundles=ctx.bundles, today=today)[0]


def _referral_recipients(instance, target_ids, today=None) -> dict:
    """{target_id: (principals, sub_rows, holders)} کارهای ارجاع این نمونه (ر۵)؛ همان مسیر دسته‌ای."""
    items = [(t, (None, None, instance.company_id), '', '', instance.created_by_id, t, instance.allow_substitute)
             for t in target_ids]
    return compute_recipients_batch(items, today=today)


def no_recipient_reason(instance, holders):
    """دلیل رد شدن مرحلهٔ بی‌دریافت‌کننده: no_second_approval اگر تنها دارندهٔ نقش ثبت‌کننده است."""
    creator = instance.created_by_id
    return SKIP_NO_SECOND_APPROVAL if creator and holders == {creator} else SKIP_NO_RECIPIENT


def wait_reason_for(instance, holders) -> str:
    """دلیل انتظار کار بی‌دریافت‌کننده: creator_only (بند ۵ کاربر) یا no_holder."""
    creator = instance.created_by_id
    return WorkflowTask.WAIT_CREATOR_ONLY if creator and holders == {creator} else WorkflowTask.WAIT_NO_HOLDER


class SettleBlocked(Exception):
    """قلاب can_settle_outside ماژول بستن گردش با «پرداخت بیرون از سامانه» را نپذیرفت؛ کار منتظر می‌ماند."""


def settle_block(ctx, instance):
    """
    پیام منع قلاب‌های `can_settle_outside:<entity_kind>` با fn(obj, instance) -> پیام یا None (مثلاً رسید با قسط
    پرداخت‌شده)؛ None یعنی مجاز. خطای قلاب یعنی منع (هرگز بستن خودکار با خطا).
    """
    from platform_core.registry import contributions
    for fn in contributions(f'can_settle_outside:{instance.entity_kind}'):
        try:
            message = fn(ctx.obj, instance)
        except Exception:
            logger.exception('[workflow] can_settle_outside hook failed for instance %s', instance.pk)
            return 'hook_error'
        if message:
            return str(message)
    return None


def emit_waiting(instance, task, policy=None) -> None:
    """
    خبر انتظار (بند ۴-۳) فقط هنگام گذار به «منتظر»: به گیرندگان notify_mode همان شرکت و گردش؛ اگر کسی نبود،
    به مدیران کل (to_superusers).
    """
    from .policy import waiting_targets
    pair = (instance.company_id, instance.workflow_key)
    users = waiting_targets([pair], {pair: policy} if policy is not None else None).get(pair) or set()
    if users:
        events.emit(events.WAITING, instance, task, users)
    else:
        events.emit(events.WAITING, instance, task, [], to_superusers=True)


def pending_assignees(ctx, instance, step) -> list:
    """
    ل-۰: کاربران انتخاب‌شدهٔ مرحلهٔ assignees که در دور جاری گردش (کارهای باز شده از submitted_at) هنوز کارشان
    انجام یا رد نشده، به ترتیب قلاب. برای مرحلهٔ نقش‌محور [].
    """
    if step is None or step.assignees is None:
        return []
    chosen = []
    for uid in step.assignees(ctx.obj) or ():
        uid = getattr(uid, 'pk', uid)
        if uid and int(uid) not in chosen:
            chosen.append(int(uid))
    if not chosen:
        return []
    done = WorkflowTask.objects.filter(
        instance=instance, track=WorkflowTask.TRACK_STEP, step_key=step.key, is_open=False,
        outcome__in=(WorkflowTask.ACTED, WorkflowTask.SKIPPED), target_user_id__isnull=False,
    )
    last_send_back = WorkflowStep.objects.filter(
        instance=instance, action=WorkflowStep.SEND_BACK, to_step=step.key
    ).order_by('-at').values_list('at', flat=True).first()
    since = max(filter(None, [instance.submitted_at, last_send_back])) if (instance.submitted_at or last_send_back) else None
    if since is not None:
        done = done.filter(opened_at__gte=since)
    done = set(done.values_list('target_user_id', flat=True))
    return [uid for uid in chosen if uid not in done]


def _next_index(ctx, instance, step_key) -> int:
    """نمایهٔ شروع _advance پس از بسته شدن کار این مرحله: همان مرحله اگر امضاکنندهٔ انتخابی دیگری مانده (ل-۰)."""
    keys = instance.step_keys
    if step_key not in keys:
        return len(keys)
    index = keys.index(step_key)
    return index if pending_assignees(ctx, instance, ctx.spec.step(step_key)) else index + 1


def _open_task(ctx, instance, step, principals, subs, now, *, forced=False, wait_reason='', target=None):
    task = WorkflowTask.objects.create(
        instance=instance, step_key=step.key, step_kind=step.kind, role=step.role, permission=step.permission,
        target_user_id=target,
        revision=instance.revision, is_open=True, has_recipients=bool(principals), opened_at=now, forced=forced,
        wait_reason='' if principals else wait_reason, superuser_alerted_at=None if principals else now,
    )
    received, _removed = sync_task_recipients(task, principals, subs)
    if principals:
        events.emit(events.RECEIVED, instance, task, received)
    else:
        emit_waiting(instance, task, ctx.policy if instance.company_id else None)
    return task


def _enter_step(ctx, instance, step, now, force=False):
    """
    رسیدن به مرحله (طرح نبودن نفر، بند ۴-۳). خروجی (task یا None، رد شدن رسیدن یا None).
    بی‌دریافت‌کنندهٔ اصلی: تنظیم «رد شود» مرحله را رد می‌کند (مرحلهٔ پرداخت: payment_outside، مگر قلاب
    can_settle_outside منع کند)؛ «منتظر بماند» کار را با wait_reason و خبر انتظار باز می‌کند.
    force: مرحله حتماً باز شود و کار forced است (هرگز خودکار رد نمی‌شود؛ ت۱۵ و open_at_step).
    """
    target = None
    if step.assignees is not None:
        # ل-۰: نفر بعدی فهرست انتخاب‌شده؛ فهرست خالی (یا همه انجام‌شده) یعنی رد شدن مرحله، مگر force
        pending = pending_assignees(ctx, instance, step)
        if not pending and not force:
            return None, {'step': step.key, 'reason': SKIP_NO_RECIPIENT}
        if pending:
            target = pending[0]
        elif force:
            # برگشت به مرحلهٔ امضاکننده (back_target_ok): دور تازه از اولین امضاکنندهٔ فعال و عضو شرکت
            live = _live_assignee_ids(instance, step, ctx.obj)
            target = live[0] if live else None
    principals, subs, holders = _compute_recipients(ctx, instance, step, target=target)
    if not principals and not force and ctx.policy.missing_action(step) == SKIP:
        if not step.payment:
            return None, {'step': step.key, 'reason': no_recipient_reason(instance, holders)}
        if settle_block(ctx, instance) is None:
            return None, {'step': step.key, 'reason': SKIP_PAYMENT_OUTSIDE}
    instance.current_step = step.key
    task = _open_task(ctx, instance, step, principals, subs, now, forced=force,
                      wait_reason=wait_reason_for(instance, holders), target=target)
    ctx.spec.on_state_change(ctx.obj, step.key, instance)
    return task, None


def _advance(ctx, instance, start_index, now, settled=False):
    """
    حرکت از مرحلهٔ start_index به بعد تا اولین مرحلهٔ باز؛ وگرنه پایان گردش.
    مرحلهٔ پرداختِ ردشده (یا settled=True از skip_lost_task) پایان را «پرداخت بیرون از سامانه» می‌کند:
    وضعیت همان completed، settled_outside=True و حالت on_state_change برابر SETTLED_OUTSIDE (ماژول پرداختی ثبت
    نمی‌کند).
    خروجی (کار باز یا None، to_step، رد شدن‌های رسیدن).
    """
    skipped = []
    for key in instance.step_keys[start_index:]:
        if key in instance.skip_plan:
            continue
        step = ctx.spec.step(key)
        if settled and step.after_payment:
            # ر۱ طرح عودت: پرداخت بیرون از سامانه مرحله‌های پس از پرداخت (مثل تأیید نهایی) را هم رد می‌کند
            skipped.append({'step': key, 'reason': SKIP_PAYMENT_OUTSIDE})
            continue
        task, skip = _enter_step(ctx, instance, step, now)
        if skip:
            skipped.append(skip)
            settled = settled or skip['reason'] == SKIP_PAYMENT_OUTSIDE
            continue
        instance.save()
        return task, key, skipped
    instance.status = WorkflowInstance.COMPLETED
    instance.settled_outside = settled
    instance.current_step = ''
    instance.closed_at = now
    instance.save()
    ctx.spec.on_state_change(ctx.obj, SETTLED_OUTSIDE if settled else COMPLETED, instance)
    if instance.created_by_id:
        # پایان گردش: رویداد «انجام شد» برای ثبت‌کننده با step_key='completed'
        events.emit(events.DONE, instance, None, [instance.created_by_id], step_key=COMPLETED)
    return None, COMPLETED, skipped


def _history(instance, action, *, task=None, actor=None, on_behalf_of_id=None, as_superuser=False,
             from_step='', to_step='', reason='', skipped=(), now=None):
    return WorkflowStep.objects.create(
        instance=instance, task=task, actor=actor, on_behalf_of_id=on_behalf_of_id, as_superuser=as_superuser,
        action=action, from_step=from_step or '', to_step=to_step or '', reason=reason or '',
        skipped=list(skipped), at=now or timezone.now(),
    )


def skip_lost_task(ctx, instance, task, holders, now, from_step=None):
    """
    کار باز بی‌دریافت‌کنندهٔ اصلی با تنظیم «رد شود» (طرح نبودن نفر بند ۴-۳؛ هرگز کار forced) بسته می‌شود
    (نتیجهٔ skipped)، گردش با _advance پیش می‌رود و ردیف auto با دلیل رد شدن ثبت می‌شود. کار مرحلهٔ پرداخت
    گردش را با «پرداخت بیرون از سامانه» می‌بندد، مگر قلاب can_settle_outside منع کند (SettleBlocked، پیش از هر
    نوشتن). نمونه و کار باید قفل باشند (به همین ترتیب). خروجی کار باز تازه یا None.
    """
    step_key = task.step_key
    step = ctx.spec.step(step_key)
    payment = bool(step is not None and step.payment)
    if payment and settle_block(ctx, instance) is not None:
        raise SettleBlocked(step_key)
    old = _close_task(task, WorkflowTask.SKIPPED, None, now)
    events.emit(events.REMOVED, instance, task, old)
    instance.revision += 1
    reason = SKIP_PAYMENT_OUTSIDE if payment else no_recipient_reason(instance, holders)
    skipped = [{'step': step_key, 'reason': reason}]
    index = _next_index(ctx, instance, step_key)
    new_task, to_step, arrival = _advance(ctx, instance, index, now, settled=payment)
    skipped.extend(arrival)
    _history(instance, WorkflowStep.AUTO, task=new_task, from_step=from_step or step_key, to_step=to_step,
             skipped=skipped, now=now)
    return new_task


def refresh_required_steps(workflow_key, obj):
    """
    قلاب required مرحله‌ها را برای نمونهٔ در جریان این سند دوباره می‌سنجد (پس از تغییر تعریف گردش؛ کوچ دادهٔ
    یک‌باره). ۱. مرحله‌های پس از مرحلهٔ جاری: False یعنی not_required در skip_plan، True یعنی برداشتن not_required.
    ۲. کار باز مرحلهٔ جاری که دیگر لازم نیست (نه forced) با نتیجهٔ skipped بسته می‌شود و گردش با _advance پیش
    می‌رود (ردیف auto با دلیل not_required). نمونهٔ با نسخهٔ قدیم نخست به نسخهٔ تازه برده می‌شود (ت۱۵).
    خروجی: 'skipped'، 'replanned' یا None. خطای on_state_change (مثلاً پرداخت ناقص) بیرون می‌رود و تراکنش برمی‌گردد.
    """
    spec = get_spec(workflow_key)
    now = timezone.now()
    _sync_version_first(WorkflowInstance.objects.filter(
        workflow_key=workflow_key, entity_kind=spec.entity_kind, entity_id=obj.pk,
        status=WorkflowInstance.IN_PROGRESS).values_list('pk', flat=True).first(), obj)
    with transaction.atomic():
        instance = WorkflowInstance.objects.select_for_update().filter(
            workflow_key=workflow_key, entity_kind=spec.entity_kind, entity_id=obj.pk,
            status=WorkflowInstance.IN_PROGRESS).first()
        if instance is None or instance.version != spec.version:
            return None
        ctx = _ctx_for(instance, obj)
        keys = list(instance.step_keys or [])
        current = instance.current_step
        later = keys[keys.index(current) + 1:] if current in keys else []
        plan = dict(instance.skip_plan or {})
        for key in later:
            step = spec.step(key)
            if step is None or step.required is None:
                continue
            if not step.required(ctx.obj):
                plan[key] = SKIP_NOT_REQUIRED
            elif plan.get(key) == SKIP_NOT_REQUIRED:
                plan.pop(key)
        result = None
        if plan != (instance.skip_plan or {}):
            instance.skip_plan = plan
            instance.save(update_fields=['skip_plan'])
            result = 'replanned'
        step = spec.step(current)
        if step is None or step.required is None or step.required(ctx.obj):
            return result
        task = WorkflowTask.objects.select_for_update().filter(
            instance=instance, is_open=True, track=WorkflowTask.TRACK_STEP, step_key=current).first()
        if task is None or task.forced:
            return result
        old = _close_task(task, WorkflowTask.SKIPPED, None, now)
        events.emit(events.REMOVED, instance, task, old)
        instance.revision += 1
        skipped = [{'step': current, 'reason': SKIP_NOT_REQUIRED}]
        new_task, to_step, arrival = _advance(ctx, instance, _next_index(ctx, instance, current), now)
        skipped.extend(arrival)
        _history(instance, WorkflowStep.AUTO, task=new_task, from_step=current, to_step=to_step,
                 skipped=skipped, now=now)
    return 'skipped'


def mark_waiting(instance, task, now, holders=(), policy=None) -> bool:
    """
    کار بی‌دریافت‌کنندهٔ اصلی منتظر می‌ماند؛ خبر انتظار فقط هنگام گذار از «دارد» به «ندارد» (نه در هر محاسبهٔ
    دوباره). True اگر خبر داد.
    """
    if not task.has_recipients:
        return False
    task.has_recipients = False
    task.superuser_alerted_at = now
    task.wait_reason = wait_reason_for(instance, set(holders))
    task.save(update_fields=['has_recipients', 'superuser_alerted_at', 'wait_reason'])
    emit_waiting(instance, task, policy)
    return True


def _ctx_for(instance, obj=None):
    spec = get_spec(instance.workflow_key)
    obj = _resolve(spec, instance.entity_id, obj)
    section = _load_section(instance.section_id) if instance.section_id else None
    project = _load_project(instance.project_id) if (section is None and instance.project_id) else None
    return _Ctx(spec, obj, section, instance.company_id, project=project)


# ─── ت۱۵: تعریف عوض‌شده ─────────────────────────────────────────────────────────

def _ensure_current_version(instance, ctx, now=None) -> bool:
    """
    نمونهٔ در جریان با نسخهٔ قدیم را به نسخهٔ اعلام‌شده می‌برد (نمونه باید قفل باشد). True اگر تغییری داد.
    مرحلهٔ جاری اگر در نسخهٔ تازه باشد می‌ماند (فقط snapshot و دریافت‌کنندگان تازه می‌شوند)؛ وگرنه اولین کلید
    بعدی از ترتیب قدیم که در نسخهٔ تازه هست، و اگر نبود آخرین مرحلهٔ نسخهٔ تازه (اجباری باز می‌شود).
    """
    spec = ctx.spec
    if instance.status != WorkflowInstance.IN_PROGRESS or instance.version == spec.version:
        return False
    now = now or timezone.now()
    old_keys = list(instance.step_keys or [])
    new_keys = spec.step_keys
    current = instance.current_step
    instance.version = spec.version
    instance.step_keys = new_keys
    instance.skip_plan = {k: v for k, v in (instance.skip_plan or {}).items() if k in new_keys}
    # مرحله‌های تازهٔ نسخه قلاب required خود را دارند (مثل _plan_skips هنگام ارسال)
    for key in new_keys:
        new_step = spec.step(key)
        if key not in old_keys and new_step.required is not None and not new_step.required(ctx.obj):
            instance.skip_plan[key] = SKIP_NOT_REQUIRED
    task = WorkflowTask.objects.select_for_update().filter(
        instance=instance, is_open=True, track=WorkflowTask.TRACK_STEP).first()
    if current in new_keys:
        step = spec.step(current)
        if task is not None:
            task.step_kind, task.role, task.permission = step.kind, step.role, step.permission
            task.save(update_fields=['step_kind', 'role', 'permission'])
            principals, subs, holders = _compute_recipients(ctx, instance, step, target=task.target_user_id)
            if not principals and not task.forced and ctx.policy.missing_action(step) == SKIP:
                # تنظیم «رد شود» روی مرحلهٔ نگه‌داشته؛ skip_lost_task نمونه را ذخیره می‌کند. قلاب
                # can_settle_outside پیش از هر نوشتن منع می‌کند و کار منتظر می‌ماند.
                try:
                    skip_lost_task(ctx, instance, task, holders, now)
                    return True
                except SettleBlocked:
                    pass
            received, removed = sync_task_recipients(task, principals, subs)
            events.emit(events.RECEIVED, instance, task, received)
            events.emit(events.REMOVED, instance, task, removed)
            if principals and not task.has_recipients:
                task.has_recipients = True
                task.wait_reason = ''
                task.save(update_fields=['has_recipients', 'wait_reason'])
            elif not principals:
                mark_waiting(instance, task, now, holders, ctx.policy)
        instance.save()
        return True
    # مرحلهٔ جاری برداشته شده
    start = old_keys.index(current) if current in old_keys else 0
    removed_keys = []
    target = None
    for key in old_keys[start:]:
        if key in new_keys:
            target = key
            break
        removed_keys.append(key)
    skipped = [{'step': k, 'reason': SKIP_VERSION_REMOVED} for k in removed_keys or [current]]
    if task is not None:
        holders = _close_task(task, WorkflowTask.SUPERSEDED, None, now)
        events.emit(events.REMOVED, instance, task, holders)
    instance.revision += 1
    if target is not None:
        new_task, to_step, arrival = _advance(ctx, instance, new_keys.index(target), now)
        skipped.extend(arrival)
    else:
        last = spec.steps[-1]
        new_task, _skip = _enter_step(ctx, instance, last, now, force=True)
        instance.save()
        to_step = last.key
    _history(instance, WorkflowStep.AUTO, task=new_task, from_step=current, to_step=to_step, skipped=skipped, now=now)
    return True


def migrate_open_instances(workflow_key=None) -> int:
    """
    نمونه‌های در جریانی که نسخه‌شان با اعلام فعلی فرق دارد را به نسخهٔ تازه می‌برد (برای الف۲ و زمان‌بند).
    هر نمونه در تراکنش خودش. خروجی شمار نمونه‌های تغییرکرده.
    """
    specs = workflow_specs()
    keys = [workflow_key] if workflow_key else list(specs)
    changed = 0
    for key in keys:
        spec = specs.get(key)
        if spec is None:
            continue
        ids = list(
            WorkflowInstance.objects.filter(workflow_key=key, status=WorkflowInstance.IN_PROGRESS)
            .exclude(version=spec.version).values_list('id', flat=True)
        )
        for instance_id in ids:
            with transaction.atomic():
                instance = _lock_instance(instance_id)
                if _ensure_current_version(instance, _ctx_for(instance)):
                    changed += 1
    return changed


# ─── رابط عمومی ──────────────────────────────────────────────────────────────────

def _ensure_not_locked(kind, entity_id):
    """سندی که قلاب قفل ماژول (is_locked:<kind>) آن را قفل می‌داند در گردش جابه‌جا نمی‌شود (409)."""
    if is_entity_locked(kind, entity_id):
        raise WorkflowStateError('entity_locked', 'این سند قفل است و کنش گردش روی آن انجام نمی‌شود.', 409)


def submit(workflow_key, obj, user, *, restart_closed=False, allow_substitute=None):
    """
    allow_substitute (ل-ه نامه‌ها): اگر None نباشد، پرچم جانشین نمونه پیش از باز شدن نخستین کار گذاشته می‌شود؛
    پس جانشینِ سند محرمانه هیچ کار یا اعلانی نمی‌گیرد، حتی در نخستین ارسال.
    ارسال (یا ارسال دوباره پس از عودت یا لغو) سند به گردش؛ ثبت‌کننده = کاربر ارسال‌کننده.
    مجوز ارسال را ماژول می‌سنجد. نمونهٔ در جریان یا بسته (پایان‌یافته/ردشده) 409 already_in_progress می‌دهد.
    restart_closed (طرح ۴.۳): نمونهٔ پایان‌یافته یا ردشده هم از نو شروع می‌شود؛ فقط وقتی ماژول خودش سند را به
    پیش‌نویس برگردانده است (مثل بازگشایی پروندهٔ ردشده). نمونهٔ در جریان همیشه 409 است.
    """
    spec = get_spec(workflow_key)
    if spec.referral_only:
        raise WorkflowError('referral_only', 'این سند گردش تأیید ندارد و فقط ارجاع می‌گیرد', 400)
    entity_id = obj.pk
    section, project, company_id = _load_scope(spec, obj)
    ctx = _Ctx(spec, obj, section, company_id, project=project)
    now = timezone.now()
    _ensure_not_locked(spec.entity_kind, entity_id)
    with transaction.atomic():
        instance = WorkflowInstance.objects.select_for_update().filter(
            workflow_key=workflow_key, entity_kind=spec.entity_kind, entity_id=entity_id).first()
        restartable = RESTARTABLE + ((WorkflowInstance.COMPLETED, WorkflowInstance.REJECTED) if restart_closed else ())
        if instance is not None and instance.status not in restartable:
            raise WorkflowStateError('already_in_progress', 'این سند از قبل در گردش کار است', 409)
        if instance is None:
            instance = WorkflowInstance(workflow_key=workflow_key, entity_kind=spec.entity_kind, entity_id=entity_id)
        else:
            # کار مرحلهٔ بازِ جامانده (نباید باشد) کنار گذاشته می‌شود؛ ارجاع‌های باز (پس از عودت) می‌مانند (ر۹)
            for stale in WorkflowTask.objects.select_for_update().filter(
                    instance=instance, is_open=True, track=WorkflowTask.TRACK_STEP):
                _close_task(stale, WorkflowTask.SUPERSEDED, None, now)
        flag_changed = False
        if allow_substitute is not None and instance.allow_substitute != bool(allow_substitute):
            instance.allow_substitute = bool(allow_substitute)
            flag_changed = instance.pk is not None
        instance.version = spec.version
        instance.company_id = company_id
        instance.section = section
        instance.project = project
        instance.created_by = user
        instance.creator_rank = _creator_rank(user.pk, section, ctx.ranks, company_id=company_id, project=project)
        instance.status = WorkflowInstance.IN_PROGRESS
        instance.current_step = ''
        instance.step_keys = spec.step_keys
        instance.amount = _amount(spec, obj)
        instance.summary = _summary(spec, obj)
        instance.others_acted = False
        instance.settled_outside = False
        instance.submitted_at = now
        instance.closed_at = None
        instance.revision += 1
        instance.skip_plan = _plan_skips(
            spec, instance.amount, instance.creator_rank,
            _thresholds(workflow_key, section.pk if section is not None else None, company_id), ctx.ranks, obj,
        )
        try:
            with transaction.atomic():
                instance.save()
        except IntegrityError:
            raise WorkflowStateError('already_in_progress', 'این سند از قبل در گردش کار است', 409)
        planned = [{'step': k, 'reason': instance.skip_plan[k]} for k in instance.step_keys if k in instance.skip_plan]
        task, to_step, arrival = _advance(ctx, instance, 0, now)
        _history(instance, WorkflowStep.SUBMIT, task=task, actor=user, to_step=to_step,
                 skipped=planned + arrival, now=now)
        if flag_changed:
            # ارجاع‌های بازِ ماندهٔ نمونه (ر۹) ردیف جانشین را طبق پرچم تازه می‌گیرند یا از دست می‌دهند
            from .recompute import recompute_open_tasks
            recompute_open_tasks(company_ids=[company_id])
    return instance


SUPERUSER_VIEW_ONLY_FA = 'مدیر کل سامانه فقط سند را می‌بیند'


def superuser_view_only():
    """403 superuser_view_only (بند ۴-۱): مدیر کل روی سند شرکت اقدام و ارجاع نمی‌کند."""
    return WorkflowPermissionDenied('superuser_view_only', SUPERUSER_VIEW_ONLY_FA, 403)


def _task_id(task):
    return task.pk if isinstance(task, WorkflowTask) else int(task)


def _authorize(user, instance, task, ctx, today):
    """
    مجوز اقدام، تازه در لحظهٔ اقدام (نه از ردیف‌های ذخیره‌شده). خروجی (as_superuser، on_behalf_of_id).
    """
    if not getattr(user, 'is_active', False) or not user.pk:
        raise WorkflowPermissionDenied()
    if user.is_superuser:
        # بند ۴-۱ طرح نبودن نفر: مدیر کل سامانه سند شرکت را فقط می‌بیند (as_superuser فقط در سابقهٔ قدیم)
        raise superuser_view_only()
    step = ctx.spec.step(task.step_key)
    # ثبت‌کننده فقط در مرحلهٔ creator_may_act یا با تنظیم دوسطحی «تأیید سند خود» و فقط اگر خودش دریافت‌کنندهٔ اصلی
    # باشد. ثبت‌کننده هرگز جانشین کسی روی سند خودش نیست؛ ولی جانشینِ خودِ ثبت‌کننده (وقتی دریافت‌کنندهٔ اصلی است)
    # به جای او اقدام می‌کند، مثل هر دریافت‌کنندهٔ اصلی
    # ل-۰: در مرحلهٔ assignees خودِ نفر انتخاب‌شده (حتی ثبت‌کننده) اقدام می‌کند
    own_step = (step.assignees is not None and user.pk == task.target_user_id) or creator_may_act(
        ctx.spec, step, ctx.company_id, ctx.policy if ctx.company_id else None)
    if instance.created_by_id and user.pk == instance.created_by_id and not own_step:
        raise WorkflowPermissionDenied('self_approval', 'ثبت‌کنندهٔ سند نمی‌تواند روی سند خودش اقدام کند', 403)
    principals, subs, _holders = _compute_recipients(ctx, instance, step, today=today, target=task.target_user_id)
    if user.pk in principals:
        return False, None
    # جانشین: همان قاعدهٔ ردیف‌ها (لغونشده، شرکت نمونه یا همه، عضو شرکت نمونه) و بازهٔ امروز
    behalf = min((p for s, p, start, end in subs if s == user.pk and row_valid_on(p, start, end, today)),
                 default=None)
    if behalf is None:
        raise WorkflowPermissionDenied()
    return False, behalf


def _sync_version_first(instance_id, obj=None) -> None:
    """
    ت۱۵ پیش از تراکنش اقدام و در تراکنش جدای خودش: اگر کار با تغییر نسخه جایگزین شود، خطای 409 اقدام نباید
    انتقال نسخه را هم برگرداند (وگرنه نمونه با هر تلاش در نسخهٔ قدیم می‌ماند). اگر فراخواننده تراکنش بیرونی
    داشته باشد، همان تراکنش تعیین‌کننده است.
    """
    if instance_id is None:
        return
    row = WorkflowInstance.objects.filter(pk=instance_id).values_list('workflow_key', 'version', 'status').first()
    if row is None or row[2] != WorkflowInstance.IN_PROGRESS:
        return
    spec = workflow_specs().get(row[0])
    if spec is None or spec.version == row[1]:
        return
    with transaction.atomic():
        instance = _lock_instance(instance_id)
        _ensure_current_version(instance, _ctx_for(instance, obj))


def _instance_id_of_task(task):
    if isinstance(task, WorkflowTask) and task.instance_id:
        return task.instance_id
    return WorkflowTask.objects.filter(pk=_task_id(task)).values_list('instance_id', flat=True).first()


def _begin_action(user, task, revision, obj, action, reason, require_reason, check_action=True):
    """
    به این ترتیب: قفل نمونه و کار، کار بسته (409 برای صف آفلاین، ت۱۳)، تغییر نسخه، مجوز، revision و سپس اقدام
    مجاز و دلیل. خروجی (instance, task, ctx, auth).
    """
    task_id = _task_id(task)
    instance_id = _instance_id_of_task(task)
    if instance_id is None:
        raise TaskAlreadyDone()
    instance = _lock_instance(instance_id)
    locked = _lock_task(task_id)
    if locked.track != WorkflowTask.TRACK_STEP:
        # کار ارجاع فقط با «انجام شد» یا «رؤیت شد» بسته می‌شود (complete_referral)
        raise WorkflowPermissionDenied('action_not_allowed', 'این اقدام در این مرحله مجاز نیست', 403)
    if not locked.is_open or instance.status != WorkflowInstance.IN_PROGRESS:
        raise TaskAlreadyDone()
    _ensure_not_locked(instance.entity_kind, instance.entity_id)
    ctx = _ctx_for(instance, obj)
    if _ensure_current_version(instance, ctx):
        locked = _lock_task(task_id)
        if not locked.is_open:
            raise TaskAlreadyDone()
    # مجوز پیش از revision: کسی که دریافت‌کننده نیست 403 می‌گیرد و از revision کار چیزی نمی‌فهمد
    auth = _authorize(user, instance, locked, ctx, timezone.localdate())
    if revision is not None and int(revision) != locked.revision:
        raise TaskAlreadyDone()
    step = ctx.spec.step(locked.step_key)
    if check_action and action not in step.actions:
        raise WorkflowPermissionDenied('action_not_allowed', 'این اقدام در این مرحله مجاز نیست', 403)
    if action == RETURN and step is not None and step.return_only_without_back_target \
            and _back_target(instance, step, ctx.obj) is not None:
        raise WorkflowStateError('use_send_back', 'این سند به مرحلهٔ قبل برمی‌گردد؛ از «برگشت» استفاده کنید', 409)
    if require_reason and not (reason or '').strip():
        raise ReasonRequired()
    _check_action_hook(user, instance, locked, ctx, action)
    return instance, locked, ctx, auth


def _check_action_hook(user, instance, task, ctx, action):
    """
    د۲ طرح ۴.۳: قلاب پیش از اقدام ماژول `can_act:<entity_kind>` با fn(user, obj, task, action) -> پیام یا None.
    زیر قفل نمونه و کار و پس از مجوز اجرا می‌شود، پس هم اکشن ماژول و هم API «کارهای من» از آن می‌گذرند.
    پیام = 400 action_blocked. خطای قلاب پنهان نمی‌شود (گیت بسته می‌ماند).
    """
    from platform_core.registry import contributions
    for fn in contributions(f'can_act:{instance.entity_kind}'):
        message = fn(user, ctx.obj, task, action)
        if message:
            raise WorkflowError('action_blocked', str(message), 400)


def open_at_step(workflow_key, obj, creator, step_key, *, reason=''):
    """
    د۵ طرح ۴.۳: نمونهٔ گردش سندی که پیش از موتور در میانهٔ گردش بوده، با کار باز در همان مرحله (force؛ هرگز
    برگشت به پیش‌نویس و هرگز پایان خودکار). تکرارپذیر: اگر سند هر نمونه‌ای داشته باشد کاری نمی‌کند و None می‌دهد.
    ثبت‌کننده = ثبت‌کنندهٔ اصلی سند. ردیف سابقه از نوع auto است. خروجی کار باز یا None.
    """
    spec = get_spec(workflow_key)
    step = spec.step(step_key)
    if step is None:
        raise WorkflowError('unknown_step', f'مرحلهٔ «{step_key}» در گردش «{workflow_key}» نیست', 400)
    section, project, company_id = _load_scope(spec, obj)
    ctx = _Ctx(spec, obj, section, company_id, project=project)
    now = timezone.now()
    with transaction.atomic():
        exists = WorkflowInstance.objects.select_for_update().filter(
            workflow_key=workflow_key, entity_kind=spec.entity_kind, entity_id=obj.pk).exists()
        if exists:
            return None
        creator_id = getattr(creator, 'pk', None)
        instance = WorkflowInstance(
            workflow_key=workflow_key, entity_kind=spec.entity_kind, entity_id=obj.pk, version=spec.version,
            company_id=company_id, section=section, project=project, created_by=creator,
            creator_rank=_creator_rank(creator_id, section, ctx.ranks, company_id=company_id, project=project) if creator_id else 0,
            status=WorkflowInstance.IN_PROGRESS, current_step='', step_keys=spec.step_keys,
            amount=_amount(spec, obj), summary=_summary(spec, obj), others_acted=True, submitted_at=now,
        )
        plan = _plan_skips(spec, instance.amount, instance.creator_rank,
                           _thresholds(workflow_key, section.pk if section is not None else None, company_id),
                           ctx.ranks, obj)
        index = spec.step_keys.index(step_key)
        instance.skip_plan = {k: v for k, v in plan.items() if k in spec.step_keys[index + 1:]}
        instance.revision = 1
        try:
            with transaction.atomic():
                instance.save()
        except IntegrityError:
            return None
        task, _skip = _enter_step(ctx, instance, step, now, force=True)
        instance.save()
        _history(instance, WorkflowStep.AUTO, task=task, to_step=step_key, reason=reason, now=now)
    return task


def record_edit(user, workflow_key, obj, reason, *, now=None):
    """
    گام ط طرح اصلاح رسید: سند در جریان گردش (مثلاً به دست حسابدار مرحلهٔ بررسی) ویرایش شد. مبلغ و خلاصهٔ نمونه
    تازه می‌شوند و رد شدن‌های قاعدهٔ ۱ و ۲ فقط برای مرحله‌های پس از مرحلهٔ جاری با مبلغ تازه دوباره حساب می‌شوند
    (تا افزایش مبلغ از تأیید لازمِ بعدی نگذرد). یک ردیف سابقهٔ «ویرایش سند». فراخوان درون همان تراکنش ذخیرهٔ سند
    صدا می‌زند. بی نمونهٔ در جریان None.
    """
    spec = get_spec(workflow_key)
    now = now or timezone.now()
    instance = WorkflowInstance.objects.select_for_update().filter(
        workflow_key=workflow_key, entity_kind=spec.entity_kind, entity_id=obj.pk,
        status=WorkflowInstance.IN_PROGRESS).first()
    if instance is None:
        return None
    instance.amount = _amount(spec, obj)
    instance.summary = _summary(spec, obj)
    # مرحله‌های گذشته دوباره باز نمی‌شوند (تصمیم کاربر ۱۱ آبان ۱۴۰۵: حسابدار مبلغ را بالا هم می‌برد؛ ویرایشگر
    # خودش از مرحله‌های گذشته بالاتر است و مبلغ پیشین در سابقه می‌ماند)
    later = []
    if instance.current_step in instance.step_keys:
        later = instance.step_keys[instance.step_keys.index(instance.current_step) + 1:]
    if later:
        plan = _plan_skips(spec, instance.amount, instance.creator_rank,
                           _thresholds(workflow_key, instance.section_id, instance.company_id),
                           section_role_ranks(), obj)
        kept = {k: v for k, v in (instance.skip_plan or {}).items() if k not in later}
        instance.skip_plan = {**kept, **{k: v for k, v in plan.items() if k in later}}
    instance.save(update_fields=['amount', 'summary', 'skip_plan'])
    return _history(instance, WorkflowStep.EDIT, actor=user, from_step=instance.current_step,
                    to_step=instance.current_step, reason=reason, now=now)


def _finish_task(instance, task, user, outcome, now):
    """بستن کار با اقدام کاربر و رویدادهای «انجام شد» و «برداشته شد»."""
    holders = _close_task(task, outcome, user, now)
    events.emit(events.DONE, instance, task, [user.pk], actor_id=user.pk)
    events.emit(events.REMOVED, instance, task, holders - {user.pk})
    instance.others_acted = True
    instance.revision += 1


def act(user, task, *, reason='', revision=None, obj=None):
    """تأیید/بررسی/اجرای مرحلهٔ جاری و رفتن به مرحلهٔ بعدیِ ردنشده یا پایان گردش."""
    _sync_version_first(_instance_id_of_task(task), obj)
    now = timezone.now()
    with transaction.atomic():
        instance, task, ctx, (as_su, behalf) = _begin_action(user, task, revision, obj, ACT, reason, False)
        from_step = task.step_key
        _finish_task(instance, task, user, WorkflowTask.ACTED, now)
        index = _next_index(ctx, instance, from_step)
        _new_task, to_step, arrival = _advance(ctx, instance, index, now)
        _history(instance, WorkflowStep.ACT, task=task, actor=user, on_behalf_of_id=behalf, as_superuser=as_su,
                 from_step=from_step, to_step=to_step, reason=reason, skipped=arrival, now=now)
    return instance


def _close_referrals(instance, user, now) -> None:
    """ر۹: رد قطعی و لغو نمونه کارهای ارجاع باز آن را با cancelled می‌بندند (نمونه باید قفل باشد)."""
    for task in WorkflowTask.objects.select_for_update().filter(
            instance=instance, is_open=True, track=WorkflowTask.TRACK_REFERRAL).order_by('pk'):
        holders = _close_task(task, WorkflowTask.CANCELLED, user, now)
        events.emit(events.REMOVED, instance, task, holders, actor_id=getattr(user, 'pk', None))


def _close_instance(user, task, reason, revision, obj, action, outcome, status, state, kind, history_action,
                    close_referrals=False):
    _sync_version_first(_instance_id_of_task(task), obj)
    now = timezone.now()
    with transaction.atomic():
        instance, task, ctx, (as_su, behalf) = _begin_action(user, task, revision, obj, action, reason, True)
        from_step = task.step_key
        _finish_task(instance, task, user, outcome, now)
        if close_referrals:
            _close_referrals(instance, user, now)
        instance.status = status
        instance.current_step = ''
        instance.closed_at = now
        instance.save()
        _history(instance, history_action, task=task, actor=user, on_behalf_of_id=behalf, as_superuser=as_su,
                 from_step=from_step, to_step=state, reason=reason, now=now)
        ctx.spec.on_state_change(ctx.obj, state, instance)
        events.emit(kind, instance, task, [instance.created_by_id], actor_id=user.pk)
    return instance


def return_for_fix(user, task, reason, obj=None, *, revision=None):
    """عودت برای اصلاح به ثبت‌کننده (دلیل اجباری)؛ ارسال دوباره گردش را از نو شروع می‌کند."""
    return _close_instance(user, task, reason, revision, obj, RETURN, WorkflowTask.RETURNED,
                           WorkflowInstance.RETURNED, RETURNED, events.RETURNED, WorkflowStep.RETURN)


def reject(user, task, reason, obj=None, *, revision=None):
    """رد قطعی سند (دلیل اجباری)؛ پایانی است."""
    return _close_instance(user, task, reason, revision, obj, REJECT, WorkflowTask.REJECTED,
                           WorkflowInstance.REJECTED, REJECTED, events.REJECTED, WorkflowStep.REJECT,
                           close_referrals=True)


def cancel(user, instance_or_task, *, reason='', obj=None):
    """
    لغو به دست ثبت‌کننده، فقط در جریان و پیش از اقدام نفر دیگر (رد شدن خودکار اقدام نیست)؛ مدیر کل استثنا ندارد.
    """
    if isinstance(instance_or_task, WorkflowTask):
        instance_id = instance_or_task.instance_id
    elif isinstance(instance_or_task, WorkflowInstance):
        instance_id = instance_or_task.pk
    else:
        instance_id = int(instance_or_task)
    _sync_version_first(instance_id, obj)
    now = timezone.now()
    with transaction.atomic():
        instance = _lock_instance(instance_id)
        if not user.pk or user.pk != instance.created_by_id:
            raise WorkflowPermissionDenied('cancel_not_allowed', 'فقط ثبت‌کنندهٔ سند می‌تواند آن را لغو کند', 403)
        if instance.status != WorkflowInstance.IN_PROGRESS or instance.others_acted:
            raise WorkflowStateError('cancel_not_allowed', 'پس از اقدام نفر دیگر، لغو ممکن نیست', 409)
        _ensure_not_locked(instance.entity_kind, instance.entity_id)
        ctx = _ctx_for(instance, obj)
        _ensure_current_version(instance, ctx, now)
        task = WorkflowTask.objects.select_for_update().filter(
            instance=instance, is_open=True, track=WorkflowTask.TRACK_STEP).first()
        from_step = instance.current_step
        if task is not None:
            holders = _close_task(task, WorkflowTask.CANCELLED, user, now)
            events.emit(events.REMOVED, instance, task, holders)
        _close_referrals(instance, user, now)
        instance.status = WorkflowInstance.CANCELLED
        instance.current_step = ''
        instance.closed_at = now
        instance.revision += 1
        instance.save()
        ctx.spec.on_state_change(ctx.obj, CANCELLED, instance)
        events.emit(events.CANCELLED, instance, task, [user.pk], actor_id=user.pk, step_key=from_step)
        _history(instance, WorkflowStep.CANCEL, task=task, actor=user, from_step=from_step, to_step=CANCELLED,
                 reason=reason, now=now)
    return instance


# ─── ر۱ طرح عودت و برگشت مبلغ: برگشت به مرحلهٔ قبل، باز کردن دوباره، کنار گذاشتن ─────────────

def _live_assignee_ids(instance, step, obj) -> list:
    """امضاکنندگان انتخابی مرحله به ترتیب، فقط کاربر فعال و عضو فعال شرکت نمونه (همان سنجش _compute_recipients)."""
    if obj is None or step.assignees is None:
        return []
    chosen = []
    for uid in step.assignees(obj) or ():
        uid = getattr(uid, 'pk', uid)
        if uid and int(uid) not in chosen:
            chosen.append(int(uid))
    if not chosen:
        return []
    from django.contrib.auth import get_user_model
    active = set(get_user_model().objects.filter(pk__in=chosen, is_active=True).values_list('pk', flat=True))
    if instance.company_id:
        active = {uid for uid, _c in company_member_pairs(active, [instance.company_id])}
    return [uid for uid in chosen if uid in active]


def _back_target(instance, step, obj=None):
    """
    مقصد «برگشت»: step.back_to اگر در این دور اقدام شده و رد نشده باشد؛ وگرنه آخرین مرحلهٔ قبلی با ردیف ACT در
    دور جاری (از submitted_at). None یعنی مقصدی نیست.
    """
    keys = list(instance.step_keys or [])
    earlier = keys[:keys.index(step.key)] if step.key in keys else []
    rows = WorkflowStep.objects.filter(instance=instance, action=WorkflowStep.ACT)
    if instance.submitted_at is not None:
        rows = rows.filter(at__gte=instance.submitted_at)
    acted = set(rows.values_list('from_step', flat=True))
    skip_plan = instance.skip_plan or {}
    spec = workflow_specs().get(instance.workflow_key)
    # مرحلهٔ امضاکنندهٔ انتخابی (assignees) مقصد برگشت نیست، مگر با back_target_ok و امضاکنندهٔ فعال عضو شرکت
    valid_earlier = []
    for k in earlier:
        if spec is None:
            continue
        s = spec.step(k)
        if s is None:
            continue
        if s.assignees is not None:
            if not (s.back_target_ok and _live_assignee_ids(instance, s, obj)):
                continue
        valid_earlier.append(k)
    earlier = valid_earlier
    if step.back_to in earlier and step.back_to not in skip_plan and step.back_to in acted:
        return step.back_to
    return next((k for k in reversed(earlier) if k in acted and k not in skip_plan), None)


def send_back(user, task, reason, obj=None, *, revision=None, internal=False, to_step=None):
    """
    برگشت کار جاری به مرحلهٔ قبلی (دلیل اجباری) بی‌بستن گردش؛ مقصد با _back_target یا to_step و کار مقصد اجباری (forced).
    internal=True: ماژول خودش صدا می‌زند و اقدام send_back لازم نیست در actions مرحله باشد؛ مجوز اقدام همچنان
    سنجیده می‌شود. on_state_change با کلید مرحلهٔ مقصد صدا زده می‌شود و خطای ماژول همه را برمی‌گرداند.
    """
    _sync_version_first(_instance_id_of_task(task), obj)
    now = timezone.now()
    with transaction.atomic():
        instance, task, ctx, (as_su, behalf) = _begin_action(
            user, task, revision, obj, SEND_BACK, reason, True, check_action=not internal)
        from_step = task.step_key
        if to_step is not None:
            # مقصد صریح ماژول: فقط مرحله‌ای پیش از مرحلهٔ جاری در همین نمونه
            keys = list(instance.step_keys or [])
            if to_step not in keys or from_step not in keys or keys.index(to_step) >= keys.index(from_step):
                raise WorkflowStateError('no_back_target', 'مرحلهٔ مقصد برگشت معتبر نیست', 409)
            target_key = to_step
        else:
            target_key = _back_target(instance, ctx.spec.step(from_step), ctx.obj)
        if target_key is None:
            raise WorkflowStateError('no_back_target', 'مرحلهٔ قبلی برای برگشت سند پیدا نشد', 409)
        _finish_task(instance, task, user, WorkflowTask.SENT_BACK, now)
        _enter_step(ctx, instance, ctx.spec.step(target_key), now, force=True)
        instance.save()
        _history(instance, WorkflowStep.SEND_BACK, task=task, actor=user, on_behalf_of_id=behalf,
                 as_superuser=as_su, from_step=from_step, to_step=target_key, reason=reason, now=now)
    return instance


def reopen(user, workflow_key, obj, step_key, reason):
    """
    باز کردن دوبارهٔ گردش پایان‌یافته (نه «پرداخت بیرون از سامانه») در مرحلهٔ step_key با کار اجباری؛ دلیل اجباری.
    مجوز را ماژول می‌سنجد. نمونهٔ در جریان، ردشده یا بی‌نمونه: 409 invalid_state.
    """
    if not (reason or '').strip():
        raise ReasonRequired()
    spec = get_spec(workflow_key)
    step = spec.step(step_key)
    if step is None:
        raise WorkflowError('unknown_step', f'مرحلهٔ «{step_key}» در گردش «{workflow_key}» نیست', 400)
    if step.assignees is not None:
        raise WorkflowError('unknown_step', 'مرحلهٔ امضاکنندهٔ انتخابی دوباره باز نمی‌شود', 400)
    _ensure_not_locked(spec.entity_kind, obj.pk)
    now = timezone.now()
    with transaction.atomic():
        instance = WorkflowInstance.objects.select_for_update().filter(
            workflow_key=workflow_key, entity_kind=spec.entity_kind, entity_id=obj.pk).first()
        if instance is None or instance.status != WorkflowInstance.COMPLETED or instance.settled_outside:
            raise WorkflowStateError('invalid_state', 'فقط گردش پایان‌یافته در سامانه دوباره باز می‌شود', 409)
        ctx = _ctx_for(instance, obj)
        if instance.version != spec.version:
            instance.version = spec.version
            instance.step_keys = spec.step_keys
            instance.skip_plan = {k: v for k, v in (instance.skip_plan or {}).items() if k in spec.step_keys}
        for stale in WorkflowTask.objects.select_for_update().filter(
                instance=instance, is_open=True, track=WorkflowTask.TRACK_STEP):
            _close_task(stale, WorkflowTask.SUPERSEDED, None, now)
        instance.status = WorkflowInstance.IN_PROGRESS
        instance.closed_at = None
        instance.revision += 1
        task, _skip = _enter_step(ctx, instance, step, now, force=True)
        instance.save()
        _history(instance, WorkflowStep.REOPEN, task=task, actor=user, from_step=COMPLETED, to_step=step_key,
                 reason=reason, now=now)
    return instance


def _row_dict(row) -> dict:
    """ردیف مدل به dict JSON-امن (Decimal و تاریخ به رشته) برای نسخهٔ سابقه."""
    data = {f.attname: getattr(row, f.attname) for f in row._meta.concrete_fields}
    return json.loads(json.dumps(data, cls=DjangoJSONEncoder))


def discard(workflow_key, entity_id, user, reason='') -> dict:
    """
    کنار گذاشتن کامل گردش سند (برای حذف کامل به دست ماژول، درون تراکنش حذف سند): کارهای باز مرحله و ارجاع با
    رویداد REMOVED بسته می‌شوند، نسخهٔ سابقه (نمونه، کارها، ردیف‌های سابقه) برگردانده و سپس نمونه حذف می‌شود.
    بی نمونه {}. مجوز را ماژول می‌سنجد.
    """
    spec = get_spec(workflow_key)
    now = timezone.now()
    actor_id = getattr(user, 'pk', None)
    with transaction.atomic():
        instance = WorkflowInstance.objects.select_for_update().filter(
            workflow_key=workflow_key, entity_kind=spec.entity_kind, entity_id=entity_id).first()
        if instance is None:
            return {}
        tasks = list(WorkflowTask.objects.select_for_update().filter(instance=instance).order_by('pk'))
        for task in tasks:
            if task.is_open:
                holders = _close_task(task, WorkflowTask.CANCELLED, user if actor_id else None, now)
                events.emit(events.REMOVED, instance, task, holders, actor_id=actor_id)
        snapshot = {
            'instance': _row_dict(instance),
            'tasks': [_row_dict(t) for t in tasks],
            'steps': [_row_dict(s) for s in WorkflowStep.objects.filter(instance=instance).order_by('pk')],
            'discarded_by_id': actor_id,
            'discarded_at': now.isoformat(),
            'reason': reason or '',
        }
        instance.delete()
    return snapshot


def instance_of(workflow_key, entity_id):
    """نمونهٔ گردش این سند یا None."""
    spec = get_spec(workflow_key)
    return WorkflowInstance.objects.filter(
        workflow_key=workflow_key, entity_kind=spec.entity_kind, entity_id=entity_id).first()


def open_task(workflow_key, entity_id):
    """کار باز این سند یا None."""
    spec = get_spec(workflow_key)
    return WorkflowTask.objects.filter(
        instance__workflow_key=workflow_key, instance__entity_kind=spec.entity_kind,
        instance__entity_id=entity_id, is_open=True, track=WorkflowTask.TRACK_STEP,
    ).select_related('instance').first()


def can_act(user, task, action=None) -> bool:
    """
    فقط‌خواندنی و بی قفل: آیا کاربر همین الان می‌تواند روی این کار مرحله اقدام کند (همان قاعدهٔ `_authorize`:
    دریافت‌کنندهٔ اصلی یا جانشین در بازهٔ امروز؛ هرگز مدیر کل و ثبت‌کنندهٔ سند). با `action`، اقدام هم باید در
    مرحله مجاز باشد. ماژول برای کنش‌های میانیِ مرحله (که خودشان اقدام موتور نیستند) از این استفاده می‌کند.
    """
    if not isinstance(task, WorkflowTask):
        task = WorkflowTask.objects.select_related('instance').filter(pk=task).first()
    if task is None or not task.is_open or task.track != WorkflowTask.TRACK_STEP:
        return False
    instance = task.instance
    if instance.status != WorkflowInstance.IN_PROGRESS:
        return False
    ctx = _ctx_for(instance)
    if action is not None and action not in ctx.spec.step(task.step_key).actions:
        return False
    try:
        _authorize(user, instance, task, ctx, timezone.localdate())
    except WorkflowPermissionDenied:
        return False
    return True


def can_act_referral(user, task) -> bool:
    """
    فقط‌خواندنی و بی‌قفل: آیا کاربر همین الان می‌تواند روی این کار ارجاع اقدام کند (گیرندهٔ اصلی یا جانشین
    معتبر امروز). هرگز استثنا نمی‌دهد.
    """
    if task is None:
        return False
    if not isinstance(task, WorkflowTask):
        try:
            task = WorkflowTask.objects.select_related('instance').filter(pk=int(task)).first()
        except (TypeError, ValueError):
            return False
    if task is None or not task.is_open or task.track != WorkflowTask.TRACK_REFERRAL:
        return False
    try:
        instance = task.instance
        if instance.status in REFERRAL_CLOSED_STATUSES:
            return False
        _authorize_referral(user, instance, task, timezone.localdate())
    except Exception:
        return False
    return True


def kind_has_module_owner(entity_kind) -> bool:
    """آیا ماژولی قلاب مالکیت کار ارجاع (`owns_referral_task:<kind>`) برای این نوع سند ثبت کرده است."""
    if not entity_kind:
        return False
    return bool(contributions(f'owns_referral_task:{entity_kind}'))


def referral_owned_by_module(task) -> bool:
    """آیا این کار ارجاع در اختیار صفحهٔ اختصاصی ماژول است (خطای قلاب = False)."""
    if task is None:
        return False
    if not isinstance(task, WorkflowTask):
        try:
            task = WorkflowTask.objects.select_related('instance').filter(pk=int(task)).first()
        except (TypeError, ValueError):
            return False
        if task is None:
            return False
    if task.track != WorkflowTask.TRACK_REFERRAL or not task.pk or not task.instance_id:
        return False
    kind = getattr(task.instance, 'entity_kind', None)
    if not kind:
        return False
    for fn in contributions(f'owns_referral_task:{kind}'):
        try:
            if fn(task.pk) is True:
                return True
        except Exception:
            continue
    return False


def task_grants_view(user, kind, entity_id) -> bool:
    """
    ت۱۱: کاربر روی این سند کار باز دارد (دریافت‌کنندهٔ اصلی، یا جانشین در بازهٔ امروز). یک پرس‌وجو.
    ماژول فقط برای نمایش جزئیات (خواندن) از این استفاده می‌کند.
    """
    if not getattr(user, 'is_active', False) or not getattr(user, 'pk', None) or not entity_id:
        return False
    today = timezone.localdate()
    return WorkflowTaskRecipient.objects.filter(
        user_id=user.pk, task__is_open=True, task__instance__entity_kind=kind, task__instance__entity_id=entity_id,
    ).filter(
        Q(on_behalf_of__isnull=True) | Q(valid_from__lte=today, valid_to__gte=today)
    ).exists()


# ─── ارجاع (طرح ۲.۳-و) ───────────────────────────────────────────────────────────

MAX_REFERRAL_TARGETS = 20
MAX_TEXT_LENGTH = 4000
REFERRAL_CLOSED_STATUSES = (WorkflowInstance.CANCELLED, WorkflowInstance.REJECTED)


def _instance_id_of(instance_or_id):
    if isinstance(instance_or_id, WorkflowInstance):
        return instance_or_id.pk
    if isinstance(instance_or_id, WorkflowTask):
        return instance_or_id.instance_id
    return int(instance_or_id)


def _hook_allows_refer(user, instance) -> bool:
    """قلاب ماژول can_refer:<entity_kind> (ارجاع ریشه، مثل دبیرخانه)؛ خطای قلاب یعنی منع."""
    from platform_core.registry import contributions
    for fn in contributions(f'can_refer:{instance.entity_kind}'):
        try:
            if fn(user, instance.entity_id) is True:
                return True
        except Exception:
            continue
    return False


def _clean_targets(user, targets, *, allow_self=False) -> list:
    out = []
    try:
        for t in targets or ():
            t = int(t)
            if t not in out:
                out.append(t)
    except (TypeError, ValueError):
        raise WorkflowError('invalid_targets', 'گیرندگان ارجاع نامعتبرند', 400)
    if not out or len(out) > MAX_REFERRAL_TARGETS:
        raise WorkflowError('invalid_targets', f'ارجاع باید ۱ تا {MAX_REFERRAL_TARGETS} گیرنده داشته باشد', 400)
    if user.pk in out and not allow_self:
        raise _self_target()
    return out


def _self_target():
    return WorkflowError('self_target', 'ارجاع به خود ممکن نیست', 400)


def _allows_self_target(instance) -> bool:
    """چ۶: تعریف گردش نمونه «کار برای خودم» را می‌پذیرد (allow_self_target)؛ گردش ناشناخته نه."""
    spec = workflow_specs().get(instance.workflow_key)
    return bool(spec is not None and spec.allow_self_target)


def _refer_not_allowed():
    return WorkflowPermissionDenied('refer_not_allowed', 'شما اجازهٔ ارجاع این سند را ندارید', 403)


def refer(user, instance_or_id, targets, *, kind, instruction='', due_at=None, parent_task=None) -> list:
    """
    ر۶: ارجاع سند به ۱ تا ۲۰ کاربر فعال و عضو شرکت نمونه؛ برای هر گیرنده یک شاخهٔ موازی (کار مسیر referral).
    ارجاع‌دهنده: دریافت‌کنندهٔ معتبر امروز یک کار باز همین نمونه (والد همان کار)، یا کسی که قلاب
    can_refer:<entity_kind> اجازه دهد؛ هرگز مدیر کل (بند ۴-۱ طرح نبودن نفر، 403 superuser_view_only). ارجاع کار
    والد را نمی‌بندد. خروجی کارهای ساخته‌شده.
    """
    if kind not in REFERRAL_KINDS:
        raise WorkflowError('invalid_kind', 'نوع ارجاع باید «ارجاع» یا «برای اطلاع» باشد', 400)
    if not getattr(user, 'is_active', False) or not user.pk:
        raise WorkflowPermissionDenied()
    if user.is_superuser:
        raise superuser_view_only()
    target_ids = _clean_targets(user, targets, allow_self=True)
    instruction = (instruction or '').strip()
    if len(instruction) > MAX_TEXT_LENGTH:
        raise WorkflowError('instruction_too_long', 'دستور ارجاع بیش از اندازه بلند است', 400)
    now = timezone.now()
    if due_at is not None and due_at <= now:
        raise WorkflowError('invalid_due_at', 'مهلت باید در آینده باشد', 400)
    today = timezone.localdate()
    with transaction.atomic():
        instance = _lock_instance(_instance_id_of(instance_or_id))
        if user.pk in target_ids and not _allows_self_target(instance):
            raise _self_target()
        if instance.status in REFERRAL_CLOSED_STATUSES:
            raise WorkflowStateError('instance_closed', 'این سند بسته شده و ارجاع نمی‌پذیرد', 409)
        my_rows = WorkflowTaskRecipient.objects.filter(
            user_id=user.pk, task__instance=instance, task__is_open=True).filter(valid_rows_q(today))
        parent = None
        if parent_task is not None:
            parent = WorkflowTask.objects.select_for_update().filter(pk=_task_id(parent_task)).first()
            if parent is None or parent.instance_id != instance.pk:
                raise WorkflowError('invalid_parent', 'کار والد از این سند نیست', 400)
            if not parent.is_open:
                raise TaskAlreadyDone()
            my_rows = my_rows.filter(task_id=parent.pk)
        row = my_rows.order_by('task_id', 'on_behalf_of_id').first()
        as_su = False
        if row is not None:
            # دریافت‌کنندهٔ کار باز: والد همان کار (اگر داده نشده، اولین کار باز او در این سند)
            if parent is None:
                parent = _lock_task(row.task_id)
        elif parent is not None or not _hook_allows_refer(user, instance):
            raise _refer_not_allowed()
        if (user.pk, instance.company_id) not in company_member_pairs([user.pk], [instance.company_id]):
            raise _refer_not_allowed()
        computed = _referral_recipients(instance, target_ids, today=today)
        if any(not computed[t][0] for t in target_ids):
            raise WorkflowError('target_not_member', 'گیرندهٔ ارجاع باید کاربر فعال همین شرکت باشد', 400)
        created = []
        for target in target_ids:
            principals, subs, _holders = computed[target]
            task = WorkflowTask.objects.create(
                instance=instance, step_key=kind, step_kind=kind, role='', permission='',
                revision=instance.revision, is_open=True, has_recipients=True, opened_at=now,
                track=WorkflowTask.TRACK_REFERRAL, target_user_id=target, parent_task=parent, referred_by=user,
                instruction=instruction, due_at=due_at,
            )
            received, _removed = sync_task_recipients(task, principals, subs, today=today)
            events.emit(events.RECEIVED, instance, task, received, actor_id=user.pk)
            _history(instance, WorkflowStep.REFER, task=task, actor=user,
                     on_behalf_of_id=row.on_behalf_of_id if row is not None else None, as_superuser=as_su,
                     from_step=parent.step_key if parent is not None else '', to_step=kind, now=now)
            created.append(task)
    return created


def _authorize_referral(user, instance, task, today):
    """
    ر۷: فقط گیرندهٔ کار یا جانشین معتبرش (اگر نمونه جانشین بپذیرد)، تازه در لحظهٔ اقدام؛ مدیر کل هرگز (بند ۴-۱
    طرح نبودن نفر) و قاعدهٔ ثبت‌کننده نیست. خروجی on_behalf_of_id.
    """
    if not getattr(user, 'is_active', False) or not user.pk:
        raise WorkflowPermissionDenied()
    if user.is_superuser:
        raise superuser_view_only()
    target = task.target_user_id
    principals, subs, _holders = _referral_recipients(instance, [target], today=today)[target]
    if user.pk in principals:
        return None
    behalf = min((p for s, p, start, end in subs if s == user.pk and row_valid_on(p, start, end, today)),
                 default=None)
    if behalf is None:
        raise WorkflowPermissionDenied()
    return behalf


def complete_referral(user, task, *, action, reply='', revision=None, notify_done=True):
    """
    ر۷: بستن کار ارجاع؛ «ارجاع» با done (پاسخ اختیاری) و «برای اطلاع» با seen. همان قفل نمونه و کار و 409
    task_already_done (ت۱۳). شاخه‌های فرزند باز می‌مانند. خروجی کار بسته‌شده.
    """
    now = timezone.now()
    reply = (reply or '').strip()
    if len(reply) > MAX_TEXT_LENGTH:
        raise WorkflowError('reply_too_long', 'پاسخ بیش از اندازه بلند است', 400)
    with transaction.atomic():
        instance, locked = _lock_open_referral(task)
        behalf = _authorize_referral(user, instance, locked, timezone.localdate())
        if revision is not None and int(revision) != locked.revision:
            raise TaskAlreadyDone()
        expected = WorkflowStep.DONE if locked.step_kind == REFER else WorkflowStep.SEEN
        if action != expected:
            raise _action_not_allowed()
        if reply:
            locked.reply = reply
            locked.save(update_fields=['reply'])
        holders = _close_task(locked, WorkflowTask.ACTED, user, now)
        if notify_done:
            events.emit(events.DONE, instance, locked, {user.pk, locked.referred_by_id}, actor_id=user.pk)
        events.emit(events.REMOVED, instance, locked, holders - {user.pk}, actor_id=user.pk)
        _history(instance, action, task=locked, actor=user, on_behalf_of_id=behalf, from_step=locked.step_key,
                 reason=reply, now=now)
    return locked


def _action_not_allowed():
    return WorkflowPermissionDenied('action_not_allowed', 'این اقدام در این مرحله مجاز نیست', 403)


def _lock_open_referral(task):
    """(نمونه، کار) قفل‌شده به ترتیب ت۱۳ برای کار ارجاع باز؛ کار مرحله 403 و کار بسته 409."""
    instance_id = _instance_id_of_task(task)
    if instance_id is None:
        raise TaskAlreadyDone()
    instance = _lock_instance(instance_id)
    locked = _lock_task(_task_id(task))
    if locked.track != WorkflowTask.TRACK_REFERRAL:
        raise _action_not_allowed()
    if not locked.is_open:
        raise TaskAlreadyDone()
    return instance, locked


def _check_live_non_superuser(user):
    if not getattr(user, 'is_active', False) or not user.pk:
        raise WorkflowPermissionDenied()
    if user.is_superuser:
        raise superuser_view_only()


def _authorize_referrer(user, instance, task):
    """چ۶: فقط ارجاع‌دهندهٔ همین کار، فعال و عضو فعال امروز شرکت نمونه؛ مدیر کل هرگز (بند ۴-۱)."""
    _check_live_non_superuser(user)
    if task.referred_by_id != user.pk:
        raise WorkflowPermissionDenied('not_referrer', 'فقط ارجاع‌دهنده این کار را می‌کند', 403)
    if (user.pk, instance.company_id) not in company_member_pairs([user.pk], [instance.company_id]):
        raise WorkflowPermissionDenied('not_referrer', 'فقط ارجاع‌دهنده این کار را می‌کند', 403)


def decline_referral(user, task, *, reason, revision=None):
    """
    چ۶: «نمی‌توانم» گیرندهٔ کار «ارجاع» (نه «برای اطلاع») با دلیل اجباری؛ کار با نتیجهٔ declined بسته می‌شود و
    دلیل در reply و سابقه می‌ماند. خبر فقط به ارجاع‌دهنده. همان قفل و 409 ت۱۳.
    """
    now = timezone.now()
    reason = (reason or '').strip()
    if not reason:
        raise ReasonRequired('reason_required', 'برای «نمی‌توانم»، نوشتن دلیل الزامی است')
    if len(reason) > MAX_TEXT_LENGTH:
        raise WorkflowError('reply_too_long', 'دلیل بیش از اندازه بلند است', 400)
    with transaction.atomic():
        instance, locked = _lock_open_referral(task)
        behalf = _authorize_referral(user, instance, locked, timezone.localdate())
        if revision is not None and int(revision) != locked.revision:
            raise TaskAlreadyDone()
        if locked.step_kind != REFER:
            raise _action_not_allowed()
        locked.reply = reason
        locked.save(update_fields=['reply'])
        holders = _close_task(locked, WorkflowTask.DECLINED, user, now)
        events.emit(events.DECLINED, instance, locked, {locked.referred_by_id}, actor_id=user.pk)
        events.emit(events.REMOVED, instance, locked, holders - {user.pk}, actor_id=user.pk)
        _history(instance, WorkflowStep.DECLINE, task=locked, actor=user, on_behalf_of_id=behalf,
                 from_step=locked.step_key, reason=reason, now=now)
    return locked


def start_referral(user, task):
    """
    چ۶: «شروع کردم» گیرندهٔ کار «ارجاع»؛ started_at فقط بار اول نوشته می‌شود (بار دوم بی‌تغییر و بی‌خطا).
    کار باز می‌ماند. خروجی کار.
    """
    now = timezone.now()
    with transaction.atomic():
        instance, locked = _lock_open_referral(task)
        behalf = _authorize_referral(user, instance, locked, timezone.localdate())
        if locked.step_kind != REFER:
            raise _action_not_allowed()
        if locked.started_at is None:
            locked.started_at = now
            locked.save(update_fields=['started_at'])
            _history(instance, WorkflowStep.START, task=locked, actor=user, on_behalf_of_id=behalf,
                     from_step=locked.step_key, now=now)
    return locked


def cancel_referral(user, task, *, reason='', by_module=False):
    """
    چ۶: لغو یک شاخهٔ ارجاع باز به دست ارجاع‌دهنده‌اش؛ کار با نتیجهٔ cancelled بسته و از کارتابل دارندگان برداشته
    می‌شود. شاخه‌های فرزند دست نمی‌خورند (مثل complete_referral).
    """
    now = timezone.now()
    reason = (reason or '').strip()
    if len(reason) > MAX_TEXT_LENGTH:
        raise WorkflowError('reason_too_long', 'دلیل بیش از اندازه بلند است', 400)
    with transaction.atomic():
        instance, locked = _lock_open_referral(task)
        if by_module:
            _check_live_non_superuser(user)
        else:
            _authorize_referrer(user, instance, locked)
        holders = _close_task(locked, WorkflowTask.CANCELLED, user, now)
        events.emit(events.REMOVED, instance, locked, holders - {user.pk}, actor_id=user.pk)
        _history(instance, WorkflowStep.CANCEL, task=locked, actor=user, from_step=locked.step_key,
                 reason=reason, now=now)
    return locked


def set_referral_due(user, task, due_at, *, by_module=False):
    """
    چ۶: تغییر مهلت کار ارجاع باز به دست ارجاع‌دهنده؛ مهلت تازه باید در آینده باشد. یادآوری و خبر به بالاتر
    دوباره قابل ارسال می‌شوند (reminder_sent_at و escalated_at خالی).
    """
    now = timezone.now()
    if due_at is None or due_at <= now:
        raise WorkflowError('invalid_due_at', 'مهلت باید در آینده باشد', 400)
    with transaction.atomic():
        instance, locked = _lock_open_referral(task)
        if by_module:
            _check_live_non_superuser(user)
        else:
            _authorize_referrer(user, instance, locked)
        old = locked.due_at
        locked.due_at = due_at
        locked.reminder_sent_at = None
        locked.escalated_at = None
        locked.save(update_fields=['due_at', 'reminder_sent_at', 'escalated_at'])
        _history(instance, WorkflowStep.SET_DUE, task=locked, actor=user, from_step=locked.step_key,
                 reason=f'{old.isoformat() if old else ""} → {due_at.isoformat()}', now=now)
    return locked


def mark_read(user, task) -> bool:
    """ر۸: زمان خواندن ردیف‌های معتبر امروز همین کاربر روی کار باز، فقط بار اول. True اگر چیزی نوشت."""
    if not getattr(user, 'is_active', False) or not getattr(user, 'pk', None):
        return False
    return bool(
        WorkflowTaskRecipient.objects.filter(
            task_id=_task_id(task), task__is_open=True, user_id=user.pk, read_at__isnull=True,
        ).filter(valid_rows_q(timezone.localdate())).update(read_at=timezone.now())
    )


def open_for_referral(workflow_key, obj, user):
    """
    ر۱۵: نمونهٔ گردش «فقط ارجاع» سند (وضعیت completed، بی‌کار مرحله) را می‌سازد یا نمونهٔ موجود را برمی‌گرداند.
    مجوز ساختن را ماژول می‌سنجد.
    """
    spec = get_spec(workflow_key)
    if not spec.referral_only:
        raise WorkflowError('not_referral_only', 'این گردش فقط ارجاع نیست', 400)
    existing = instance_of(workflow_key, obj.pk)
    if existing is not None:
        return existing
    section, project, company_id = _load_scope(spec, obj)
    now = timezone.now()
    instance = WorkflowInstance(
        workflow_key=workflow_key, version=spec.version, entity_kind=spec.entity_kind, entity_id=obj.pk,
        company_id=company_id, section=section, project=project, created_by=user,
        status=WorkflowInstance.COMPLETED, step_keys=[], amount=_amount(spec, obj), summary=_summary(spec, obj),
        submitted_at=now, closed_at=now,
    )
    try:
        with transaction.atomic():
            instance.save()
    except IntegrityError:
        return instance_of(workflow_key, obj.pk)
    return instance


def referral_grants_view(user, kind, entity_id) -> bool:
    """
    ر۱۱: کاربر گیرندهٔ یک کار ارجاع این سند است (باز یا بسته)، یا به جانشینی روی کار ارجاع آن اقدام کرده است.
    ماژول (قلاب can_view) و سابقه از این برای دیدن سند پس از بستن کار استفاده می‌کنند. یک پرس‌وجو.
    """
    if not getattr(user, 'is_active', False) or not getattr(user, 'pk', None) or not entity_id:
        return False
    acted_for = WorkflowStep.objects.filter(task_id=OuterRef('pk'), actor_id=user.pk, on_behalf_of__isnull=False)
    company_ids = set(WorkflowTask.objects.filter(
        track=WorkflowTask.TRACK_REFERRAL, instance__entity_kind=kind, instance__entity_id=entity_id,
    ).filter(Q(target_user_id=user.pk) | Exists(acted_for)).values_list('instance__company_id', flat=True))
    # فقط با عضویت فعال امروز در شرکت نمونه (کسی که از شرکت رفته سابقه را نمی‌بیند)
    return bool(company_ids) and bool(company_member_pairs([user.pk], list(company_ids)))


def participant_grants_view(user, kind, entity_id) -> bool:
    """
    کاربر در گردش این سند شرکت داشته است: ثبت‌کنندهٔ نمونه، انجام‌دهنده یا «به جانشینی از» در یکی از قدم‌ها،
    یا دریافت‌کنندهٔ امروزِ کار باز آن. فقط با عضویت فعال امروز در شرکت نمونه (کسی که از شرکت رفته نمی‌بیند).
    مرحلهٔ ردشده (بی‌کار) دیدن نمی‌دهد. ماژول از این در قلاب can_view برای دیدن سند پس از پایان گردش استفاده می‌کند.
    """
    if not getattr(user, 'is_active', False) or not getattr(user, 'pk', None):
        return False
    try:
        entity_id = int(entity_id)
    except (TypeError, ValueError):
        return False
    acted = WorkflowStep.objects.filter(instance_id=OuterRef('pk')).filter(
        Q(actor_id=user.pk) | Q(on_behalf_of_id=user.pk))
    instances = WorkflowInstance.objects.filter(entity_kind=kind, entity_id=entity_id, company__is_active=True)
    company_ids = set(instances.filter(Q(created_by_id=user.pk) | Exists(acted)).values_list('company_id', flat=True))
    if not company_ids and task_grants_view(user, kind, entity_id):
        company_ids = set(instances.values_list('company_id', flat=True))
    return bool(company_ids) and bool(company_member_pairs([user.pk], list(company_ids)))


def role_covers(user, roles, *, section=None, project=None, company_id=None) -> bool:
    """
    کاربر انتساب فعال با یکی از نقش‌های roles دارد که دامنهٔ سند را می‌پوشاند (همان قاعدهٔ
    covering_assignment_rows): سند بخش‌دار = انتساب همان بخش، پروژهٔ آن یا شرکت آن؛ سند سطح پروژه = انتساب
    همان پروژه یا شرکت آن؛ سند سطح شرکت (section=None و project=None) = فقط انتساب سطح همان شرکت.
    """
    roles = tuple(roles or ())
    if not roles or not getattr(user, 'is_active', False) or not getattr(user, 'pk', None):
        return False
    from companies.models import SectionAssignment
    if section is not None:
        sid, pid, cid = scope_triplet(section)
        scope_q = Q(section_id=sid) | Q(project_id=pid) | Q(company_id=cid)
    elif project is not None:
        _sid, pid, cid = scope_triplet(None, project=project)
        scope_q = Q(project_id=pid) | Q(company_id=cid)
    elif company_id:
        scope_q = Q(company_id=company_id)
    else:
        return False
    return SectionAssignment.objects.filter(scope_q, user_id=user.pk, role__in=roles, is_active=True).filter(
        Q(company__is_active=True) | Q(project__company__is_active=True)
        | Q(section__project__company__is_active=True)).exists()


def set_allow_substitute(instance, value) -> WorkflowInstance:
    """ر۴: پرچم جانشین نمونه؛ ردیف‌های جانشین کارهای باز بی‌درنگ با محاسبهٔ دوباره تازه می‌شوند."""
    from .recompute import recompute_open_tasks
    value = bool(value)
    with transaction.atomic():
        locked = _lock_instance(_instance_id_of(instance))
        if locked.allow_substitute != value:
            locked.allow_substitute = value
            locked.save(update_fields=['allow_substitute', 'updated_at'])
            recompute_open_tasks(company_ids=[locked.company_id])
    return locked
