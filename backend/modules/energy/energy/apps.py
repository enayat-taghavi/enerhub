from django.apps import AppConfig

# نقش‌های انتساب به بخش که این ماژول به هسته اعلام می‌کند (contribute('section_roles', ...)): (کلید، برچسب، رتبه).
# رتبه بالاترین نقش کاربر در یک بخش را تعیین می‌کند. کلیدی که ماژول دیگری هم اعلام کرده باید همان برچسب و رتبه را
# داشته باشد (وگرنه ValueError)؛ کلید نقش حداکثر ۳۰ نویسه است. defaults مجوزهای بخشی module.py به این کلیدها اشاره می‌کند.
SECTION_ROLES = (
    ('energy_member', 'عضو بهینه‌سازی مصرف گاز', 10),
    ('energy_admin', 'مدیر بهینه‌سازی مصرف گاز', 20),
)


class EnergyConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'energy'
    verbose_name = 'بهینه‌سازی مصرف گاز'

    def ready(self):
        # ثبت خودکار ماژول در رجیستری قابلیت‌های پلتفرم هسته (platform_core)
        from platform_core.registry import register_module
        from platform_core.module_catalog import MODULE_CATALOG
        if 'energy' in MODULE_CATALOG:
            register_module(MODULE_CATALOG['energy'])
        from platform_core.registry import contribute
        contribute('section_roles', SECTION_ROLES)

        # هم‌خوان‌سازی وضعیت درخواست‌ها با key-list کاروران (هر حساب هر KARVAR_SYNC_MINUTES دقیقه)
        from .services import scheduler_step
        contribute('workflow_scheduler_steps', ('energy_karvar_sync', scheduler_step))
        # دسته‌ی ورود فهرست هدف که رشته‌ی پس‌زمینه‌اش مرده یا شروع نشده دوباره اجرا می‌شود (targets.py)
        from .targets import scheduler_step as target_import_step
        contribute('workflow_scheduler_steps', ('energy_target_import', target_import_step))
        # خروجی مرده «ناموفق» می‌شود و فایل خروجی کهنه (رونوشت داده) پاک می‌شود (target_exports.py)
        from .target_exports import scheduler_step as target_export_step
        contribute('workflow_scheduler_steps', ('energy_target_export', target_export_step))

        # شرکتی که حساب، اشتراک یا درخواست کاروران دارد حذف نمی‌شود (داده‌ی مشترکین از دست نمی‌رود)
        contribute('company_delete_blockers', (60, 'karvar_account', 'این شرکت حساب کاروران دارد.'))
        contribute('company_delete_blockers', (61, 'energy_subscriptions', 'این شرکت اشتراک گاز ثبت‌شده دارد.'))
        contribute('company_delete_blockers', (62, 'energy_requests', 'این شرکت درخواست ثبت اشتراک دارد.'))
        contribute('company_delete_blockers', (63, 'energy_targets', 'این شرکت فهرست مشترکین هدف دارد.'))
        contribute('company_delete_blockers', (64, 'energy_target_imports', 'این شرکت سابقه‌ی ورود فهرست هدف دارد.'))
        contribute('company_delete_blockers', (65, 'energy_target_exports', 'این شرکت سابقه‌ی خروجی فهرست هدف دارد.'))

        # نمونهٔ اعلام گردش کار روی موتور هسته (طرح ۲.۳؛ نمونهٔ کامل: personnel/workflows.py حسابداری).
        # هسته مرحله، دریافت‌کننده (نقش انتساب + مجوز بخشی مرحله)، سابقه و «کارهای من» را نگه می‌دارد؛
        # ماژول وضعیت سند خودش را در on_state_change به‌روز می‌کند.
        # from workflow.registry import APPROVE, StepSpec, WorkflowSpec
        # from .models import SampleDocument
        # contribute('workflows', WorkflowSpec(
        #     key='energy_doc', version=1, entity_kind='energy_doc', title_fa='سند بهینه‌سازی مصرف گاز',
        #     steps=(StepSpec('member_ok', 'تأیید عضو', 'energy_member', '<مجوز بخشی module.py>', APPROVE),),
        #     on_state_change=lambda doc, state, instance: None,
        #     summary=lambda doc: {'title': str(doc)},
        #     route='/app/energy/docs/{id}',
        # ))
        # contribute('entity_resolver:energy_doc', lambda pk: SampleDocument.objects.filter(pk=pk).first())
