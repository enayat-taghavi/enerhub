from django.apps import AppConfig


class ArchiveConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'archive'
    verbose_name = 'بایگانی'

    def ready(self):
        from platform_core.registry import contribute
        from . import expiry
        contribute('workflow_scheduler_steps', ('company_doc_expiry', expiry.scheduler_step))
