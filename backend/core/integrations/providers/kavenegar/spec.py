"""ثبت کاوه‌نگار در رجیستری سامانه‌های خارجی."""
from integrations.registry import ProviderSpec, register

from . import services
from .client import BASE_URL

SPEC = ProviderSpec(
    code=services.CODE,
    label_fa='کاوه‌نگار',
    description_fa='ارسال پیامک با الگو (مثل کد یک‌بارمصرف)',
    base_labels={'ir': 'ایران'},
    default_bases={'ir': BASE_URL},
    validate_base=services.validate_base,
    secret_fields=(('api_key', 'کلید API'), ('template', 'نام الگوی پیامک')),
    test_connection=services.test_connection,
)

register(SPEC)
