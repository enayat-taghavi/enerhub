from django.apps import AppConfig


class IntegrationsConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'integrations'
    label = 'integrations'
    verbose_name = 'سامانه‌های خارجی'

    def ready(self):
        # ثبت سامانهٔ جیبیت در رجیستری سامانه‌های خارجی
        from .providers.jibit import spec  # noqa: F401
