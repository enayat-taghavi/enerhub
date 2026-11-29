"""
API موتور گردش کار (۲.۳-ب)، زیر api/workflow/. همهٔ نماها IsAuthenticated و همهٔ پرس‌وجوها محدود به کاربر.

قاعدهٔ لو نرفتن وجود (چک‌لیست دامنهٔ شرکت):
- اقدام روی کار: کار ناموجود، یا کار باز که کاربر ردیفی رویش ندارد (و ثبت‌کننده و مدیر کل نیست) = 404.
  کار بسته فقط برای عضو فعال شرکت همان نمونه (یا ثبت‌کننده و مدیر کل) به موتور می‌رسد تا 409 task_already_done
  بی‌تغییر برگردد (ت۱۳: اقدام دوم نفر دیگر)؛ برای بقیه 404. خطای 403 موتور (not_recipient و self_approval) فقط
  برای کسی می‌آید که کار را می‌بیند.
- سابقه و لغو: نمونه‌ای که کاربر دسترسی دیدنش را ندارد = 404.
- سقف و تنظیمات: بی‌مجوز 403 یکسان برای شرکت ناموجود و ناعضو؛ حذف سقفِ نادیدنی 404.
هیچ نمایی رویداد وب‌سوکت شرکت یا عمومی نمی‌فرستد؛ رویدادهای کار فقط از موتور (events.py) می‌آیند.
"""
from datetime import datetime, time
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.db.models import Prefetch, Q
from django.utils import timezone
from django.utils.dateparse import parse_date, parse_datetime
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.audit_utils import log_audit_event
from accounts.permission_admin import member_company_ids
from accounts.scoped_permissions import can, can_at_company_level, can_at_project_level
from companies.models import Company, ProjectSection
from platform_core.registry import contributions, entity_view_decision

from . import engine, policy_admin
from . import serializers as ser
from .errors import TaskAlreadyDone, WorkflowError, WorkflowPermissionDenied
from .models import (WorkflowCompanySettings, WorkflowInstance, WorkflowStep, WorkflowTask, WorkflowTaskRecipient,
                     WorkflowThreshold)
from .queries import count_tasks_for_user, tasks_for_user, unassigned_open_tasks
from .recipients import company_member_pairs, valid_rows_q
from .recompute import safe_recompute
from .registry import APPROVE, workflow_specs
from .substitutes import (AUDIT_MODULE, create_substitute, is_live_superuser, list_substitutes, revoke_substitute,
                          serialize_substitute, substitute_candidates)

THRESHOLD_PERMISSION = 'accounts.perm_workflow_thresholds'
MAX_HOURS = 720
DEFAULT_PAGE_SIZE = 20
MAX_PAGE_SIZE = 100
MSG_USE_MODULE_PAGE = 'این کار را از صفحهٔ خودش انجام دهید.'


def error_response(exc: WorkflowError) -> Response:
    """یک نگاشت برای همهٔ خطاهای موتور: بدنه as_dict() و وضعیت exc.status."""
    return Response(exc.as_dict(), status=exc.status)


def _bad(code, message_fa):
    return WorkflowError(code, message_fa, 400)


def _not_found(message_fa='یافت نشد'):
    return WorkflowError('not_found', message_fa, 404)


def _forbidden():
    return WorkflowError('not_allowed', 'اجازهٔ این کار را ندارید', 403)


def _int(value, name, required=False):
    if value in (None, ''):
        if required:
            raise _bad('invalid_param', f'پارامتر «{name}» الزامی است')
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        raise _bad('invalid_param', f'پارامتر «{name}» نامعتبر است')


def _page_params(request):
    def num(name, default):
        try:
            return int(request.query_params.get(name, default))
        except (TypeError, ValueError):
            return default
    page = max(1, num('page', 1))
    size = min(MAX_PAGE_SIZE, max(1, num('page_size', DEFAULT_PAGE_SIZE)))
    return page, size


