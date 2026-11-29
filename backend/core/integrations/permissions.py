"""
اجازه‌های بخش «سامانه‌های خارجی».

- مدیر کل (همان قاعدهٔ OperationsGuard فرانت): is_superuser یا admin_all.
- استعلام بانکی و استعلام دوباره برای همه آزاد است (تصمیم کاربر، ۶ آذر ۱۴۰۵) و مجوز جدا نمی‌خواهد؛
  فقط کاربر زنده باید عضو همان شرکت باشد (استعلام به نام شرکت دیگر ممکن نیست). مدیر کل هر شرکت موجودی را دارد.
"""
from accounts.scope import user_company_ids


def _is_live(user) -> bool:
    return bool(user is not None and getattr(user, 'is_authenticated', False) and getattr(user, 'is_active', False))


def is_platform_admin(user) -> bool:
    if not _is_live(user):
        return False
    return bool(user.is_superuser or user.has_perm('accounts.admin_all'))


def _as_company_id(company_id):
    if isinstance(company_id, bool):
        return None
    try:
        return int(company_id)
    except (TypeError, ValueError):
        return None


def _in_company(user, company_id) -> bool:
    if not _is_live(user):
        return False
    cid = _as_company_id(company_id)
    if not cid:
        return False
    if is_platform_admin(user):
        from companies.models import Company
        return Company.objects.filter(pk=cid).exists()
    return cid in user_company_ids(user)


def can_use(user, company_id) -> bool:
    return _in_company(user, company_id)


def can_refresh(user, company_id) -> bool:
    return _in_company(user, company_id)
