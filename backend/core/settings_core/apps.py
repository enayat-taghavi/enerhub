from django.apps import AppConfig


class SettingsCoreConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'settings_core'

    def ready(self):
        # Live updates step 2: company settings become live (the Drive config is not: the sync worker saves
        # it on every run and would flood the company channel)
        from companies.realtime import register_live
        from .models import CompanySetting
        register_live(CompanySetting, 'company_setting', company_of=lambda o: o.company_id)
        try:
            import settings_core.signals
        except ImportError:
            pass
