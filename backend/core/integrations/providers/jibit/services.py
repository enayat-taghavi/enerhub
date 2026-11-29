"""
سرویس جیبیت در سرور (طرح بخش ۵.۳ و ۵.۴): ساخت کلاینت، استعلام با حافظهٔ جواب‌ها، قفل تک‌پرواز،
سقف روزانه، ثبت سابقه، آزمایش اتصال و مصرف.

قانون‌ها:
- جواب موفق برای همیشه در BankInquiryResult می‌ماند و استعلام بعدی بدون تماس و بدون هزینه است.
- جواب ناموفق ذخیره نمی‌شود و فقط در سابقه (IntegrationCall) می‌آید.
- مهلت تمام‌شده خودکار دوباره فرستاده نمی‌شود.
- جواب آزمایشی (fake) فقط وقتی حالت آزمایشی روشن است از حافظه خوانده می‌شود و هرگز جای جواب واقعی را نمی‌گیرد.
- کلیدها و توکن‌ها هیچ‌وقت در جواب، لاگ یا متن خطا نمی‌آیند.
"""
from __future__ import annotations

import hashlib
import re
import time as _time

import jdatetime
from django.core.cache import cache
from django.db.models import Count, Q, Sum
from django.utils import timezone

from common import banking
from integrations import registry
from integrations.config import base_url, get_config, get_secrets
from integrations.limits import LimitReached, check_caps, today_start
from integrations.models import BankInquiryResult, IntegrationCall

from . import banks, names, prices
from .client import InMemoryTokenStore, JibitClient
from .errors import JibitError
from .fake import FakeTransport

PROVIDER = 'jibit'
TOKEN_TIMEOUT = 20 * 3600
LOCK_TIMEOUT = 40
LOCK_WAIT_SECONDS = 12
LOCK_WAIT_STEP = 0.3
BALANCES_TIMEOUT = 600
ORIGINS = ('form', 'batch', 'tool', 'admin')

STATUS_FA = {
    'ACTIVE': 'فعال',
    'BLOCK_WITH_DEPOSIT': 'مسدود (واریز ممکن)',
    'BLOCK_WITHOUT_DEPOSIT': 'مسدود (واریز ممکن نیست)',
    'IDLE': 'راکد',
    'UNKNOWN': 'نامشخص',
}
BALANCE_LABELS = {'WLT': 'کیف پول', 'WAW': 'WAW'}

_DIGITS = str.maketrans('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')
_SEPARATORS = re.compile(r'[\s\-_‌‏‎]')


class IntegrationDisabled(Exception):
    def __init__(self, message_fa: str = 'استعلام بانکی خاموش است'):
        super().__init__(message_fa)
        self.message_fa = message_fa


# ─── اعتبارسنجی ورودی (قاعده‌ها در common.banking) ───────────────────────────────

def _clean(value) -> str:
    return _SEPARATORS.sub('', str(value or '').translate(_DIGITS))


# رقم کنترل شبا و کارت از هستهٔ بانکی مشترک (common.banking)؛ این‌جا تکرار نمی‌شود
iban_checksum_ok = banking.iban_checksum_ok
luhn_ok = banking.luhn_valid


def normalize_iban(value) -> str:
    iban = _clean(value).upper()
    if not re.fullmatch(r'IR\d{24}', iban) or not iban_checksum_ok(iban):
        raise ValueError('شبا نامعتبر است')
    return iban


def normalize_card(value) -> str:
    card = _clean(value)
    if not re.fullmatch(r'\d{16}', card) or not luhn_ok(card):
        raise ValueError('شماره کارت اشتباه است')
    return card


def normalize_national_code(value) -> str:
    code = _clean(value)
    if not re.fullmatch(r'\d{10}', code):
        raise ValueError('کد ملی نامعتبر است')
    return code


def normalize_birth_date(value) -> str:
    text = re.sub(r'[/.]', '', _clean(value))
    if not re.fullmatch(r'\d{8}', text):
        raise ValueError('تاریخ تولد نامعتبر است')
    return text


# ─── کلاینت ─────────────────────────────────────────────────────────────────────────────────────

