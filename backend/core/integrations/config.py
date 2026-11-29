"""خواندن و ذخیرهٔ تنظیمات هر سامانهٔ خارجی (ردیف IntegrationConfig)."""
from accounts.audit_utils import log_audit_event

from . import registry
from .crypto import decrypt_json, encrypt_json
from .models import IntegrationConfig

CAP_MAX = 100000
_PUBLIC_FIELDS = ('enabled', 'base', 'bases', 'fake_mode', 'daily_cap', 'user_daily_cap')


class ConfigError(ValueError):
    """ورودی نامعتبر تنظیمات (در نما به 400 تبدیل می‌شود)."""


def get_config(code: str) -> IntegrationConfig:
    """ردیف تنظیمات سامانه؛ اگر نبود با مقادیر پیش‌فرض (خاموش) ساخته می‌شود."""
    config, _created = IntegrationConfig.objects.get_or_create(code=code)
    return config


def base_url(config: IntegrationConfig, spec: registry.ProviderSpec) -> str:
    bases = config.bases if isinstance(config.bases, dict) else {}
    custom = bases.get(config.base)
    if custom:
        return custom
    if config.base in spec.default_bases:
        return spec.default_bases[config.base]
    return next(iter(spec.default_bases.values()), '')


def get_secrets(config: IntegrationConfig) -> dict:
    return decrypt_json(config.secrets)


def secrets_state(config: IntegrationConfig, spec: registry.ProviderSpec) -> dict:
    """فقط «ثبت شده یا نه» برای هر کلید؛ مقدار کلید هرگز بیرون نمی‌رود."""
    stored = get_secrets(config)
    return {name: bool(stored.get(name)) for name in spec.secret_names}


def _public_state(config: IntegrationConfig) -> dict:
    return {
        'enabled': config.enabled,
        'base': config.base,
        'bases': dict(config.bases or {}),
        'fake_mode': config.fake_mode,
        'daily_cap': config.daily_cap,
        'user_daily_cap': config.user_daily_cap,
    }


def _bool(data, key):
    value = data[key]
    if not isinstance(value, bool):
        raise ConfigError('مقدار نامعتبر است')
    return value


def _cap(data, key):
    value = data[key]
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= CAP_MAX:
        raise ConfigError('سقف روزانه باید عددی از ۰ تا ۱۰۰۰۰۰ باشد')
    return value


def _apply_changes(config: IntegrationConfig, spec: registry.ProviderSpec, data: dict) -> dict:
    """
    ورودی data را بررسی و فقط در حافظه روی config اعمال می‌کند (بدون ذخیره).
    خروجی: نشانهٔ کلیدهایی که عوض شده‌اند (بدون مقدار).
    """
    changes: dict = {}
    if 'enabled' in data:
        changes['enabled'] = _bool(data, 'enabled')
    if 'fake_mode' in data:
        changes['fake_mode'] = _bool(data, 'fake_mode')
    if 'base' in data:
        if data['base'] not in spec.default_bases:
            raise ConfigError('آدرس انتخاب‌شده مجاز نیست')
        changes['base'] = data['base']
    if 'daily_cap' in data:
        changes['daily_cap'] = _cap(data, 'daily_cap')
    if 'user_daily_cap' in data:
        changes['user_daily_cap'] = _cap(data, 'user_daily_cap')
    if 'bases' in data:
        raw_bases = data['bases']
        if not isinstance(raw_bases, dict):
            raise ConfigError('ورودی نامعتبر است')
        new_bases = dict(config.bases or {})
        for key, value in raw_bases.items():
            if key not in spec.default_bases:
                raise ConfigError('آدرس انتخاب‌شده مجاز نیست')
            if value is None or value == '':
                new_bases.pop(key, None)
                continue
            if not isinstance(value, str):
                raise ConfigError('آدرس جیبیت مجاز نیست')
            try:
                cleaned = spec.validate_base(value) if spec.validate_base else value.strip()
            except ValueError as exc:
                raise ConfigError(str(exc) or 'آدرس جیبیت مجاز نیست') from None
            if cleaned == spec.default_bases[key]:
                new_bases.pop(key, None)
            else:
                new_bases[key] = cleaned
        changes['bases'] = new_bases

    secret_markers: dict = {}
    new_secrets = None
    if 'secrets' in data:
        raw_secrets = data['secrets']
        if not isinstance(raw_secrets, dict):
            raise ConfigError('ورودی نامعتبر است')
        current = get_secrets(config)
        new_secrets = dict(current)
        for name, value in raw_secrets.items():
            if name not in spec.secret_names:
                raise ConfigError('کلید ناشناخته است')
            if value is None:
                if name in new_secrets:
                    new_secrets.pop(name, None)
                    secret_markers[name] = 'changed'
                continue
            if not isinstance(value, str):
                raise ConfigError('مقدار کلید نامعتبر است')
            value = value.strip()
            if not value:
                continue  # خالی یعنی همان کلید فعلی بماند
            if len(value) > 500:
                raise ConfigError('مقدار کلید نامعتبر است')
            if current.get(name) != value:
                new_secrets[name] = value
                secret_markers[name] = 'changed'

    for key, value in changes.items():
        setattr(config, key, value)
    if secret_markers:
        config.secrets = encrypt_json(new_secrets)
    return secret_markers


def _checked_spec(config: IntegrationConfig, data) -> registry.ProviderSpec:
    spec = registry.get(config.code)
    if spec is None:
        raise ConfigError('سامانه پیدا نشد')
    if not isinstance(data, dict):
        raise ConfigError('ورودی نامعتبر است')
    return spec


CONNECTION_FIELDS = ('base', 'bases', 'fake_mode', 'secrets')


def preview_config(config: IntegrationConfig, data: dict) -> IntegrationConfig:
    """
    همان config با مقدارهای اتصال data (آدرس، حالت آزمایشی، کلیدها)، فقط در حافظه،
    برای آزمایش اتصال پیش از ذخیره. این شیء هرگز نباید ذخیره شود.
    """
    spec = _checked_spec(config, data)
    _apply_changes(config, spec, {k: data[k] for k in CONNECTION_FIELDS if k in data})
    return config


def update_config(config: IntegrationConfig, data: dict, user) -> IntegrationConfig:
    """
    تنظیمات را با ورودی data به‌روز می‌کند. همهٔ ورودی‌ها پیش از ذخیره بررسی می‌شوند و
    هر تغییر (بدون مقدار کلیدها) در AuditLog ثبت می‌شود.
    """
    spec = _checked_spec(config, data)
    before = _public_state(config)
    secret_markers = _apply_changes(config, spec, data)
    after = _public_state(config)

    if before == after and not secret_markers:
        return config

    if user is not None and getattr(user, 'pk', None):
        config.updated_by = user
    config.save()

    changed_before = {k: before[k] for k in _PUBLIC_FIELDS if before[k] != after[k]}
    changed_after = {k: after[k] for k in _PUBLIC_FIELDS if before[k] != after[k]}
    changed_after.update(secret_markers)
    log_audit_event(
        module='integrations',
        action='update_settings',
        target_model='IntegrationConfig',
        target_object_id=config.pk,
        target_repr=spec.label_fa,
        user=user,
        before_state=changed_before or None,
        after_state=changed_after or None,
    )
    return config
