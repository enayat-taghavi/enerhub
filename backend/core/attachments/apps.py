from django.apps import AppConfig


class AttachmentsConfig(AppConfig):
    """پیوست عمومی هسته (ص۵ تا ص۷ و ص۹ طرح ۲.۶): هر ماژول با قلاب‌های can_view/can_attach/is_locked نوع سندش را اعلام می‌کند."""
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'attachments'
    verbose_name = 'پیوست‌ها'

    def ready(self):
        # پاک کردن بارگذاری موقت کهنه (گام ۵-الف) یک قدم زمان‌بند هسته است، نه فرمان جدا
        from platform_core.registry import contribute
        from .staged import purge_staged_uploads
        contribute('workflow_scheduler_steps', ('staged_uploads_purge', purge_staged_uploads))
