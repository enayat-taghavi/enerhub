from django.apps import AppConfig
from django.core import checks


def check_workflow_specs(app_configs, **kwargs):
    """workflow.E001: اعلام‌های گردش کار ماژول‌ها معتبر باشند (پس از ready همهٔ اپ‌ها اجرا می‌شود)."""
    from django.core.exceptions import ImproperlyConfigured
    from .registry import validate_specs
    try:
        validate_specs()
    except ImproperlyConfigured as exc:
        return [checks.Error(str(exc), id='workflow.E001')]
    return []


class WorkflowConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'workflow'
    label = 'workflow'
    verbose_name = 'موتور گردش کار'

    def ready(self):
        checks.register(check_workflow_specs)
        from .hooks import connect
        connect()
        from . import realtime
        realtime.connect()
        # Live updates step 2: the company workflow tab (policies, thresholds, settings, substitutes) becomes live
        from companies.realtime import register_live
        from .models import WorkflowCompanySettings, WorkflowPolicy, WorkflowSubstitute, WorkflowThreshold
        company = lambda o: o.company_id  # noqa: E731
        register_live(WorkflowPolicy, 'workflow_policy', company_of=company)
        register_live(WorkflowCompanySettings, 'workflow_company_settings', company_of=company)
        register_live(WorkflowSubstitute, 'workflow_substitute', company_of=company)
        register_live(WorkflowThreshold, 'workflow_threshold', company_of=company,
                      section_of=lambda o: o.section_id)