def _paged(request, qs, count):
    page, size = _page_params(request)
    start = (page - 1) * size
    now = timezone.now()
    results = [ser.task_card(t, now, user=request.user) for t in qs[start:start + size]]
    return Response({'count': count, 'results': results, 'page': page, 'page_size': size})


class WorkflowAPIView(APIView):
    permission_classes = [IsAuthenticated]

    def handle_exception(self, exc):
        if isinstance(exc, WorkflowError):
            return error_response(exc)
        return super().handle_exception(exc)


# ─── کارهای من ───────────────────────────────────────────────────────────────

class MyTasksView(WorkflowAPIView):
    def get(self, request):
        company = _int(request.query_params.get('company'), 'company')
        workflow = request.query_params.get('workflow') or None
        track = request.query_params.get('track') or None
        if track is not None and track not in (WorkflowTask.TRACK_STEP, WorkflowTask.TRACK_REFERRAL):
            raise _bad('invalid_param', 'پارامتر «track» باید step یا referral باشد')
        unread = request.query_params.get('unread') in ('1', 'true')
        qs = tasks_for_user(request.user)
        if company is None and workflow is None and track is None and not unread:
            count = count_tasks_for_user(request.user)
        else:
            if company is not None:
                qs = qs.filter(instance__company_id=company)
            if workflow is not None:
                qs = qs.filter(instance__workflow_key=workflow)
            if track is not None:
                qs = qs.filter(track=track)
            if unread:
                # ر۸: هیچ ردیف معتبر امروز این کاربر خوانده نشده (هم‌سان با read_at کارت)
                read = WorkflowTaskRecipient.objects.filter(user_id=request.user.pk, read_at__isnull=False).filter(
                    valid_rows_q(timezone.localdate()))
                qs = qs.exclude(id__in=read.values('task_id'))
            count = qs.count()
        return _paged(request, qs, count)


class MyTasksCountView(WorkflowAPIView):
    def get(self, request):
        return Response({'count': count_tasks_for_user(request.user)})


class UnassignedTasksView(WorkflowAPIView):
    def get(self, request):
        if not is_live_superuser(request.user):
            raise WorkflowError('superuser_only', 'این فهرست فقط برای مدیر کل سامانه است', 403)
        company = _int(request.query_params.get('company'), 'company')
        qs = unassigned_open_tasks(request.user, company_id=company)
        return _paged(request, qs, qs.count())


def superuser_blind(kind) -> bool:
    """
    نوع سندی که مدیر کل حتی نمی‌بیند (نقطهٔ توسعهٔ superuser_blind_kinds؛ چ۶ تصمیم ۹: کار چت فقط برای سازنده،
    گیرنده‌ها و جانشین معتبر). پاسخ 404 مثل هر کاربر بیرونی.
    """
    return bool(kind) and kind in set(contributions('superuser_blind_kinds'))


def _task_visible(user, task) -> bool:
    if is_live_superuser(user):
        return not superuser_blind(task.instance.entity_kind)
    inst = task.instance
    if inst.created_by_id == user.pk:
        return True
    if task.is_open:
        return WorkflowTaskRecipient.objects.filter(task_id=task.pk, user_id=user.pk).exists()
    if task.track == WorkflowTask.TRACK_REFERRAL:
        # کار بستهٔ ارجاع (دستور و پاسخ): فقط گیرنده، ارجاع‌دهنده و انجام‌دهندگان سابقهٔ همین نمونه
        if user.pk in (task.target_user_id, task.referred_by_id):
            return True
        return WorkflowStep.objects.filter(instance_id=inst.pk).filter(
            Q(actor_id=user.pk) | Q(on_behalf_of_id=user.pk)).exists()
    return (user.pk, inst.company_id) in company_member_pairs([user.pk], [inst.company_id])


def _visible_task(user, task_id):
    task = WorkflowTask.objects.select_related('instance').filter(pk=task_id).first()
    if task is None or not getattr(user, 'is_active', False) or not _task_visible(user, task):
        raise _not_found('کار یافت نشد')
    return task


