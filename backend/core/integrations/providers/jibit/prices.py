"""Jibit inquiry tariffs in Rials."""

from __future__ import annotations

# These values come from the Jibit price page and must be updated when it changes.
PRICES_RIALS: dict[str, int] = {
    'iban': 4000,
    'card': 4000,
    'card_iban': 6000,
    'deposit_iban': 4500,
    'iban_national_code': 20000,
    'availability': 0,
    'token': 0,
    'balances': 0,
    'daily_report': 0,
}


def price_rials(kind: str | None) -> int | None:
    """Return the tariff in Rials for the given Jibit operation kind, or None if unknown."""
    if not isinstance(kind, str):
        return None
    return PRICES_RIALS.get(kind)
