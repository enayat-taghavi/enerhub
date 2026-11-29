"""Mapping from Jibit English bank identifiers to Iranian Sheba bank codes and Persian names."""

from __future__ import annotations

from common.banking import JIBIT_TO_BANK

# شناسهٔ انگلیسی جیبیت → (کد سه‌رقمی شبا، نام فارسی)؛ از هستهٔ بانکی مشترک (تنها منبع)
JIBIT_BANKS: dict[str, tuple[str, str]] = {ident: (bank['code'], bank['name']) for ident, bank in JIBIT_TO_BANK.items()}


def bank_code(identifier: str | None) -> str | None:
    """Return the 3-digit Sheba bank code for a Jibit bank identifier, or None if unknown."""
    if not isinstance(identifier, str):
        return None
    key = identifier.strip().upper()
    if not key or key == 'UNKNOWN':
        return None
    entry = JIBIT_BANKS.get(key)
    return entry[0] if entry is not None else None


def bank_name_fa(identifier: str | None) -> str:
    """Return the Persian bank name for a Jibit bank identifier, or the identifier if missing."""
    if not isinstance(identifier, str):
        return ''
    key = identifier.strip().upper()
    entry = JIBIT_BANKS.get(key)
    return entry[1] if entry is not None else identifier