class TaskDeleteDocumentView(WorkflowAPIView):
    """
    «حذف» از کارت «کارهای من»: فقط گیرندهٔ کار باز همین کاربر (نه مدیر کل نگاه‌کننده) و فقط وقتی قلاب ماژول اجازه
    بدهد؛ حذف با قاعده‌ها و نسخهٔ ممیزی خود ماژول (delete_document).
    """
    def post(self, request, task_id):
        task = _visible_task(request.user, task_id)
        if not task.is_open or not tasks_for_user(request.user).filter(pk=task.pk).exists():
            raise _not_found('کار یافت نشد')
        spec = workflow_specs().get(task.instance.workflow_key)
        if spec is None or spec.delete_document is None or not ser._can_delete_document(spec, task, request.user):
            raise WorkflowError('delete_not_allowed', 'این سند از این‌جا حذف نمی‌شود.', 403)
        with transaction.atomic():
            spec.delete_document(request, task.instance.entity_id)
        return Response({'message': 'سند حذف شد.'})


class TaskActionView(WorkflowAPIView):
    STEP_ACTIONS = ('act', 'return', 'reject', 'send_back')
    REFERRAL_ACTIONS = (WorkflowStep.DONE, WorkflowStep.SEEN)

    def post(self, request, task_id):
        action = request.data.get('action')
        if action not in self.STEP_ACTIONS + self.REFERRAL_ACTIONS:
            raise _bad('invalid_action', 'اقدام باید یکی از act، return، reject، send_back، done یا seen باشد')
        revision = _int(request.data.get('revision'), 'revision')
        reason = str(request.data.get('reason') or request.data.get('reply') or '').strip()
        task = _visible_task(request.user, task_id)
        if is_live_superuser(request.user):
            # بند ۴-۱ طرح نبودن نفر: مدیر کل کار را می‌بیند ولی اقدام نمی‌کند (کار باز یا بسته)
            raise engine.superuser_view_only()
        if not task.is_open:
            # کار بسته: همان 409 موتور، بی‌اجرای موتور (هم‌سان‌سازی نسخه فقط برای کسی که اجازهٔ اقدام دارد)
            raise TaskAlreadyDone()
        if action in self.REFERRAL_ACTIONS:
            if engine.referral_owned_by_module(task):
                return Response({'error': MSG_USE_MODULE_PAGE, 'code': 'use_module_page'}, status=403)
            # ر۷: موتور کار مرحله را با action_not_allowed رد می‌کند (و act روی کار ارجاع را هم)
            closed = engine.complete_referral(request.user, task, action=action, reply=reason, revision=revision)
            return Response({**ser.instance_state(closed.instance), 'task_id': closed.pk, 'outcome': closed.outcome})
        if action == 'act':
            inst = engine.act(request.user, task, reason=reason, revision=revision)
        elif action == 'return':
            inst = engine.return_for_fix(request.user, task, reason, revision=revision)
        elif action == 'send_back':
            inst = engine.send_back(request.user, task, reason, revision=revision)
        else:
            inst = engine.reject(request.user, task, reason, revision=revision)
        return Response(ser.instance_state(inst))


# ─── سابقه و لغو ─────────────────────────────────────────────────────────────

