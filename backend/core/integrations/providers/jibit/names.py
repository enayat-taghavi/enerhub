"""Persian/Arabic name normalization and comparison utilities for bank accounts."""

from __future__ import annotations

import re
from typing import Any

_CHAR_TRANSLATION = str.maketrans({
    'ي': 'ی',
    'ى': 'ی',
    'ك': 'ک',
})

# Strip tatweel (ـ), Arabic diacritics (U+064B..U+0652), half-space (نیم‌فاصله / '‌'), and zero-width chars.
_HALF_SPACE = '‌'  # U+200C
_STRIP_RE = re.compile(r'[\u0640\u064b-\u0652\u200b\u200c\u200d\ufeff' + _HALF_SPACE + ']')

_LEADING_TITLES = frozenset({'سید', 'سیده', 'حاج', 'حاجیه', 'مهندس', 'دکتر'})


def _normalize_chars(text: str | None) -> str:
    if not text:
        return ''
    fixed = str(text).translate(_CHAR_TRANSLATION)
    return _STRIP_RE.sub('', fixed)


def clean_name(text: str | None) -> str:
    """Normalize Arabic/Persian variants, strip zero-width/diacritics/spaces and leading titles."""
    normalized = _normalize_chars(text)
    words = normalized.split()
    while len(words) > 1 and words[0] in _LEADING_TITLES:
        words.pop(0)
    return ''.join(words)


def display_name(first: str | None, last: str | None) -> str:
    """Normalize owner first and last names for readable display with single spaces."""
    parts = [
        ' '.join(_normalize_chars(first).split()),
        ' '.join(_normalize_chars(last).split()),
    ]
    return ' '.join(part for part in parts if part)


def compare_names(expected: str | None, owners: list[dict[str, Any]] | None) -> str:
    """Compare expected holder name against a list of Jibit account owners."""
    cleaned_expected = clean_name(expected)
    if not cleaned_expected or not owners:
        return 'unknown'

    parsed_owners: list[tuple[str, str]] = []
    for owner in owners:
        if not isinstance(owner, dict):
            continue
        first_raw = owner['first_name'] if 'first_name' in owner else owner.get('firstName')
        last_raw = owner['last_name'] if 'last_name' in owner else owner.get('lastName')
        full_raw = f"{first_raw or ''} {last_raw or ''}".strip()
        cleaned_full = clean_name(full_raw)
        if not cleaned_full:
            continue
        cleaned_last = clean_name(last_raw or '')
        parsed_owners.append((cleaned_full, cleaned_last))

    if not parsed_owners:
        return 'unknown'

    for cleaned_full, _ in parsed_owners:
        if cleaned_full == cleaned_expected:
            return 'match'

    for cleaned_full, cleaned_last in parsed_owners:
        if (cleaned_last and cleaned_last in cleaned_expected) or (
            cleaned_full in cleaned_expected or cleaned_expected in cleaned_full
        ):
            return 'near'

    return 'mismatch'
