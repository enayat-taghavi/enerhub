from django.apps import AppConfig


class SyncLogConfig(AppConfig):
    """دفتر تغییرها (طرح حسابداری آفلاین‌محور، بند ۳.۴): فقط شناسهٔ سندهای تغییرکرده، برای sync/pull و رویداد زنده."""
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'sync_log'
    verbose_name = 'دفتر تغییرها'

    def ready(self):
        from . import access_signals  # noqa: F401  (لغو دسترسی کاربر به شرکت یا بخش)
