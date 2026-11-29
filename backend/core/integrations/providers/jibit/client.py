"""Pure-Python Jibit HTTP client with URL validation, token refresh, and tracking."""

from __future__ import annotations

from typing import Any, Callable, Protocol
from urllib.parse import urlencode, urlsplit
import uuid

import requests

from .errors import JibitError, error_for_code

DEFAULT_BASES: dict[str, str] = {
    'ir': 'https://napi.jibit.ir/ide',
    'io': 'https://napi.jibit.io/ide',
}
ALLOWED_HOST_SUFFIXES: tuple[str, ...] = ('jibit.ir', 'jibit.io')
DEFAULT_TIMEOUT: float = 25

_INVALID_URL_MSG = 'آدرس جیبیت مجاز نیست'

Transport = Callable[[str, str, dict[str, str], dict[str, Any] | None, float], tuple[int, dict[str, Any]]]


class TokenStore(Protocol):
    """Protocol for storing and retrieving Jibit access/refresh tokens."""

    def get(self) -> dict[str, str] | None: ...

    def set(self, tokens: dict[str, str]) -> None: ...


class InMemoryTokenStore:
    """Simple in-memory token store for standalone client usage and tests."""

    def __init__(self) -> None:
        self._tokens: dict[str, str] | None = None

    def get(self) -> dict[str, str] | None:
        return dict(self._tokens) if self._tokens is not None else None

    def set(self, tokens: dict[str, str]) -> None:
        self._tokens = dict(tokens)


def validate_base_url(url: str) -> str:
    """Validate and normalize a Jibit base URL against allowed hosts and HTTPS rules."""
    if not isinstance(url, str):
        raise ValueError(_INVALID_URL_MSG)

    cleaned = url.strip().rstrip('/')
    if not cleaned or any(ch.isspace() for ch in cleaned):
        raise ValueError(_INVALID_URL_MSG)
    if '?' in cleaned or '#' in cleaned:
        raise ValueError(_INVALID_URL_MSG)

    parsed = urlsplit(cleaned)
    if parsed.scheme != 'https':
        raise ValueError(_INVALID_URL_MSG)
    if parsed.username is not None or parsed.password is not None or '@' in parsed.netloc:
        raise ValueError(_INVALID_URL_MSG)

    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(_INVALID_URL_MSG) from exc
    if port not in (None, 443):
        raise ValueError(_INVALID_URL_MSG)
    if parsed.netloc.endswith(':'):
        raise ValueError(_INVALID_URL_MSG)

    host = parsed.hostname
    if not host:
        raise ValueError(_INVALID_URL_MSG)
    if not any(host == suffix or host.endswith('.' + suffix) for suffix in ALLOWED_HOST_SUFFIXES):
        raise ValueError(_INVALID_URL_MSG)
    if parsed.query or parsed.fragment:
        raise ValueError(_INVALID_URL_MSG)

    return cleaned


def default_transport(
    method: str,
    url: str,
    headers: dict[str, str],
    json_body: dict[str, Any] | None,
    timeout: float,
) -> tuple[int, dict[str, Any]]:
    """Execute an HTTP call using requests and map exceptions/JSON safely."""
    try:
        response = requests.request(
            method=method,
            url=url,
            headers=headers,
            json=json_body,
            timeout=timeout,
        )
    except requests.Timeout as exc:
        raise TimeoutError('request timed out') from exc
    except requests.RequestException as exc:
        raise ConnectionError('connection error') from exc

    if not response.content:
        return response.status_code, {}
    try:
        payload = response.json()
    except ValueError:
        return response.status_code, {}
    return response.status_code, payload if isinstance(payload, dict) else {}


def _new_track_id() -> str:
    return uuid.uuid4().hex[:32]


def _extract_error_code(payload: Any) -> str | None:
    if isinstance(payload, dict):
        code = payload.get('code')
        if isinstance(code, str) and code.strip():
            return code.strip()
    return None


