"""
رویدادهای دسترسی در دفتر تغییرها (بند ۳.۴): این رویدادها به یک کاربر تعلق دارند (owner_id)، نه به یک سند.

- حذف پیوند کاربر با شرکت (UserCompanyAccess) ← `access_revoked`: کلاینت دادهٔ خواندنی آن شرکت را برمی‌دارد
  (صف هرگز پاک نمی‌شود).
- هر تغییر انتساب (ساخت، غیرفعال‌شدن، تغییر نقش یا حذف SectionAssignment) و تغییر سطح بخش‌های پیوند ←
  `access_changed`: دامنهٔ دید کاربر عوض شده و دلتای سندها کافی نیست؛ کلاینت «بستهٔ کاری» آن شرکت را دوباره
  می‌گیرد (پاسخ 403 tenant_access_denied یعنی عضویت هم رفته است).
"""
from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver

from companies.models import SectionAssignment, UserCompanyAccess


def record_user_access_event(user_id, company_id, action):
    from .models import SyncChange
    if not user_id or not company_id:
        return
    row = SyncChange.objects.create(company_id=int(company_id), doc_type='access', doc_id=None, action=action,
                                    owner_id=int(user_id))
    # گام ۹: به کانال شخصی همان کاربر (دامنهٔ شرکت‌های اتصال زنده‌اش هم دوباره حساب می‌شود)
    from .live import note
    note(row.company_id, row.id, owner_id=row.owner_id)


def _assignment_company_id(assignment):
    if assignment.company_id:
        return assignment.company_id
    try:
        if assignment.project_id:
            return assignment.project.company_id
        if assignment.section_id:
            return assignment.section.project.company_id
    except Exception:  # پروژه/بخش هم‌زمان حذف شده؛ رویداد شرکت را دیگر نمی‌توان ساخت
        return None
    return None


@receiver(post_delete, sender=UserCompanyAccess, dispatch_uid='sync_log_access_revoked')
def _on_company_access_deleted(sender, instance, **kwargs):
    from .models import SyncChange
    record_user_access_event(instance.user_id, instance.company_id, SyncChange.ACTION_ACCESS_REVOKED)


@receiver(post_save, sender=UserCompanyAccess, dispatch_uid='sync_log_access_link_changed')
def _on_company_access_saved(sender, instance, raw=False, **kwargs):
    from .models import SyncChange
    if raw:
        return
    record_user_access_event(instance.user_id, instance.company_id, SyncChange.ACTION_ACCESS_CHANGED)


@receiver(post_save, sender=SectionAssignment, dispatch_uid='sync_log_assignment_saved')
@receiver(post_delete, sender=SectionAssignment, dispatch_uid='sync_log_assignment_deleted')
def _on_assignment_changed(sender, instance, raw=False, **kwargs):
    from .models import SyncChange
    if raw:
        return
    record_user_access_event(instance.user_id, _assignment_company_id(instance), SyncChange.ACTION_ACCESS_CHANGED)