def visible_instances(user, instances, kind, entity_id) -> list:
    """
    نمونه‌هایی از یک سند که کاربر می‌تواند سابقه‌شان را ببیند: مدیر کل فعال، کار باز روی سند (task_grants_view)،
    ثبت‌کننده، انجام‌دهنده یا «به جانشینی از» در قدم‌ها، یا view_permission اعلام‌شدهٔ گردش در بخش نمونه.
    """
    if not instances or not getattr(user, 'is_active', False):
        return []
    if is_live_superuser(user) and superuser_blind(kind):
        return []
    # قلاب دیدن ماژول (ص۲ طرح ۲.۶): منع = هیچ سابقه‌ای، اجازه = همه، بی‌نظر = قاعدهٔ زیر
    decision = entity_view_decision(user, kind, entity_id)
    if decision is False:
        return []
    if (decision is True or is_live_superuser(user) or engine.task_grants_view(user, kind, entity_id)
            or engine.referral_grants_view(user, kind, entity_id)):
        return list(instances)
    specs = workflow_specs()
    out = []
    for inst in instances:
        if inst.created_by_id == user.pk or any(user.pk in (s.actor_id, s.on_behalf_of_id) for s in inst.steps.all()):
            out.append(inst)
            continue
        spec = specs.get(inst.workflow_key)
        if spec is None or not spec.view_permission:
            continue
        # سند سطح شرکت (ص۷ طرح ۳.۶): مجوز دیدن از سطح همان شرکت؛ سطح پروژه: پروژه یا شرکت؛ بخش‌دار: بخش
        if inst.section_id:
            allowed = can(user, spec.view_permission, inst.section)
        elif inst.project_id:
            allowed = can_at_project_level(user, spec.view_permission, inst.project)
        else:
            allowed = can_at_company_level(user, spec.view_permission, inst.company_id)
        if allowed:
            out.append(inst)
    return out


def _instances_of(kind, entity_id, pk=None):
    qs = WorkflowInstance.objects.select_related('created_by', 'company', 'project', 'section').prefetch_related(
        Prefetch('steps', queryset=WorkflowStep.objects.select_related('actor', 'on_behalf_of').order_by('at', 'id')))
    if pk is not None:
        return list(qs.filter(pk=pk))
    return list(qs.filter(entity_kind=kind, entity_id=entity_id).order_by('id'))


class HistoryView(WorkflowAPIView):
    def get(self, request):
        kind = (request.query_params.get('kind') or '').strip()
        entity_id = _int(request.query_params.get('id'), 'id', required=True)
        if not kind:
            raise _bad('invalid_param', 'پارامتر «kind» الزامی است')
        visible = visible_instances(request.user, _instances_of(kind, entity_id), kind, entity_id)
        if not visible:
            raise _not_found('سابقه‌ای یافت نشد')
        return Response({'entity_kind': kind, 'entity_id': entity_id,
                         'instances': [ser.history_instance(i, request.user) for i in visible]})


class InstanceCancelView(WorkflowAPIView):
    def post(self, request, instance_id):
        found = _instances_of(None, None, pk=instance_id)
        if not found or not visible_instances(request.user, found, found[0].entity_kind, found[0].entity_id):
            raise _not_found('گردش یافت نشد')
        reason = str(request.data.get('reason') or '').strip()
        inst = engine.cancel(request.user, found[0].pk, reason=reason)
        return Response(ser.instance_state(inst))


# ─── ارجاع (ر۸ و ر۱۴ طرح ۲.۳-و) ─────────────────────────────────────────────
# open_for_referral و set_allow_substitute عمداً API ندارند (ماژول با مجوز خودش صدا می‌زند).

class TaskReadView(WorkflowAPIView):
    def post(self, request, task_id):
        task = _visible_task(request.user, task_id)
        return Response({'read': engine.mark_read(request.user, task)})


def _parse_due_at(value):
    if value in (None, ''):
        return None
    raw = str(value).strip()
    parsed = None
    if len(raw) == 10:
        try:
            parsed_date = parse_date(raw)
        except ValueError:
            parsed_date = None
        if parsed_date is not None:
            parsed = datetime.combine(parsed_date, time(23, 59, 59))
    if parsed is None:
        try:
            parsed = parse_datetime(raw)
        except ValueError:
            parsed = None
    if parsed is None:
        raise _bad('invalid_due_at', 'مهلت نامعتبر است')
    if timezone.is_naive(parsed):
        parsed = timezone.make_aware(parsed, timezone.get_current_timezone())
    return parsed


