"""
دسترسی به کارها و حوزهٔ مخاطبان (بخش ۴.۴ طرح کارها).
"""
from django.contrib.auth import get_user_model
from django.db.models import Q, Value
from django.db.models.functions import Concat

from communications.contact_scope import OUT_OF_SCOPE_MESSAGE, member_company_ids, scope_member_ids

from .errors import TaskError
from .models import TaskUserPolicy

User = get_user_model()

INVALID_TARGETS_MESSAGE = 'گیرندگان نامعتبرند'
SUPERUSER_TARGET_MESSAGE = 'مدیر کل را نمی‌توان مسئول کار کرد'
TARGET_NOT_ALLOWED_MESSAGE = 'این کاربر به کارها دسترسی ندارد'
MAX_ASSIGNEES = 20
ASSIGNABLE_LIMIT = 50


def tasks_allowed(user) -> bool:
    """
    آیا کاربر مجاز به استفاده از سیستم کارها است؟
    کاربر باید فعال باشد، مدیر کل نباشد، عضو حداقل یک شرکت فعال باشد،
    و سیاست ثبت‌شده‌ای با tasks_allowed = False نداشته باشد.
    """
    if not user or not getattr(user, 'is_active', False) or getattr(user, 'is_superuser', False):
        return False
    if not member_company_ids(user):
        return False
    row = TaskUserPolicy.objects.filter(user_id=user.pk).values_list('tasks_allowed', flat=True).first()
    if row is not None and not row:
        return False
    return True


def check_assignees(user, company_id, ids):
    """
    اعتبارسنجی شناسهٔ مسئولان کار (۱ تا ۲۰ عدد صحیح، غیر مدیر کل، دارای دسترسی کار، و درون حوزهٔ مخاطبان).
    خود سازنده همیشه مجاز است. در خطا TaskError با وضعیت ۴۰۰ پرتاب می‌شود.
    """
    if not isinstance(ids, (list, tuple)) or not (1 <= len(ids) <= MAX_ASSIGNEES):
        raise TaskError(INVALID_TARGETS_MESSAGE, status=400, code='invalid_targets')
    clean_ids = []
    for item in ids:
        if isinstance(item, bool) or not isinstance(item, int) or item <= 0:
            raise TaskError(INVALID_TARGETS_MESSAGE, status=400, code='invalid_targets')
        if item not in clean_ids:
            clean_ids.append(item)

    users_by_id = {u.pk: u for u in User.objects.filter(pk__in=clean_ids)}
    if len(users_by_id) != len(clean_ids):
        raise TaskError(INVALID_TARGETS_MESSAGE, status=400, code='invalid_targets')

    user_id = getattr(user, 'pk', None)
    allowed_scope = None
    for tid in clean_ids:
        target = users_by_id[tid]
        if target.is_superuser:
            raise TaskError(SUPERUSER_TARGET_MESSAGE, status=400, code='superuser_target')
        if not tasks_allowed(target):
            raise TaskError(TARGET_NOT_ALLOWED_MESSAGE, status=400, code='target_not_allowed')
        if tid == user_id:
            continue
        if allowed_scope is None:
            allowed_scope = scope_member_ids(user, company_id)
        if tid not in allowed_scope:
            raise TaskError(OUT_OF_SCOPE_MESSAGE, status=400, code='out_of_scope')
    return clean_ids


def assignable_users(user, company_id, q=''):
    """
    تا ۵۰ کاربر مجاز برای سپردن کار در شرکت company_id (اعضای درون حوزه + خود کاربر، فعال،
    غیر مدیر کل، دارای دسترسی کار)، با فیلتر نام یا نام کاربری وقتی q دست‌کم ۲ نویسه دارد.
    """
    if not tasks_allowed(user) or not company_id:
        return []
    try:
        cid = int(company_id)
    except (TypeError, ValueError):
        return []
    if cid <= 0 or cid not in member_company_ids(user):
        return []

    candidate_ids = scope_member_ids(user, cid) | {user.pk}
    blocked_ids = set(
        TaskUserPolicy.objects.filter(user_id__in=candidate_ids, tasks_allowed=False)
        .values_list('user_id', flat=True)
    )
    eligible_ids = candidate_ids - blocked_ids
    if not eligible_ids:
        return []

    qs = User.objects.filter(pk__in=eligible_ids, is_active=True, is_superuser=False)
    q_str = (q or '').strip()
    if len(q_str) >= 2:
        qs = qs.annotate(
            full_name=Concat('first_name', Value(' '), 'last_name')
        ).filter(
            Q(first_name__icontains=q_str)
            | Q(last_name__icontains=q_str)
            | Q(full_name__icontains=q_str)
            | Q(username__icontains=q_str)
        )
    qs = qs.order_by('first_name', 'last_name', 'username')[:ASSIGNABLE_LIMIT]
    return [
        {
            'id': u.pk,
            'name': f'{u.first_name or ""} {u.last_name or ""}'.strip() or u.username,
        }
        for u in qs
    ]