class CacheTokenStore:
    """توکن‌های جیبیت در cache جنگو (۲۰ ساعت)."""

    def __init__(self, key: str):
        self._key = key

    def get(self):
        tokens = cache.get(self._key)
        return dict(tokens) if isinstance(tokens, dict) else None

    def set(self, tokens):
        cache.set(self._key, dict(tokens), TOKEN_TIMEOUT)


def _live_transport():
    """None یعنی transport پیش‌فرض (requests). تست‌ها این را با FakeTransport عوض می‌کنند."""
    return None


def _fake_transport():
    return FakeTransport()


def _spec():
    return registry.get(PROVIDER)


def _key_hash(base: str, api_key: str) -> str:
    return hashlib.sha1((base + api_key).encode('utf-8')).hexdigest()[:16]


def build_client(config) -> JibitClient:
    base = base_url(config, _spec())
    if config.fake_mode:
        return JibitClient(base, 'fake', 'fake', token_store=InMemoryTokenStore(), transport=_fake_transport())
    secrets = get_secrets(config)
    api_key = secrets.get('api_key') or ''
    secret_key = secrets.get('secret_key') or ''
    if not api_key or not secret_key:
        raise JibitError('credentials.missing', 'auth', 'کلید جیبیت ثبت نشده')
    store = CacheTokenStore(f'integrations:jibit:tokens:{_key_hash(base, api_key)}')
    return JibitClient(base, api_key, secret_key, token_store=store, transport=_live_transport())


# ─── حافظه، قفل و سابقه ────────────────────────────────────────────────────────────────────────

def _usable(row, config):
    if row is None:
        return None
    if row.source == 'fake' and not config.fake_mode:
        return None
    return row


def _find(kind, value, config):
    return _usable(BankInquiryResult.objects.filter(kind=kind, value=value).first(), config)


def _log_call(*, kind, value, user, company_id, origin, outcome, result=None, error_code='',
              charged=False, price=None, track_id='', duration_ms=None):
    return IntegrationCall.objects.create(
        provider=PROVIDER,
        company_id=company_id or None,
        user=user if getattr(user, 'pk', None) else None,
        kind=kind,
        value=str(value or '')[:80],
        result=result if getattr(result, 'pk', None) else None,
        outcome=outcome,
        error_code=str(error_code or '')[:60],
        charged=charged,
        price_rials=price,
        track_id=str(track_id or '')[:50],
        duration_ms=duration_ms,
        origin=origin if origin in ORIGINS else '',
    )


def _store(kind, value, fields: dict, *, fake: bool):
    """
    ذخیره یا به‌روزرسانی جواب موفق. جواب آزمایشی هرگز جای جواب واقعی را نمی‌گیرد؛ در آن حالت
    یک نمونهٔ ذخیره‌نشده برمی‌گردد.
    """
    fields = dict(fields)
    fields['source'] = 'fake' if fake else fields.get('source', 'jibit')
    fields['last_at'] = timezone.now()
    existing = BankInquiryResult.objects.filter(kind=kind, value=value).first()
    if fake and existing is not None and existing.source != 'fake':
        return BankInquiryResult(kind=kind, value=value, **fields)
    if existing is None:
        return BankInquiryResult.objects.create(kind=kind, value=value, **fields)
    for key, val in fields.items():
        setattr(existing, key, val)
    existing.save()
    return existing


def _outcome_for(exc: JibitError) -> str:
    if exc.category == 'not_found':
        return 'not_found'
    if exc.category == 'timeout':
        return 'timeout'
    return 'error'


