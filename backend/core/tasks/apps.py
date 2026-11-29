from django.apps import AppConfig


class TasksConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'tasks'
    verbose_name = 'کارها'

    def ready(self):
        from platform_core.registry import contribute
        from . import engine_bridge, reminders, services
        engine_bridge.register()
        contribute('workflow_scheduler_steps', ('task_reminders', reminders.scheduler_step))
        contribute('chat_file_refs', services.message_file_in_use)
