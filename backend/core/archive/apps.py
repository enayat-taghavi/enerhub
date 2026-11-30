from django.apps import AppConfig


class ArchiveConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'archive'
    verbose_name = 'بایگانی'

    def ready(self):
        from platform_core.registry import contribute
        from . import expiry
        contribute('workflow_scheduler_steps', ('company_doc_expiry', expiry.scheduler_step))
        # کاربر «پیوندی» (سطح بخش بایگانی بی عضویت) مثل /api/org/ از دروازهٔ ضدجعل شرکت می‌گذرد؛
        # خود ویوها سطح docs_archive و docs_confidential را می‌سنجند (پیش‌تر /api/personnel/compan همین را داشت)
        contribute('company_link_api_prefixes', '/api/archive/')