def _run(config, kind, value, *, user, company_id, origin, refresh, price_kind, perform):
    """
    هستهٔ مشترک استعلام: حافظه ← سقف ← قفل ← تماس ← ذخیره و سابقه. خروجی (ردیف جواب، از حافظه بود؟).
    perform(client) دیکشنری فیلدهای ردیف و track_id را برمی‌گرداند: (fields, track_id, after_store).
    """
    log = dict(kind=kind, value=value, user=user, company_id=company_id, origin=origin)

    if not refresh:
        row = _find(kind, value, config)
        if row is not None:
            _log_call(outcome='cached', result=row, **log)
            return row, True

    started = timezone.now()

    def _fresh_row():
        row = _find(kind, value, config)
        if row is not None and (not refresh or row.last_at >= started):
            return row
        return None

    if not config.fake_mode:
        try:
            check_caps(config, user)
        except LimitReached:
            _log_call(outcome='limit', error_code='daily_cap', **log)
            raise

    lock_key = f'integrations:jibit:lock:{kind}:{value}'
    if not cache.add(lock_key, 1, LOCK_TIMEOUT):
        deadline = _time.monotonic() + LOCK_WAIT_SECONDS
        while _time.monotonic() < deadline:
            _time.sleep(LOCK_WAIT_STEP)
            row = _fresh_row()
            if row is not None:
                _log_call(outcome='cached', result=row, **log)
                return row, True
            if cache.add(lock_key, 1, LOCK_TIMEOUT):
                break
        else:
            raise JibitError('in_progress', 'unavailable', 'استعلام همین مورد در جریان است؛ کمی بعد دوباره بزنید')

    try:
        row = _fresh_row()
        if row is not None:
            _log_call(outcome='cached', result=row, **log)
            return row, True

        fake = bool(config.fake_mode)
        price = prices.price_rials(price_kind)
        t0 = _time.monotonic()
        try:
            client = build_client(config)
            fields, track_id, after_store = perform(client)
        except JibitError as exc:
            _log_call(
                outcome=_outcome_for(exc), error_code=exc.code, charged=False,
                track_id=exc.track_id or '', duration_ms=int((_time.monotonic() - t0) * 1000), **log,
            )
            raise
        duration = int((_time.monotonic() - t0) * 1000)
        fields['last_track_id'] = str(track_id or '')[:50]
        row = _store(kind, value, fields, fake=fake)
        if after_store is not None:
            after_store(row, fake)
        _log_call(
            outcome='fake' if fake else 'success', result=row, charged=not fake, price=price,
            track_id=track_id or '', duration_ms=duration, **log,
        )
        return row, False
    finally:
        cache.delete(lock_key)


def _clean_owners(owners) -> list[dict]:
    cleaned = []
    for owner in owners or []:
        if not isinstance(owner, dict):
            continue
        first = names.display_name(owner.get('first_name'), '')
        last = names.display_name('', owner.get('last_name'))
        if first or last:
            cleaned.append({'first_name': first, 'last_name': last})
    return cleaned


def _iban_fields(data: dict) -> dict:
    bank = data.get('bank') or ''
    return {
        'bank_identifier': str(bank)[:40],
        'bank_code': banks.bank_code(bank) or '',
        'owner_names': _clean_owners(data.get('owners')),
        'account_number': str(data.get('deposit_number') or '')[:40],
        'iban': str(data.get('iban') or '')[:34],
        'account_status': str(data.get('status') or '')[:40],
        'raw': data.get('raw') if isinstance(data.get('raw'), dict) else {},
    }


def _upsert_derived_iban(card_row, fake: bool) -> None:
    """جواب کارت شبا هم دارد: ردیف شبای «به‌دست‌آمده» بدون تماس تازه (مگر جواب مستقیم جیبیت از قبل باشد)."""
    try:
        iban = normalize_iban(card_row.iban)
    except ValueError:
        return
    existing = BankInquiryResult.objects.filter(kind='iban', value=iban).first()
    if existing is not None:
        if existing.source == 'jibit':
            return
        if fake and existing.source != 'fake':
            return
    fields = {
        'bank_identifier': card_row.bank_identifier,
        'bank_code': card_row.bank_code,
        'owner_names': card_row.owner_names,
        'account_number': card_row.account_number,
        'iban': iban,
        'account_status': card_row.account_status,
        'raw': {},
        'last_track_id': card_row.last_track_id,
        'source': 'fake' if fake else 'derived',
        'last_at': timezone.now(),
    }
    if existing is None:
        BankInquiryResult.objects.create(kind='iban', value=iban, **fields)
    else:
        for key, val in fields.items():
            setattr(existing, key, val)
        existing.save()


def _result_dict(row, *, from_cache: bool, expected_name=None) -> dict:
    owners = [
        names.display_name(o.get('first_name'), o.get('last_name'))
        for o in (row.owner_names or []) if isinstance(o, dict)
    ]
    owners = [o for o in owners if o]
    status = row.account_status or ''
    checked = row.last_at or row.first_at
    return {
        'kind': row.kind,
        'value': row.value,
        'from_cache': from_cache,
        'checked_at': checked.isoformat() if checked else None,
        'source': row.source,
        'fake': row.source == 'fake',
        'bank_code': row.bank_code,
        'bank_name': banks.bank_name_fa(row.bank_identifier) if row.bank_identifier else '',
        'card_type': row.card_type,
        'owners': owners,
        'owner_name': ' و '.join(owners),
        'account_number': row.account_number,
        'iban': row.iban,
        'status': status,
        'status_fa': (STATUS_FA.get(status) or STATUS_FA['UNKNOWN']) if status else '',
        'compare': names.compare_names(expected_name, row.owner_names) if expected_name else None,
    }


