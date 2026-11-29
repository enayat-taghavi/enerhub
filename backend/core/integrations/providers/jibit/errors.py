"""Jibit error types and Persian error message mappings."""

from __future__ import annotations

import re

_PERSIAN_CHAR_RE = re.compile(r'[\u0600-\u06FF]')
_MAX_PROVIDER_MESSAGE_LEN = 200

ERROR_MESSAGES: dict[str, tuple[str, str]] = {
    'iban.not_found': ('not_found', 'شبا پیدا نشد'),
    'iban.owner_not_found': ('not_found', 'صاحب شبا پیدا نشد'),
    'iban.not_valid': ('invalid', 'ورودی نامعتبر است'),
    'card.not_valid': ('invalid', 'کارت نامعتبر است'),
    'card.is_required': ('invalid', 'ورودی نامعتبر است'),
    'iban.is_required': ('invalid', 'ورودی نامعتبر است'),
    'invalid.request_body': ('invalid', 'ورودی نامعتبر است'),
    'parameters.not_acceptable': ('invalid', 'ورودی نامعتبر است'),
    'yearMonthDay.not_valid': ('invalid', 'سال، ماه و روز نامعتبر هستند'),
    'card.registered_as_lost': ('blocked', 'کارت مفقودی ثبت شده'),
    'card.registered_as_stolen': ('blocked', 'کارت سرقتی ثبت شده'),
    'card.is_expired': ('blocked', 'کارت منقضی است'),
    'card.black_listed': ('blocked', 'کارت فعال نیست'),
    'card.not_active': ('blocked', 'کارت فعال نیست'),
    'card.provider_is_not_active': ('blocked', 'کارت فعال نیست'),
    'card.source_bank_is_not_active': ('blocked', 'کارت فعال نیست'),
    'card_type.not_supported': ('invalid', 'این نوع کارت پشتیبانی نمیشود'),
    'conversion.failed': ('unavailable', 'تبدیل کارت ممکن نشد'),
    'daily_limit.reached': ('limit', 'سقف روزانهٔ استعلام پر شده'),
    'providers.not_available': ('unavailable', 'بانک فعلاً جواب نمیدهد'),
    'server.error': ('unavailable', 'بانک فعلاً جواب نمیدهد'),
    'invalid.credentials': ('auth', 'کلید جیبیت درست نیست'),
    'apiKey.length_exceeded': ('auth', 'کلید جیبیت درست نیست'),
    'secretKey.length_exceeded': ('auth', 'کلید جیبیت درست نیست'),
    'apiKey.is_required': ('auth', 'کلید جیبیت درست نیست'),
    'secretKey.is_required': ('auth', 'کلید جیبیت درست نیست'),
    'forbidden': ('forbidden', 'دسترسی جیبیت رد شد؛ آیپی این سرور ثبت نیست، حساب غیرفعال است یا آدرس اشتباه است'),
    'unknown': ('unknown', 'خطای ناشناخته از جیبیت'),
    'timeout': ('timeout', 'جیبیت در زمان مقرر جواب نداد؛ شاید آدرس باید «خارج از کشور» باشد'),
    'network': ('network', 'اتصال به جیبیت برقرار نشد'),
}


class JibitError(Exception):
    """Structured error raised for Jibit API, timeout, or network failures."""

    def __init__(
        self,
        code: str,
        category: str,
        message_fa: str,
        *,
        status: int | None = None,
        track_id: str | None = None,
        charged_unknown: bool = False,
    ) -> None:
        super().__init__(message_fa)
        self.code = code
        self.category = category
        self.message_fa = message_fa
        self.status = status
        self.track_id = track_id
        self.charged_unknown = bool(charged_unknown)


def _sanitize_provider_message(message: str | None) -> str | None:
    """Return a clean single-line Persian provider message, or None if unsafe/non-Persian."""
    if not isinstance(message, str):
        return None
    cleaned = ' '.join(message.split())
    if not cleaned or '<' in cleaned or '>' in cleaned:
        return None
    if not _PERSIAN_CHAR_RE.search(cleaned):
        return None
    return cleaned[:_MAX_PROVIDER_MESSAGE_LEN]


def error_for_code(
    code: str | None,
    *,
    status: int | None = None,
    track_id: str | None = None,
    charged_unknown: bool = False,
    provider_message: str | None = None,
) -> JibitError:
    """Build a JibitError from a Jibit error code or transport failure key."""
    resolved_code = code if isinstance(code, str) and code else 'unknown'
    category, message_fa = ERROR_MESSAGES.get(resolved_code, ERROR_MESSAGES['unknown'])
    if resolved_code not in ERROR_MESSAGES or resolved_code in ('forbidden', 'unknown'):
        safe_msg = _sanitize_provider_message(provider_message)
        if safe_msg:
            message_fa = safe_msg
    return JibitError(
        resolved_code,
        category,
        message_fa,
        status=status,
        track_id=track_id,
        charged_unknown=charged_unknown,
    )