def _extract_error_message(payload: Any) -> str | None:
    if isinstance(payload, dict):
        message = payload.get('message')
        if isinstance(message, str) and message.strip():
            return message.strip()
    return None


def _parse_owners(raw_owners: Any) -> list[dict[str, str]]:
    if not isinstance(raw_owners, list):
        return []
    owners: list[dict[str, str]] = []
    for owner in raw_owners:
        if isinstance(owner, dict):
            owners.append(
                {
                    'first_name': owner.get('firstName') or '',
                    'last_name': owner.get('lastName') or '',
                }
            )
    return owners


def _parse_iban_info(payload: dict[str, Any]) -> dict[str, Any]:
    info = payload.get('ibanInfo')
    if not isinstance(info, dict):
        info = {}
    return {
        'iban': info.get('iban'),
        'bank': info.get('bank'),
        'deposit_number': info.get('depositNumber'),
        'status': info.get('status'),
        'owners': _parse_owners(info.get('owners')),
    }


def _extract_daily_services(payload: dict[str, Any]) -> list[Any]:
    """Extract service rows from Jibit's {'report': [{'services': [...]}]} or flat shapes."""
    report = payload.get('report')
    if isinstance(report, list):
        collected: list[Any] = []
        for block in report:
            if isinstance(block, dict) and isinstance(block.get('services'), list):
                collected.extend(block['services'])
        return collected
    if isinstance(report, dict) and isinstance(report.get('services'), list):
        return list(report['services'])

    for key in ('services', 'dailyReports', 'dailyReport', 'reports', 'items'):
        candidate = payload.get(key)
        if isinstance(candidate, list):
            return candidate
    return []