class InstanceReferView(WorkflowAPIView):
    def post(self, request, instance_id):
        user = request.user
        inst = WorkflowInstance.objects.filter(pk=instance_id).first()
        # ر۱۴: بی‌دسترسی به سند یا بی‌اجازهٔ ارجاع = 404 (وجود سند لو نرود)
        if inst is None or not getattr(user, 'is_active', False) or not (
                visible_instances(user, [inst], inst.entity_kind, inst.entity_id)
                or engine._hook_allows_refer(user, inst)):
            raise _not_found('گردش یافت نشد')
        if engine.kind_has_module_owner(inst.entity_kind):
            can_refer_here = (
                not user.is_superuser
                and (user.pk, inst.company_id) in company_member_pairs([user.pk], [inst.company_id])
                and (
                    WorkflowTaskRecipient.objects.filter(
                        user_id=user.pk, task__instance=inst, task__is_open=True,
                    ).filter(valid_rows_q(timezone.localdate())).exists()
                    or engine._hook_allows_refer(user, inst)
                )
            )
            if can_refer_here:
                return Response({'error': MSG_USE_MODULE_PAGE, 'code': 'use_module_page'}, status=403)
            raise _not_found('گردش یافت نشد')
        data = request.data
        if not hasattr(data, 'get'):
            raise _bad('invalid_param', 'بدنهٔ درخواست نامعتبر است')
        targets = data.get('targets')
        if not isinstance(targets, (list, tuple)):
            raise _bad('invalid_targets', 'گیرندگان ارجاع نامعتبرند')
        instruction = data.get('instruction') or ''
        if not isinstance(instruction, str):
            raise _bad('invalid_param', 'دستور ارجاع نامعتبر است')
        try:
            created = engine.refer(user, inst.pk, targets, kind=str(data.get('kind') or ''),
                                   instruction=instruction, due_at=_parse_due_at(data.get('due_at')),
                                   parent_task=_int(data.get('parent_task'), 'parent_task'))
        except WorkflowPermissionDenied:
            raise _not_found('گردش یافت نشد')
        tasks = (WorkflowTask.objects.filter(pk__in=[t.pk for t in created])
                 .select_related('instance', 'instance__section', 'instance__company', 'referred_by')
                 .order_by('id'))
        now = timezone.now()
        return Response([ser.task_card(t, now) for t in tasks], status=201)


class InstanceReferralsView(WorkflowAPIView):
    def get(self, request, instance_id):
        found = _instances_of(None, None, pk=instance_id)
        if not found or not visible_instances(request.user, found, found[0].entity_kind, found[0].entity_id):
            raise _not_found('گردش یافت نشد')
        tasks = (WorkflowTask.objects.filter(instance_id=instance_id, track=WorkflowTask.TRACK_REFERRAL)
                 .select_related('target_user', 'referred_by', 'closed_by').order_by('opened_at', 'id'))
        user = request.user
        full = is_live_superuser(user) or found[0].created_by_id == user.pk
        # دستور و پاسخ هر شاخه فقط برای طرف‌های همان شاخه (گیرنده و ارجاع‌دهنده)، ثبت‌کننده و مدیر کل
        nodes = [ser.referral_node(t, with_text=full or user.pk in (t.target_user_id, t.referred_by_id))
                 for t in tasks]
        return Response({'instance_id': instance_id, 'referrals': nodes})


class DefinitionsView(WorkflowAPIView):
    def get(self, request):
        specs = workflow_specs()
        return Response([ser.definition(specs[k]) for k in sorted(specs)])


# ─── سقف مبلغ (ت۹) و تنظیمات شرکت (ت۱۲) ─────────────────────────────────────

def can_edit_company_settings(user, company_id) -> bool:
    """مدیر کل فعال، یا perm_workflow_thresholds و عضو همان شرکت (قاعدهٔ ۲ ت۱۰ طرح ۲.۲)."""
    if not company_id or not getattr(user, 'is_active', False):
        return False
    if is_live_superuser(user):
        return True
    return user.has_perm(THRESHOLD_PERMISSION) and company_id in member_company_ids(user)


def _require_editor(user, company_id):
    if not can_edit_company_settings(user, company_id):
        raise _forbidden()


