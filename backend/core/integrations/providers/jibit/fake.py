"""Deterministic fake Jibit HTTP transport for offline tests and fake mode."""

from __future__ import annotations

import re
from typing import Any, Iterable
from urllib.parse import parse_qs, urlsplit

import jdatetime

from .banks import JIBIT_BANKS, bank_code


def build_iban(bank_code_str: str, deposit: str) -> str:
    """Build a 26-char Iranian IBAN with ISO 13616 Mod 97 check digits."""
    code = str(bank_code_str).strip().zfill(3)
    acc = str(deposit).strip().zfill(19)
    bban = f'{code}{acc}'
    remainder = int(f'{bban}182700') % 97
    check_digits = f'{98 - remainder:02d}'
    return f'IR{check_digits}{bban}'


def _endpoint_path(url: str) -> tuple[str, str]:
    full_path = urlsplit(url).path
    v1_idx = full_path.find('/v1/')
    endpoint = full_path[v1_idx:] if v1_idx != -1 else full_path
    return endpoint, full_path


def _is_valid_shamsi_yymmdd(value: str) -> bool:
    """Validate 6-digit Shamsi yyMMdd date (not in the future), matching Jibit's daily report."""
    if not re.fullmatch(r'\d{6}', value or ''):
        return False
    yy, mm, dd = int(value[:2]), int(value[2:4]), int(value[4:6])
    try:
        parsed = jdatetime.date(1400 + yy, mm, dd)
    except ValueError:
        return False
    return parsed <= jdatetime.date.today()


def _bank_identifier_from_iban(iban_value: str) -> str:
    if len(iban_value) >= 7 and iban_value[:2].upper() == 'IR':
        code = iban_value[4:7]
        for ident, (b_code, _) in JIBIT_BANKS.items():
            if b_code == code:
                return ident
    return 'TEJARAT'


class FakeTransport:
    """In-memory deterministic transport mirroring real Jibit Identicator responses."""

    def __init__(
        self,
        timeout_paths: Iterable[str] | None = None,
        expire_first_call: bool = False,
    ) -> None:
        self.timeout_paths: set[str] = set(timeout_paths) if timeout_paths is not None else set()
        self.expire_first_call = bool(expire_first_call)
        self._expired_once = False
        self.calls: list[tuple[str, str, dict[str, str]]] = []

    def __call__(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        json_body: dict[str, Any] | None,
        timeout: float,
    ) -> tuple[int, dict[str, Any]]:
        endpoint, full_path = _endpoint_path(url)
        self.calls.append((method.upper(), endpoint, dict(headers or {})))

        if endpoint in self.timeout_paths or full_path in self.timeout_paths or url in self.timeout_paths:
            raise TimeoutError('simulated timeout')

        if endpoint == '/v1/tokens/generate':
            body = json_body or {}
            if not body.get('apiKey'):
                return 400, {'code': 'apiKey.is_required'}
            if not body.get('secretKey'):
                return 400, {'code': 'secretKey.is_required'}
            if body.get('apiKey') == 'wrong':
                return 400, {'code': 'invalid.credentials'}
            return 200, {
                'accessToken': 'fake-access-token',
                'refreshToken': 'fake-refresh-token',
            }

        if endpoint == '/v1/tokens/refresh':
            return 200, {
                'accessToken': 'fake-access-token-refreshed',
                'refreshToken': 'fake-refresh-token-refreshed',
            }

        if self.expire_first_call and not self._expired_once:
            self._expired_once = True
            return 401, {'code': 'token.expired'}

        query = parse_qs(urlsplit(url).query)

        if endpoint == '/v1/balances':
            return 200, {
                'balances': [
                    {'balanceType': 'WLT', 'currency': 'IRR', 'amount': 0},
                    {'balanceType': 'WAW', 'currency': 'IRR', 'amount': 10000000},
                ]
            }

        if endpoint == '/v1/ibans':
            value = (query.get('value') or [''])[0]
            if value.endswith('0'):
                return 400, {'code': 'iban.not_found'}
            deposit = value[8:].lstrip('0') if len(value) > 8 else ''
            return 200, {
                'ibanInfo': {
                    'bank': _bank_identifier_from_iban(value),
                    'depositNumber': deposit or '123456789',
                    'iban': value,
                    'status': 'ACTIVE',
                    'owners': [{'firstName': '‌کاربر‌', 'lastName': 'آزمایشی‌'}],  # U+200C half-spaces on purpose
                }
            }

        if endpoint == '/v1/cards':
            number = (query.get('number') or [''])[0]
            if number.endswith('00'):
                return 400, {'code': 'card.not_valid'}
            deposit = number[6:15] or '123456789'
            iban_value = build_iban('018', deposit)
            return 200, {
                'number': number,
                'type': 'DEBIT',
                'ibanInfo': {
                    'bank': 'TEJARAT',
                    'depositNumber': deposit,
                    'iban': iban_value,
                    'status': 'ACTIVE',
                    'owners': [{'firstName': '‌کاربر‌', 'lastName': 'آزمایشی‌'}],  # U+200C half-spaces on purpose
                },
            }

        if endpoint == '/v1/deposits':
            bank = (query.get('bank') or ['TEJARAT'])[0]
            number = (query.get('number') or ['123456789'])[0]
            b_code = bank_code(bank) or '018'
            return 200, {
                'ibanInfo': {
                    'bank': bank,
                    'depositNumber': number,
                    'iban': build_iban(b_code, number),
                    'status': 'ACTIVE',
                    'owners': [{'firstName': '‌کاربر‌', 'lastName': 'آزمایشی‌'}],  # U+200C half-spaces on purpose
                }
            }

        if endpoint == '/v1/services/availability':
            return 200, {
                'availabilityReport': {
                    'TEJARAT': 'AVAILABLE',
                    'MELLI': 'NOT_AVAILABLE',
                }
            }

        if endpoint == '/v1/services/matching':
            return 200, {'matched': True}

        if endpoint == '/v1/reports/daily':
            ymd = (query.get('yearMonthDay') or [''])[0]
            if not _is_valid_shamsi_yymmdd(ymd):
                return 400, {'code': 'yearMonthDay.not_valid', 'message': 'سال، ماه و روز نامعتبر هستند'}
            return 200, {
                'report': [
                    {
                        'services': [
                            {
                                'service': 'CARD_TO_IBAN',
                                'persianName': 'تبدیل کارت به شبا',
                                'count': 1,
                            }
                        ]
                    }
                ]
            }

        return 404, {'code': 'unknown'}
