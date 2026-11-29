"""ثبت جیبیت در رجیستری سامانه‌های خارجی."""
from integrations.registry import ProviderSpec, register

from . import services
from .client import DEFAULT_BASES, validate_base_url

SPEC = ProviderSpec(
    code='jibit',
    label_fa='جیبیت',
    description_fa='استعلام شبا، کارت و حساب بانکی',
    base_labels={'ir': 'ایران', 'io': 'خارج از کشور'},
    default_bases=dict(DEFAULT_BASES),
    validate_base=validate_base_url,
    secret_fields=(('api_key', 'کلید API'), ('secret_key', 'کلید محرمانه')),
    test_connection=services.test_connection,
    usage=services.usage,
)

register(SPEC)