def _audit(user, action, target_model, target_id, company_id, before=None, after=None, details=None):
    log_audit_event(AUDIT_MODULE, action, target_model=target_model, target_object_id=target_id,
                    target_repr=f'{target_model} #{target_id}', severity='warning', user=user,
                    before_state=before, after_state=after, company_id=company_id, details=details or {})


def _threshold_state(row):
    return {'workflow_key': row.workflow_key, 'step_key': row.step_key, 'company_id': row.company_id,
            'section_id': row.section_id, 'amount': str(row.amount)}


def _threshold_company_id(row):
    return row.company_id or (row.section.project.company_id if row.section_id else None)


class ThresholdListView(WorkflowAPIView):
    def get(self, request):
        company_id = _int(request.query_params.get('company'), 'company', required=True)
        _require_editor(request.user, company_id)
        rows = (WorkflowThreshold.objects.filter(Q(company_id=company_id) | Q(section__project__company_id=company_id))
                .select_related('section', 'updated_by').order_by('workflow_key', 'step_key', 'id'))
        return Response([ser.threshold_row(r) for r in rows])

    def post(self, request):
        data = request.data
        company_id = _int(data.get('company'), 'company', required=True)
        _require_editor(request.user, company_id)
        section_id = _int(data.get('section'), 'section')
        workflow_key = str(data.get('workflow_key') or '')
        step_key = str(data.get('step_key') or '')
        spec = workflow_specs().get(workflow_key)
        if spec is None:
            raise _bad('unknown_workflow', 'گردش کار تعریف نشده است')
        step = spec.step(step_key)
        if step is None:
            raise _bad('unknown_step', 'مرحله در این گردش تعریف نشده است')
        if step.kind != APPROVE:
            raise _bad('not_approve_step', 'سقف مبلغ فقط برای مرحله‌های «تأیید» است')
        if not step.amount_threshold:
            raise _bad('threshold_not_allowed', 'این مرحله سقف مبلغ شرکتی ندارد')
        try:
            amount = Decimal(str(data.get('amount')))
        except (InvalidOperation, TypeError, ValueError):
            raise _bad('invalid_amount', 'سقف مبلغ نامعتبر است')
        if not amount.is_finite() or amount < 0 or amount >= Decimal('1e22'):
            raise _bad('invalid_amount', 'سقف مبلغ باید عددی صفر یا مثبت باشد')
        amount = amount.quantize(Decimal('0.01'))
        if not Company.objects.filter(pk=company_id).exists():
            raise _not_found('شرکت یافت نشد')
        if section_id is not None and not ProjectSection.objects.filter(
                pk=section_id, project__company_id=company_id).exists():
            raise _bad('section_not_in_company', 'این بخش در شرکت داده‌شده نیست')
        target = {'section_id': section_id} if section_id is not None else {'company_id': company_id}
        with transaction.atomic():
            row = WorkflowThreshold.objects.select_for_update().filter(
                workflow_key=workflow_key, step_key=step_key, **target).first()
            before = _threshold_state(row) if row else None
            if row is None:
                row = WorkflowThreshold(workflow_key=workflow_key, step_key=step_key, **target)
            row.amount = amount
            row.updated_by = request.user
            row.save()
            _audit(request.user, 'UPDATE' if before else 'CREATE', 'WorkflowThreshold', row.pk, company_id,
                   before=before, after=_threshold_state(row))
        row = WorkflowThreshold.objects.select_related('section', 'updated_by').get(pk=row.pk)
        return Response(ser.threshold_row(row), status=200 if before else 201)


class ThresholdDetailView(WorkflowAPIView):
    def delete(self, request, threshold_id):
        row = WorkflowThreshold.objects.select_related('section__project').filter(pk=threshold_id).first()
        company_id = _threshold_company_id(row) if row else None
        if row is None or not can_edit_company_settings(request.user, company_id):
            raise _not_found('سقف یافت نشد')
        before = _threshold_state(row)
        with transaction.atomic():
            row.delete()
            _audit(request.user, 'DELETE', 'WorkflowThreshold', threshold_id, company_id, before=before)
        return Response(status=204)


