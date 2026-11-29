"""رجیستری سامانه‌های خارجی: هر سامانه با یک ProviderSpec خودش را ثبت می‌کند (طرح بخش ۵.۰-ب)."""
from dataclasses import dataclass, field
from typing import Callable


@dataclass(frozen=True)
class ProviderSpec:
    code: str
    label_fa: str
    description_fa: str
    base_labels: dict = field(default_factory=dict)
    default_bases: dict = field(default_factory=dict)
    validate_base: Callable[[str], str] | None = None
    secret_fields: tuple = ()  # ((name, label_fa), ...)
    test_connection: Callable | None = None  # (config, save_result=True) -> (ok: bool, message_fa: str)
    usage: Callable | None = None  # (config) -> dict

    @property
    def secret_names(self) -> tuple:
        return tuple(name for name, _label in self.secret_fields)


_PROVIDERS: dict[str, ProviderSpec] = {}


def register(spec: ProviderSpec) -> None:
    _PROVIDERS[spec.code] = spec


def get(code: str) -> ProviderSpec | None:
    return _PROVIDERS.get(code)


def all_providers() -> list[ProviderSpec]:
    return [_PROVIDERS[code] for code in sorted(_PROVIDERS)]