def _require_enabled(config):
    if not config.enabled:
        raise IntegrationDisabled()


# ─── تابع‌های عمومی ─────────────────────────────────────────────────────────────────────────────

def lookup(kind, value, *, user, company_id, origin, refresh=False, expected_name=None) -> dict:
    """استعلام شبا یا کارت با حافظهٔ جواب‌ها. حسابداری هم همین را صدا می‌زند."""
    if kind == 'iban':
        value = normalize_iban(value)
        price_kind = 'iban'

        def perform(client):
            data = client.iban(value)
            return _iban_fields(data), data.get('track_id'), None
    elif kind == 'card':
        value = normalize_card(value)
        price_kind = 'card_iban'

        def perform(client):
            data = client.card_to_iban(value)
            fields = _iban_fields(data)
            fields['card_type'] = str(data.get('card_type') or '')[:30]
            owner = data.get('card_owner_name')
            fields['card_owner_name'] = names.display_name(owner, '')[:200] if owner else ''
            if data.get('card_bank') and not fields['bank_identifier']:
                fields['bank_identifier'] = str(data['card_bank'])[:40]
                fields['bank_code'] = banks.bank_code(data['card_bank']) or ''
            return fields, data.get('track_id'), _upsert_derived_iban
    else:
        raise ValueError('نوع استعلام نامعتبر است')

    config = get_config(PROVIDER)
    _require_enabled(config)
    row, from_cache = _run(
        config, kind, value, user=user, company_id=company_id, origin=origin,
        refresh=bool(refresh), price_kind=price_kind, perform=perform,
    )
    return _result_dict(row, from_cache=from_cache, expected_name=expected_name)


def cached_result(kind, value, *, expected_name=None) -> dict | None:
    """
    جواب ذخیره‌شدهٔ استعلام شبا یا کارت بدون تماس، هزینه و سابقه (برای ذخیرهٔ حساب: نام صاحب حساب و
    برچسب ناسازگاری)؛ ورودی نادرست یا نبود جواب → None. قاعدهٔ جواب آزمایشی همان _find است.
    """
    try:
        if kind == 'iban':
            value = normalize_iban(value)
        elif kind == 'card':
            value = normalize_card(value)
        else:
            return None
    except ValueError:
        return None
    row = BankInquiryResult.objects.filter(kind=kind, value=value).first()
    if row is not None and row.source == 'fake':
        # بی ساختن ردیف تنظیمات (get_config می‌سازد): جواب آزمایشی فقط با حالت آزمایشی روشن
        from integrations.models import IntegrationConfig
        if not IntegrationConfig.objects.filter(code=PROVIDER, fake_mode=True).exists():
            row = None
    return _result_dict(row, from_cache=True, expected_name=expected_name) if row is not None else None


def match_national_code(iban, national_code, birth_date, *, user, company_id, origin) -> dict:
    """تطبیق شبا با کد ملی و تاریخ تولد (پولی؛ جواب در حافظه می‌ماند)."""
    iban = normalize_iban(iban)
    national_code = normalize_national_code(national_code)
    birth_date = normalize_birth_date(birth_date)
    value = f'{iban}:{national_code}:{birth_date}'

    def perform(client):
        data = client.match_iban_national_code(iban, national_code, birth_date)
        fields = {
            'matched': bool(data.get('matched')),
            'iban': iban,
            'raw': data.get('raw') if isinstance(data.get('raw'), dict) else {},
        }
        return fields, data.get('track_id'), None

    config = get_config(PROVIDER)
    _require_enabled(config)
    row, from_cache = _run(
        config, 'iban_national', value, user=user, company_id=company_id, origin=origin,
        refresh=False, price_kind='iban_national_code', perform=perform,
    )
    checked = row.last_at or row.first_at
    return {
        'matched': bool(row.matched),
        'from_cache': from_cache,
        'checked_at': checked.isoformat() if checked else None,
        'fake': row.source == 'fake',
    }