def _settings_payload(row, creator_may_approve_own):
    return {'company_id': row.company_id, 'reminder_hours': row.reminder_hours,
            'escalation_hours': row.escalation_hours, 'creator_may_approve_own': creator_may_approve_own,
            'is_default': row.pk is None,
            'updated_at': row.updated_at.isoformat() if row.updated_at else None}


class CompanySettingsView(WorkflowAPIView):
    """
    مهلت‌ها (ت۱۲) و، برای سازگاری نسخهٔ قدیم فرانت (ق۱۷)، «تأیید سند خود» که از طرح نبودن نفر روی ردیف پیش‌فرض
    WorkflowPolicy شرکت خوانده و نوشته می‌شود (ستون قدیم دیگر نه خوانده و نه نوشته می‌شود).
    """
    def get(self, request, company_id):
        _require_editor(request.user, company_id)
        return Response(_settings_payload(WorkflowCompanySettings.for_company(company_id),
                                          policy_admin.company_creator_flag(company_id)))

    def put(self, request, company_id):
        _require_editor(request.user, company_id)
        if not Company.objects.filter(pk=company_id).exists():
            raise _not_found('شرکت یافت نشد')
        with transaction.atomic():
            # همان قفل و ترتیب policy_admin.apply (شرکت ← ردیف تنظیم) تا تأیید پیش‌نمایش هم‌زمان کهنه نشود
            Company.objects.select_for_update().filter(pk=company_id).exists()
            row = (WorkflowCompanySettings.objects.select_for_update().filter(company_id=company_id).first()
                   or WorkflowCompanySettings(company_id=company_id))
            before = None if row.pk is None else {'reminder_hours': row.reminder_hours,
                                                  'escalation_hours': row.escalation_hours}
            was_self_approval = policy_admin.company_creator_flag(company_id)
            reminder = _int(request.data.get('reminder_hours', row.reminder_hours), 'reminder_hours', required=True)
            escalation = _int(request.data.get('escalation_hours', row.escalation_hours), 'escalation_hours',
                              required=True)
            if not (1 <= reminder < escalation <= MAX_HOURS):
                raise _bad('invalid_hours',
                           f'مدت یادآوری باید دست‌کم ۱ ساعت و کمتر از مدت خبر به بالاتر باشد و آن حداکثر {MAX_HOURS} ساعت')
            self_approval = request.data.get('creator_may_approve_own', was_self_approval)
            if not isinstance(self_approval, bool):
                raise _bad('invalid_creator_may_approve_own', 'مقدار «ایجادکننده سند خودش را تأیید کند» نامعتبر است')
            row.reminder_hours = reminder
            row.escalation_hours = escalation
            row.updated_by = request.user
            row.save()
            _audit(request.user, 'UPDATE' if before else 'CREATE', 'WorkflowCompanySettings', row.pk, company_id,
                   before=before, after={'reminder_hours': reminder, 'escalation_hours': escalation})
            if 'creator_may_approve_own' in request.data and self_approval != was_self_approval:
                policy_admin.set_company_creator_flag(request.user, company_id, self_approval)
                # گام ط: دریافت‌کنندگان کارهای باز این شرکت با تنظیم تازه (ثبت‌کننده افزوده یا کم می‌شود)
                transaction.on_commit(lambda: safe_recompute(company_ids={company_id}))
        return Response(_settings_payload(row, self_approval))


# ─── تنظیم «نبودن نفر در مرحله» (طرح ۱۲ آبان ۱۴۰۵، بند ۴-۴) ──────────────────

def _policy_values(request, company_id, workflow_key):
    data = request.data if isinstance(request.data, dict) else {}
    return policy_admin.clean_values(data.get('values', data), company_id, workflow_key)