class JibitClient:
    """Stateless-friendly HTTP client for Jibit Identicator APIs."""

    def __init__(
        self,
        base_url: str,
        api_key: str,
        secret_key: str,
        *,
        token_store: TokenStore,
        timeout: float = DEFAULT_TIMEOUT,
        transport: Transport | None = None,
    ) -> None:
        self.base_url = validate_base_url(base_url)
        self._api_key = api_key
        self._secret_key = secret_key
        self._token_store = token_store
        self.timeout = timeout
        self._transport: Transport = transport if transport is not None else default_transport

    def __repr__(self) -> str:
        return f'<JibitClient base_url={self.base_url!r}>'

    def _send(
        self,
        method: str,
        path: str,
        *,
        query: dict[str, str] | None = None,
        json_body: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, Any], str]:
        track_id = _new_track_id()
        url = f'{self.base_url}{path}'
        if query:
            url = f'{url}?{urlencode(query)}'

        req_headers: dict[str, str] = {
            'Accept': 'application/json',
            'X-TRACK-ID': track_id,
        }
        if json_body is not None:
            req_headers['Content-Type'] = 'application/json'
        if headers:
            req_headers.update(headers)

        try:
            status, payload = self._transport(method, url, req_headers, json_body, self.timeout)
        except TimeoutError:
            raise error_for_code('timeout', status=None, track_id=track_id, charged_unknown=True) from None
        except ConnectionError:
            raise error_for_code('network', status=None, track_id=track_id, charged_unknown=False) from None

        if not isinstance(payload, dict):
            payload = {}
        return status, payload, track_id

    def generate_token(self) -> dict[str, Any]:
        """Request a new access/refresh token pair and save it in token_store."""
        status, payload, track_id = self._send(
            'POST',
            '/v1/tokens/generate',
            json_body={'apiKey': self._api_key, 'secretKey': self._secret_key},
        )
        if not (200 <= status < 300):
            raise error_for_code(
                _extract_error_code(payload),
                status=status,
                track_id=track_id,
                provider_message=_extract_error_message(payload),
            )

        access_token = payload.get('accessToken')
        if not isinstance(access_token, str) or not access_token:
            raise error_for_code(
                _extract_error_code(payload),
                status=status,
                track_id=track_id,
                provider_message=_extract_error_message(payload),
            )

        refresh_token = payload.get('refreshToken')
        self._token_store.set(
            {
                'accessToken': access_token,
                'refreshToken': refresh_token if isinstance(refresh_token, str) else '',
            }
        )
        return {'track_id': track_id, 'raw': payload}

    def _try_refresh_token(self, tokens: dict[str, str]) -> bool:
        refresh_token = tokens.get('refreshToken')
        access_token = tokens.get('accessToken')
        if not refresh_token or not access_token:
            return False

        status, payload, _ = self._send(
            'POST',
            '/v1/tokens/refresh',
            json_body={'accessToken': access_token, 'refreshToken': refresh_token},
        )
        if not (200 <= status < 300):
            return False

        new_access = payload.get('accessToken')
        if not isinstance(new_access, str) or not new_access:
            return False

        new_refresh = payload.get('refreshToken')
        self._token_store.set(
            {
                'accessToken': new_access,
                'refreshToken': new_refresh if isinstance(new_refresh, str) and new_refresh else refresh_token,
            }
        )
        return True

    def _ensure_tokens(self) -> dict[str, str]:
        tokens = self._token_store.get()
        if not isinstance(tokens, dict) or not tokens.get('accessToken'):
            self.generate_token()
            tokens = self._token_store.get()
        if not isinstance(tokens, dict) or not tokens.get('accessToken'):
            raise error_for_code('unknown')
        return tokens

    def _authed_request(
        self,
        method: str,
        path: str,
        *,
        query: dict[str, str] | None = None,
        json_body: dict[str, Any] | None = None,
    ) -> tuple[dict[str, Any], str]:
        tokens = self._ensure_tokens()
        status, payload, track_id = self._send(
            method,
            path,
            query=query,
            json_body=json_body,
            headers={'Authorization': f"Bearer {tokens['accessToken']}"},
        )
        if 200 <= status < 300:
            return payload, track_id

        code = _extract_error_code(payload)
        if status == 401 or (status == 403 and code == 'forbidden'):
            if not self._try_refresh_token(tokens):
                self.generate_token()
            refreshed_tokens = self._token_store.get()
            if not isinstance(refreshed_tokens, dict) or not refreshed_tokens.get('accessToken'):
                raise error_for_code(
                    code,
                    status=status,
                    track_id=track_id,
                    provider_message=_extract_error_message(payload),
                )

            status, payload, track_id = self._send(
                method,
                path,
                query=query,
                json_body=json_body,
                headers={'Authorization': f"Bearer {refreshed_tokens['accessToken']}"},
            )
            if 200 <= status < 300:
                return payload, track_id
            code = _extract_error_code(payload)

        raise error_for_code(
            code,
            status=status,
            track_id=track_id,
            provider_message=_extract_error_message(payload),
        )

    def test_connection(self) -> dict[str, Any]:
        """Verify credentials by generating a token without calling paid services."""
        result = self.generate_token()
        return {
            'ok': True,
            'track_id': result['track_id'],
            'raw': result['raw'],
        }

    def balances(self) -> dict[str, Any]:
        """Fetch current Jibit wallet/credit balances."""
        payload, track_id = self._authed_request('GET', '/v1/balances')
        raw_balances = payload.get('balances')
        items: list[dict[str, Any]] = []
        if isinstance(raw_balances, list):
            for entry in raw_balances:
                if isinstance(entry, dict):
                    balance_type = entry['balanceType'] if 'balanceType' in entry else entry.get('type')
                    items.append(
                        {
                            'type': balance_type,
                            'currency': entry.get('currency'),
                            'amount': entry.get('amount'),
                        }
                    )
        return {
            'balances': items,
            'track_id': track_id,
            'raw': payload,
        }

    def iban(self, value: str) -> dict[str, Any]:
        """Look up IBAN details and owners."""
        payload, track_id = self._authed_request('GET', '/v1/ibans', query={'value': value})
        result = _parse_iban_info(payload)
        result['track_id'] = track_id
        result['raw'] = payload
        return result

    def card_to_iban(self, number: str) -> dict[str, Any]:
        """Convert a card number to IBAN and account info (cardInfo optional)."""
        payload, track_id = self._authed_request(
            'GET',
            '/v1/cards',
            query={'number': number, 'iban': 'true'},
        )
        raw_card_info = payload.get('cardInfo')
        card_info = raw_card_info if isinstance(raw_card_info, dict) else None
        iban_parsed = _parse_iban_info(payload)

        card_type = payload.get('type')
        if card_type is None and card_info is not None:
            card_type = card_info.get('type')

        if card_info is not None and card_info.get('bank') is not None:
            card_bank = card_info.get('bank')
        else:
            card_bank = iban_parsed['bank']

        card_owner_name = card_info.get('ownerName') if card_info is not None else None
        deposit_number = iban_parsed['deposit_number']
        if deposit_number is None and card_info is not None:
            deposit_number = card_info.get('depositNumber')

        return {
            'card_number': payload.get('number') if payload.get('number') is not None else number,
            'card_type': card_type,
            'card_bank': card_bank,
            'card_owner_name': card_owner_name,
            'iban': iban_parsed['iban'],
            'bank': iban_parsed['bank'],
            'deposit_number': deposit_number,
            'status': iban_parsed['status'],
            'owners': iban_parsed['owners'],
            'track_id': track_id,
            'raw': payload,
        }

    def deposit_to_iban(self, bank: str, number: str) -> dict[str, Any]:
        """Convert a bank deposit number to IBAN and owners."""
        payload, track_id = self._authed_request(
            'GET',
            '/v1/deposits',
            query={'bank': bank, 'number': number, 'iban': 'true'},
        )
        result = _parse_iban_info(payload)
        result['track_id'] = track_id
        result['raw'] = payload
        return result

    def card_iban_availability(self) -> dict[str, Any]:
        """Check per-bank availability for card-to-IBAN conversion."""
        payload, track_id = self._authed_request(
            'GET',
            '/v1/services/availability',
            query={'cardToIBAN': 'true'},
        )
        report = payload.get('availabilityReport')
        banks: list[dict[str, Any]] = []

        if isinstance(report, dict):
            nested = report.get('cardToIBAN')
            mapping = nested if isinstance(nested, dict) else report
            for bank, state in mapping.items():
                available = state if isinstance(state, bool) else str(state).upper() == 'AVAILABLE'
                banks.append({'bank': bank, 'available': available})
        elif isinstance(report, list):
            for entry in report:
                if isinstance(entry, dict):
                    if 'available' in entry:
                        available = bool(entry['available'])
                    else:
                        available = str(entry.get('status', '')).upper() == 'AVAILABLE'
                    banks.append({'bank': entry.get('bank'), 'available': available})

        return {
            'banks': banks,
            'track_id': track_id,
            'raw': payload,
        }

    def match_iban_national_code(self, iban: str, national_code: str, birth_date: str) -> dict[str, Any]:
        """Verify whether an IBAN belongs to a given national code and birth date."""
        payload, track_id = self._authed_request(
            'GET',
            '/v1/services/matching',
            query={'iban': iban, 'nationalCode': national_code, 'birthDate': birth_date},
        )
        return {
            'matched': bool(payload.get('matched')),
            'track_id': track_id,
            'raw': payload,
        }

    def daily_report(self, year_month_day: str) -> dict[str, Any]:
        """Fetch Jibit daily usage counts for a given Shamsi yyMMdd date."""
        payload, track_id = self._authed_request(
            'GET',
            '/v1/reports/daily',
            query={'yearMonthDay': year_month_day},
        )
        raw_services = _extract_daily_services(payload)

        services: list[dict[str, Any]] = []
        for entry in raw_services:
            if isinstance(entry, dict):
                services.append(
                    {
                        'service': entry['service'] if 'service' in entry else entry.get('serviceName'),
                        'persian_name': (
                            entry['persian_name'] if 'persian_name' in entry else entry.get('persianName')
                        ),
                        'count': int(entry.get('count', 0) or 0),
                    }
                )

        return {
            'services': services,
            'track_id': track_id,
            'raw': payload,
        }