def test_connection(config, save_result: bool = True) -> tuple[bool, str]:
    """
    فقط توکن می‌گیرد (رایگان). با save_result نتیجه در ردیف تنظیمات نوشته می‌شود؛
    برای مقدارهای ذخیره‌نشدهٔ فرم (save_result=False) هیچ چیزی ذخیره نمی‌شود.
    """
    try:
        client = build_client(config)
        client.test_connection()
        ok, message = True, 'اتصال برقرار است'
    except JibitError as exc:
        ok, message = False, exc.message_fa
    except ValueError as exc:
        ok, message = False, str(exc) or 'آدرس جیبیت مجاز نیست'
    if not save_result:
        return ok, message
    config.last_test_at = timezone.now()
    config.last_test_ok = ok
    config.last_test_message = message[:300]
    config.save(update_fields=['last_test_at', 'last_test_ok', 'last_test_message', 'updated_at'])
    return ok, message


def _balances(config) -> dict:
    try:
        base = base_url(config, _spec())
        api_key = 'fake' if config.fake_mode else (get_secrets(config).get('api_key') or '')
        cache_key = f'integrations:jibit:balances:{_key_hash(base, api_key)}:{int(bool(config.fake_mode))}'
        cached = cache.get(cache_key)
        if isinstance(cached, list):
            return {'balances': cached}
        client = build_client(config)
        items = [
            {'type': b.get('type'), 'currency': b.get('currency'), 'amount': b.get('amount')}
            for b in client.balances().get('balances', [])
        ]
        cache.set(cache_key, items, BALANCES_TIMEOUT)
        return {'balances': items}
    except JibitError as exc:
        return {'balances': [], 'balances_error': exc.message_fa}
    except ValueError:
        return {'balances': [], 'balances_error': 'آدرس جیبیت مجاز نیست'}


def _shamsi_yy_mm_dd(gregorian_date=None) -> str:
    """تبدیل تاریخ میلادی (پیش‌فرض: امروز محلی) به قالب شمسی yyMMdd برای گزارش روزانهٔ جیبیت."""
    target = gregorian_date or timezone.localdate()
    return jdatetime.date.fromgregorian(date=target).strftime('%y%m%d')


def _daily_report(config) -> dict:
    try:
        client = build_client(config)
        report = client.daily_report(_shamsi_yy_mm_dd())
        return {'services': report.get('services', [])}
    except JibitError as exc:
        return {'services': [], 'error': exc.message_fa}
    except ValueError:
        return {'services': [], 'error': 'آدرس جیبیت مجاز نیست'}


def today_counts(provider: str = PROVIDER) -> dict:
    qs = IntegrationCall.objects.filter(provider=provider, created_at__gte=today_start())
    paid_q = Q(charged=True)
    totals = qs.aggregate(paid=Count('id', filter=paid_q), cached=Count('id', filter=Q(outcome='cached')))
    by_company = [
        {
            'company_id': r['company_id'],
            'company_name': r['company__name'] or '',
            'paid': r['paid'],
            'cached': r['cached'],
            'price_rials': r['price'] or 0,
        }
        for r in qs.values('company_id', 'company__name').annotate(
            paid=Count('id', filter=paid_q),
            cached=Count('id', filter=Q(outcome='cached')),
            price=Sum('price_rials', filter=paid_q),
        ).order_by('company_id')
    ]
    by_kind = [
        {'kind': r['kind'], 'paid': r['paid'], 'cached': r['cached'], 'price_rials': r['price'] or 0}
        for r in qs.values('kind').annotate(
            paid=Count('id', filter=paid_q),
            cached=Count('id', filter=Q(outcome='cached')),
            price=Sum('price_rials', filter=paid_q),
        ).order_by('kind')
    ]
    return {
        'paid': totals['paid'] or 0,
        'cached': totals['cached'] or 0,
        'by_company': by_company,
        'by_kind': by_kind,
    }


def usage(config) -> dict:
    out = _balances(config)
    out['balance_labels'] = dict(BALANCE_LABELS)
    out['today'] = today_counts(config.code)
    out['jibit_daily'] = _daily_report(config)
    out['fake_mode'] = bool(config.fake_mode)
    return out