def _confirm_token(request):
    data = request.data if isinstance(request.data, dict) else {}
    return data.get('confirm_token') or request.query_params.get('confirm_token')


def _policy_response(company_id, result):
    return Response({**policy_admin.company_policy(company_id), 'applied': result['preview'],
                     'stats': result['stats']})


class CompanyPolicyView(WorkflowAPIView):
    """GET تنظیم شرکت و همهٔ گردش‌ها؛ PUT پیش‌فرض شرکت با confirm_token پیش‌نمایش."""
    def get(self, request, company_id):
        _require_editor(request.user, company_id)
        if not Company.objects.filter(pk=company_id).exists():
            raise _not_found('شرکت یافت نشد')
        return Response(policy_admin.company_policy(company_id))

    def put(self, request, company_id):
        _require_editor(request.user, company_id)
        values = _policy_values(request, company_id, '')
        return _policy_response(company_id, policy_admin.apply(
            request.user, company_id, '', values, _confirm_token(request)))


class CompanyPolicyPreviewView(WorkflowAPIView):
    """POST پیش‌نمایش بی‌نوشتن: {workflow_key، values} یا {workflow_key، reset: true} (برگشت به پیش‌فرض شرکت)."""
    def post(self, request, company_id):
        _require_editor(request.user, company_id)
        if not Company.objects.filter(pk=company_id).exists():
            raise _not_found('شرکت یافت نشد')
        data = request.data if isinstance(request.data, dict) else {}
        key = policy_admin.resolve_workflow_key(data.get('workflow_key'))
        if data.get('reset') is True:
            if not key:
                raise _bad('invalid_reset', 'پیش‌فرض شرکت برگشت ندارد')
            values = None
        else:
            values = _policy_values(request, company_id, key)
        return Response(policy_admin.simulate(company_id, key, values))


class WorkflowPolicyView(WorkflowAPIView):
    """PUT تنظیم جدای یک گردش؛ DELETE = برگشت به پیش‌فرض شرکت. هر دو با confirm_token پیش‌نمایش."""
    def put(self, request, company_id, workflow_key):
        _require_editor(request.user, company_id)
        key = policy_admin.resolve_workflow_key(workflow_key)
        values = _policy_values(request, company_id, key)
        return _policy_response(company_id, policy_admin.apply(
            request.user, company_id, key, values, _confirm_token(request)))

    def delete(self, request, company_id, workflow_key):
        _require_editor(request.user, company_id)
        key = policy_admin.resolve_workflow_key(workflow_key)
        return _policy_response(company_id, policy_admin.apply(
            request.user, company_id, key, None, _confirm_token(request)))


# ─── جانشین موقت (ت۱۰) ───────────────────────────────────────────────────────

class SubstituteListView(WorkflowAPIView):
    def get(self, request):
        qs, manager_mode = list_substitutes(request.user, request.query_params.get('principal'))
        today = timezone.localdate()
        return Response([serialize_substitute(r, request.user, manager_mode, today) for r in qs])

    def post(self, request):
        d = request.data
        row = create_substitute(request.user, substitute_id=d.get('substitute_id'), start_date=d.get('start_date'),
                                end_date=d.get('end_date'), principal_id=d.get('principal_id'),
                                company_id=d.get('company_id'))
        row = (type(row).objects.select_related('principal', 'substitute', 'company', 'created_by', 'revoked_by')
               .get(pk=row.pk))
        return Response(serialize_substitute(row, request.user, row.principal_id != request.user.pk), status=201)


class SubstituteCandidatesView(WorkflowAPIView):
    def get(self, request):
        p = request.query_params
        return Response(substitute_candidates(request.user, p.get('principal'), p.get('company')))


class SubstituteDetailView(WorkflowAPIView):
    def delete(self, request, substitute_id):
        row = revoke_substitute(request.user, substitute_id)
        row = (type(row).objects.select_related('principal', 'substitute', 'company', 'created_by', 'revoked_by')
               .get(pk=row.pk))
        return Response(serialize_substitute(row, request.user))
