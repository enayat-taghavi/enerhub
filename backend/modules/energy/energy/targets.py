"""
ورود فهرست مشترکین هدف شرکت گاز از اکسل (مرحله‌ی د۲).

- فایل در پوشه‌ی خصوصی بیرون از MEDIA_ROOT (import_root()، زیرپوشه‌ی شرکت) ذخیره و برای سند نگه داشته می‌شود؛
  زیر MEDIA_ROOT نیست چون مسیر /media/ هسته هر فایلی را بدون ورود سرو می‌کند.
- ستون‌ها با نام سرستون شناخته می‌شوند (نه جایشان)؛ ستون ماهانه «<ماه> <سال>» است، مثل «فروردین 1402».
- خواندن جریانی (openpyxl فقط‌خواندنی)؛ هر CHUNK_ROWS ردیف یک تراکنش. ورود دوباره بی‌اثر است: مشترک با
  (شرکت، شماره اشتراک) و مصرف با (مشترک، سال، ماه) درج یا به‌روز می‌شود و هیچ ردیفی حذف نمی‌شود.
- قاعده‌ی ماه‌ها: خانه‌ی خالی ذخیره نمی‌شود؛ صفرِ بعد از ماه آخرین قرائت (یا بدون تاریخ آخرین قرائت) ذخیره
  نمی‌شود؛ هر عدد غیرصفر و هر صفر تا ماه آخرین قرائت ذخیره می‌شود. خانه‌ی خالی مقدار موجود را پاک نمی‌کند.
- پردازش در رشته‌ی پس‌زمینه؛ اگر پروسه وسط کار بمیرد، گام زمان‌بند دسته‌ی بی‌نبض را از اول اجرا می‌کند.
  هر اجرا شماره‌ی تلاش خودش را دارد و اگر اجرای دیگری دسته را برداشته باشد، متوقف می‌شود.
"""
import hashlib
import logging
import re
import threading
import time
import uuid
import zipfile
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path

import jdatetime
import openpyxl
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.db import connection, transaction
from django.db.models import Q
from django.utils import timezone

from . import conf
from .karvar.normalize import normalize_keyno, normalize_mobile, normalize_text, to_latin_digits
from .models import MonthlyConsumption, TargetImportBatch, TargetSubscriber

log = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 100 * 1024 * 1024          # سقف بارگذاری از مرورگر (سقف کلادفلر روی محیط آزمایشی)
MAX_UNZIPPED_BYTES = 3 * 1024 * 1024 * 1024    # سقف حجم بازشده‌ی کل فایل
MAX_ZIP_RATIO = 200                             # سقف نسبت فشرده‌سازی هر بخش بزرگ (بمب زیپ)
MAX_ZIP_ENTRIES = 2000
MAX_ROWS = 1_000_000
CHUNK_ROWS = 1000
ERRORS_CAP = 1000
STALE_SECONDS = 5 * 60
HEARTBEAT_SECONDS = 30
MAX_ATTEMPTS = 3
HEADER_SCAN_ROWS = 5
Q3 = Decimal('0.001')
MAX_VOLUME = Decimal('99999999999.999')

MONTHS = ('فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
          'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند')

# سرستون یکسان‌شده → (فیلد، نوع)
COLUMNS = {
    'اشتراک': ('keyno', 'keyno'),
    'نام': ('name', 'text200'),
    'موبایل': ('mobile', 'mobile'),
    'روستا': ('village', 'text100'),
    'فرکانس': ('read_frequency', 'text5'),
    'آدرس': ('address', 'text'),
    'نوع مصرف': ('usage_type', 'text60'),
    'کد نوع مصرف': ('usage_code', 'int'),
    'تعداد واحد': ('unit_count', 'int'),
    'ظرفیت': ('meter_capacity', 'int'),
    'حداکثر مصرف ساعتی': ('max_hourly', 'decimal'),
    'نوع فعالیت': ('activity_type', 'text60'),
    'زیربنا': ('floor_area', 'int'),
    'شهری/روستایی': ('area_kind', 'area'),
    'سازمان حمایتی': ('support_org', 'text100'),
    'وضعیت': ('gas_status', 'int'),
    'شناسه قبض': ('bill_id', 'digits'),
    'کد ناحیه': ('region_code', 'int'),
    'ناحیه': ('region_name', 'text100'),
    'حوزه': ('zone', 'int'),
    'تاریخ شروع مصرف': ('consumption_start', 'jdate'),
    'تاریخ آخرین قرائت': ('last_reading', 'jdate'),
}
FIELD_LABELS = {field: header for header, (field, _kind) in COLUMNS.items()}
TARGET_FIELDS = tuple(field for field, _kind in COLUMNS.values() if field != 'keyno')
TEXT_LIMITS = {'text200': 200, 'text100': 100, 'text60': 60, 'text5': 5, 'text': 2000}
INT_MAX = 2_147_483_647
SMALL_INT_FIELDS = ('usage_code', 'gas_status')
SMALL_INT_MAX = 32_767

_FA_DIGITS = str.maketrans('0123456789', '۰۱۲۳۴۵۶۷۸۹')


def _period_text(year, month) -> str:
    """«اردیبهشت ۱۴۰۵» برای پیام کاربر"""
    return f'{MONTHS[month - 1]} {str(year).translate(_FA_DIGITS)}'


_MONTH_RE = re.compile(r'^(%s)\s*(\d{4})$' % '|'.join(MONTHS))
_MONTH_RE_REVERSED = re.compile(r'^(\d{4})\s*(%s)$' % '|'.join(MONTHS))


class ImportFileError(Exception):
    """فایل پذیرفتنی نیست؛ پیام فارسی برای کاربر."""


# ---------------------------------------------------------------- سرستون

def _header_key(value) -> str:
    text = normalize_text(value).replace(chr(0x200C), ' ')  # نیم‌فاصله در سرستون مثل فاصله
    text = re.sub(r'\s*/\s*', '/', text)
    return re.sub(r'\s+', ' ', text)


def parse_header(row):
    """
    نگاشت سرستون: {'columns': {اندیس: فیلد}، 'months': {اندیس: (سال، ماه)}، 'unknown': [...]}.
    ستون «اشتراک» لازم است؛ ستون تکراری خطای فایل است.
    """
    columns, months, unknown, seen = {}, {}, [], set()
    normalized_columns = {_header_key(h): spec for h, spec in COLUMNS.items()}
    for index, raw in enumerate(row):
        key = _header_key(raw)
        if not key:
            continue
        period = None
        match = _MONTH_RE.match(key)
        if match:
            period = (int(match.group(2)), MONTHS.index(match.group(1)) + 1)
        else:
            match = _MONTH_RE_REVERSED.match(key)
            if match:
                period = (int(match.group(1)), MONTHS.index(match.group(2)) + 1)
        if period:
            if period in seen:
                raise ImportFileError(f'ستون «{key}» دو بار آمده است.')
            seen.add(period)
            months[index] = period
        elif key in normalized_columns:
            field = normalized_columns[key][0]
            if field in seen:
                raise ImportFileError(f'ستون «{key}» دو بار آمده است.')
            seen.add(field)
            columns[index] = field
        else:
            unknown.append(key[:60])
    return {'columns': columns, 'months': months, 'unknown': unknown}


def _find_header(rows_iter):
    """سرستون در یکی از HEADER_SCAN_ROWS ردیف اول است؛ (شماره‌ی ردیف، نگاشت)."""
    for number, row in enumerate(rows_iter, start=1):
        mapping = parse_header(row or ())
        if 'keyno' in mapping['columns'].values():
            return number, mapping
        if number >= HEADER_SCAN_ROWS:
            break
    raise ImportFileError('ستون «اشتراک» در سرستون فایل پیدا نشد.')


# ---------------------------------------------------------------- مقدارها

def _as_int(value):
    """عدد صحیح یا None (خالی)؛ ValueError برای مقدار نامعتبر."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, bool):
        raise ValueError
    if isinstance(value, int):
        number = value
    elif isinstance(value, float):
        if not value.is_integer():
            raise ValueError
        number = int(value)
    else:
        text = to_latin_digits(value).replace(',', '')
        if not re.fullmatch(r'-?\d+(\.0+)?', text):
            raise ValueError
        number = int(Decimal(text))
    if abs(number) > INT_MAX:
        raise ValueError
    return number


def _as_decimal(value):
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, bool):
        raise ValueError
    try:
        if isinstance(value, (int, float)):
            number = Decimal(repr(value)) if isinstance(value, float) else Decimal(value)
        else:
            number = Decimal(to_latin_digits(value).replace(',', '').replace('٫', '.'))
    except InvalidOperation as exc:
        raise ValueError from exc
    if not number.is_finite():
        raise ValueError
    return number.quantize(Q3, rounding=ROUND_HALF_UP)


def _as_jdate(value):
    """تاریخ شمسی هشت‌رقمی (۱۴۰۵۰۵۲۸) یا «۱۴۰۵/۰۵/۲۸» به تاریخ میلادی؛ خالی یا صفر None."""
    if value is None:
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    text = to_latin_digits(value)
    if text in ('', '0'):
        return None
    match = re.fullmatch(r'(\d{4})[/\-]?(\d{1,2})[/\-]?(\d{1,2})', text)
    if not match or (text.isdigit() and len(text) != 8):
        raise ValueError
    year, month, day = (int(part) for part in match.groups())
    return jdatetime.date(year, month, day).togregorian()


def _clean_value(field, kind, raw):
    """مقدار یکسان‌شده‌ی یک خانه؛ ValueError یعنی هشدار (خانه خالی می‌ماند)."""
    if kind.startswith('text'):
        return normalize_text(raw)[:TEXT_LIMITS[kind]]
    if kind == 'int':
        number = _as_int(raw)
        if number is not None and number < 0 and field != 'gas_status':
            raise ValueError
        if number is not None and field in SMALL_INT_FIELDS and abs(number) > SMALL_INT_MAX:
            raise ValueError
        return number
    if kind == 'decimal':
        number = _as_decimal(raw)
        if number is not None and (number < 0 or number >= Decimal('1000000000')):
            raise ValueError
        return number
    if kind == 'digits':
        if isinstance(raw, float) and raw.is_integer():
            raw = int(raw)
        text = to_latin_digits(raw)
        if text and (not text.isdigit() or len(text) > 20):
            raise ValueError
        return text
    if kind == 'mobile':
        if isinstance(raw, float) and raw.is_integer():
            raw = int(raw)
        text = to_latin_digits(raw)
        if text.strip('0') == '':
            return ''
        return normalize_mobile(text)
    if kind == 'area':
        text = normalize_text(raw)
        if not text:
            return ''
        if text in ('شهری',):
            return 'urban'
        if text in ('روستایی',):
            return 'rural'
        raise ValueError
    if kind == 'jdate':
        return _as_jdate(raw)
    raise AssertionError(kind)


def _keyno_of(raw):
    if isinstance(raw, float) and raw.is_integer():
        raw = int(raw)
    keyno = normalize_keyno(raw)
    if not keyno or len(keyno) > 20:
        raise ValueError
    return keyno


def parse_row(row, mapping):
    """
    یک ردیف داده → (keyno، فیلدها، مصرف‌ها، هشدارها) یا ImportRowError.
    مصرف‌ها: [(سال، ماه، Decimal)] پس از قاعده‌ی ماه‌ها.
    """
    keyno_index = next(i for i, f in mapping['columns'].items() if f == 'keyno')
    raw_keyno = row[keyno_index] if keyno_index < len(row) else None
    try:
        keyno = _keyno_of(raw_keyno)
    except ValueError:
        raise ImportRowError('شماره اشتراک خالی یا نامعتبر است.', '')
    fields, warnings = {}, []
    for index, field in mapping['columns'].items():
        if field == 'keyno':
            continue
        kind = COLUMNS[FIELD_LABELS[field]][1]
        raw = row[index] if index < len(row) else None
        try:
            fields[field] = _clean_value(field, kind, raw)
        except (ValueError, ArithmeticError):
            fields[field] = '' if kind.startswith('text') or kind in ('digits', 'mobile', 'area') else None
            warnings.append(f'مقدار «{FIELD_LABELS[field]}» نامعتبر است و خالی ماند.')
    last = fields.get('last_reading')
    last_period = None
    if last is not None:
        jlast = jdatetime.date.fromgregorian(date=last)
        last_period = (jlast.year, jlast.month)
    volumes = []
    for index, (year, month) in mapping['months'].items():
        raw = row[index] if index < len(row) else None
        if raw is None or (isinstance(raw, str) and not raw.strip()):
            continue
        try:
            volume = _as_decimal(raw)
        except (ValueError, ArithmeticError):
            raise ImportRowError(f'مصرف {_period_text(year, month)} عدد نیست.', keyno)
        if volume < 0:
            raise ImportRowError(f'مصرف {_period_text(year, month)} منفی است.', keyno)
        if volume > MAX_VOLUME:
            raise ImportRowError(f'مصرف {_period_text(year, month)} بیش از اندازه است.', keyno)
        if volume == 0 and (last_period is None or (year, month) > last_period):
            continue
        volumes.append((year, month, volume))
    return keyno, fields, volumes, warnings


class ImportRowError(Exception):
    def __init__(self, message, keyno):
        super().__init__(message)
        self.message = message
        self.keyno = keyno


# ---------------------------------------------------------------- فایل

def private_root(setting, default_name) -> Path:
    """
    پوشه‌ی خصوصی فایل‌های داده‌ی مشترک؛ روی سرور: shared/private_uploads/<نام> کنار shared/media.
    هرگز زیر MEDIA_ROOT نیست، چون مسیر /media/ هسته هر فایلی را بدون ورود سرو می‌کند.
    """
    configured = str(conf.get(setting) or '').strip()
    media = Path(settings.MEDIA_ROOT).resolve()
    root = Path(configured) if configured else media.parent / 'private_uploads' / default_name
    if root.resolve() == media or media in root.resolve().parents:
        raise ImproperlyConfigured(f'{setting} must not be inside MEDIA_ROOT.')
    return root


def import_root() -> Path:
    return private_root('ENERGY_IMPORT_DIR', 'energy_imports')


def imports_dir(company_id) -> Path:
    path = import_root() / str(int(company_id))
    path.mkdir(parents=True, exist_ok=True)
    return path


def stored_path(batch) -> Path:
    return import_root() / batch.file_path


def check_workbook(path: Path):
    """امضا، حجم بازشده و سرستون فایل را می‌سنجد؛ ImportFileError با پیام فارسی."""
    with open(path, 'rb') as fh:
        if fh.read(4) != b'PK\x03\x04':
            raise ImportFileError('فایل اکسل (xlsx) معتبر نیست.')
    try:
        with zipfile.ZipFile(path) as archive:
            infos = archive.infolist()
            if len(infos) > MAX_ZIP_ENTRIES:
                raise ImportFileError('ساختار فایل اکسل غیرعادی است.')
            total = 0
            for info in infos:
                total += info.file_size
                if info.file_size > 10 * 1024 * 1024 and info.file_size > MAX_ZIP_RATIO * max(info.compress_size, 1):
                    raise ImportFileError('ساختار فایل اکسل غیرعادی است.')
            if total > MAX_UNZIPPED_BYTES:
                raise ImportFileError('فایل اکسل پس از باز شدن بیش از اندازه بزرگ است.')
            if 'xl/workbook.xml' not in {info.filename for info in infos}:
                raise ImportFileError('فایل اکسل (xlsx) معتبر نیست.')
    except zipfile.BadZipFile as exc:
        raise ImportFileError('فایل اکسل (xlsx) معتبر نیست.') from exc
    with open(path, 'rb') as fh:
        workbook = _open(fh)
        try:
            sheet = workbook.worksheets[0]
            _number, mapping = _find_header(sheet.iter_rows(values_only=True, max_row=HEADER_SCAN_ROWS))
            return mapping
        finally:
            workbook.close()


def _open(fh):
    """
    کتاب کار فقط‌خواندنی روی دستگیره‌ی فایلی که فراخوان می‌بندد، تا فایل حتی با خطای وسط خواندن باز نماند
    (در ویندوز فایل باز پاک نمی‌شود).
    """
    try:
        return openpyxl.load_workbook(fh, read_only=True, data_only=True)
    except Exception as exc:  # noqa: BLE001 — هر خرابی فایل پیام یکسان می‌گیرد
        raise ImportFileError('فایل اکسل باز نشد؛ فایل را دوباره از اکسل ذخیره کنید.') from exc


def store_upload(company_id, chunks, file_name, max_bytes=MAX_UPLOAD_BYTES):
    """فایل را تکه‌تکه در پوشه‌ی خصوصی می‌نویسد؛ (مسیر نسبی، حجم، sha256). فایل بیش از سقف ذخیره نمی‌شود."""
    if not str(file_name or '').lower().endswith('.xlsx'):
        raise ImportFileError('فقط فایل اکسل با پسوند xlsx پذیرفته می‌شود.')
    target = imports_dir(company_id) / f'{uuid.uuid4().hex}.xlsx'
    digest, size = hashlib.sha256(), 0
    try:
        with open(target, 'wb') as out:
            for chunk in chunks:
                size += len(chunk)
                if max_bytes and size > max_bytes:
                    raise ImportFileError(f'حجم فایل بیش از {max_bytes // (1024 * 1024)} مگابایت است.')
                digest.update(chunk)
                out.write(chunk)
        check_workbook(target)
    except BaseException:
        target.unlink(missing_ok=True)
        raise
    relative = target.relative_to(import_root()).as_posix()
    return relative, size, digest.hexdigest()


def create_batch(company, user, contract, file_name, chunks, max_bytes=MAX_UPLOAD_BYTES):
    """ذخیره‌ی فایل و ساخت دسته‌ی در صف. اگر دسته‌ی در جریان باشد ActiveImportExists."""
    if TargetImportBatch.objects.filter(company=company, status__in=TargetImportBatch.ACTIVE_STATUSES).exists():
        raise ActiveImportExists()
    relative, size, sha = store_upload(company.pk, chunks, file_name, max_bytes=max_bytes)
    try:
        with transaction.atomic():
            return TargetImportBatch.objects.create(
                company=company, contract=contract, file_name=Path(str(file_name)).name[:255], file_path=relative,
                file_size=size, file_sha256=sha, created_by=user)
    except Exception:
        # قید «یک دسته‌ی در جریان» در رقابت دو بارگذاری هم‌زمان؛ فایل ذخیره‌شده‌ی این تلاش بی‌مصرف است
        (import_root() / relative).unlink(missing_ok=True)
        if TargetImportBatch.objects.filter(company=company, status__in=TargetImportBatch.ACTIVE_STATUSES).exists():
            raise ActiveImportExists()
        raise


class ActiveImportExists(Exception):
    pass


# ---------------------------------------------------------------- اجرا

def start_in_background(batch_id):
    """پس از commit تراکنش جاری، دسته در رشته‌ی پس‌زمینه اجرا می‌شود."""
    def _spawn():
        threading.Thread(target=_thread_main, args=(batch_id,), daemon=True, name=f'energy-import-{batch_id}').start()
    transaction.on_commit(_spawn)


def _thread_main(batch_id):
    try:
        run_batch(batch_id)
    finally:
        connection.close()


def _claim(batch_id, now):
    """دسته را برای این اجرا برمی‌دارد؛ شماره‌ی تلاش یا None (در دست اجرای زنده‌ی دیگر، یا پایان‌یافته)."""
    with transaction.atomic():
        batch = TargetImportBatch.objects.select_for_update(skip_locked=True).filter(pk=batch_id).first()
        if batch is None or batch.status not in TargetImportBatch.ACTIVE_STATUSES:
            return None
        if (batch.status == TargetImportBatch.STATUS_RUNNING and batch.heartbeat_at
                and (now - batch.heartbeat_at).total_seconds() < STALE_SECONDS):
            return None
        if batch.attempts >= MAX_ATTEMPTS:
            batch.status = TargetImportBatch.STATUS_FAILED
            batch.error_message = 'پردازش پس از چند تلاش کامل نشد.'
            batch.finished_at = now
            batch.save(update_fields=['status', 'error_message', 'finished_at'])
            return None
        batch.status = TargetImportBatch.STATUS_RUNNING
        batch.attempts += 1
        batch.heartbeat_at = now
        batch.started_at = batch.started_at or now
        batch.progress = 0
        for name in _COUNTERS:
            setattr(batch, name, 0)
        batch.errors = []
        batch.error_message = ''
        batch.save()
        return batch.attempts


_COUNTERS = ('rows_total', 'rows_ok', 'rows_error', 'warnings_count', 'targets_created', 'targets_updated',
             'targets_unchanged', 'consumption_created', 'consumption_updated', 'consumption_unchanged')


class _Superseded(Exception):
    """اجرای دیگری دسته را برداشته است."""


def run_batch(batch_id):
    """اجرای کامل یک دسته (رشته‌ی پس‌زمینه، زمان‌بند یا دستور مدیریتی). True اگر این اجرا آن را تمام کرد."""
    attempt = _claim(batch_id, timezone.now())
    if attempt is None:
        return False
    batch = TargetImportBatch.objects.select_related('company').get(pk=batch_id)
    # شمارنده‌ها و ردیف‌های خطادار تا لحظه‌ی شکست هم ذخیره می‌شوند (تکه‌های commitشده در پایگاه داده می‌مانند)
    state = {'stats': {name: 0 for name in _COUNTERS}, 'errors': []}
    try:
        stats = _process(batch, attempt, state)
    except _Superseded:
        return False
    except ImportFileError as exc:
        _finish(batch_id, attempt, TargetImportBatch.STATUS_FAILED, error_message=str(exc), **_partial(state))
        return True
    except Exception:  # noqa: BLE001 — هر خطای پیش‌بینی‌نشده دسته را می‌بندد؛ داده‌ی واردشده می‌ماند
        log.exception('energy target import %s failed', batch_id)
        _finish(batch_id, attempt, TargetImportBatch.STATUS_FAILED,
                error_message='خطای داخلی در پردازش فایل؛ ردیف‌های پردازش‌شده ذخیره شده‌اند.', **_partial(state))
        return True
    if not _finish(batch_id, attempt, TargetImportBatch.STATUS_DONE, progress=100, **stats):
        return False
    _audit_done(batch_id)
    return True


def _partial(state):
    return {**state['stats'], 'errors': sorted(state['errors'], key=lambda e: e['row'])}


def _finish(batch_id, attempt, status, **fields) -> bool:
    return bool(TargetImportBatch.objects.filter(pk=batch_id, attempts=attempt).update(
        status=status, finished_at=timezone.now(), heartbeat_at=timezone.now(), **fields))


def _audit_done(batch_id):
    from accounts.audit_utils import log_audit_event
    batch = TargetImportBatch.objects.get(pk=batch_id)
    log_audit_event(
        'energy', 'CREATE', user=batch.created_by, company_id=batch.company_id,
        target_model='TargetImportBatch', target_object_id=str(batch.pk), target_repr=batch.file_name[:200],
        # پس از تلاش دوباره (attempts > 1) ردیف‌های نوشته‌شده در تلاش قبلی «بی‌تغییر» شمرده می‌شوند
        details={'event': 'TARGET_IMPORT_DONE', 'contract': batch.contract, 'attempts': batch.attempts,
                 **{name: getattr(batch, name) for name in _COUNTERS}})


def _process(batch, attempt, state):
    path = stored_path(batch)
    if not path.is_file():
        raise ImportFileError('فایل این دسته روی سرور پیدا نشد.')
    with open(path, 'rb') as fh:
        return _process_workbook(batch, attempt, _open(fh), state)


def _process_workbook(batch, attempt, workbook, state):
    try:
        sheet = workbook.worksheets[0]
        rows = sheet.iter_rows(values_only=True)
        header_row, mapping = _find_header(rows)
        estimated = max((sheet.max_row or 0) - header_row, 1)
        stats = state['stats']
        errors = state['errors']
        seen = set()
        last_beat = time.monotonic()
        chunk = []
        row_number = header_row
        TargetImportBatch.objects.filter(pk=batch.pk, attempts=attempt).update(unknown_columns=mapping['unknown'])

        def note(level, number, keyno, message):
            if len(errors) < ERRORS_CAP:
                errors.append({'row': number, 'keyno': keyno, 'level': level, 'message': message})

        for row in rows:
            row_number += 1
            if not row or all(cell is None or (isinstance(cell, str) and not cell.strip()) for cell in row):
                continue
            stats['rows_total'] += 1
            # نبض حتی وقتی ردیف سالم کم است (فایل پرخطا)، تا زمان‌بند دسته‌ی زنده را مرده نپندارد
            if time.monotonic() - last_beat >= HEARTBEAT_SECONDS:
                _heartbeat(batch.pk, attempt, min(99, stats['rows_total'] * 100 // estimated), stats, errors)
                last_beat = time.monotonic()
            if stats['rows_total'] > MAX_ROWS:
                raise ImportFileError(f'فایل بیش از {MAX_ROWS:,} ردیف دارد.')
            try:
                keyno, fields, volumes, warnings = parse_row(row, mapping)
            except ImportRowError as exc:
                stats['rows_error'] += 1
                note('error', row_number, exc.keyno, exc.message)
                continue
            if keyno in seen:
                stats['rows_error'] += 1
                note('error', row_number, keyno, 'این شماره اشتراک در همین فایل تکراری است.')
                continue
            seen.add(keyno)
            for message in warnings:
                stats['warnings_count'] += 1
                note('warning', row_number, keyno, message)
            chunk.append((row_number, keyno, fields, volumes))
            if len(chunk) >= CHUNK_ROWS:
                _write_chunk(batch, attempt, chunk, stats, note)
                chunk = []
                _heartbeat(batch.pk, attempt, min(99, stats['rows_total'] * 100 // estimated), stats, errors)
                last_beat = time.monotonic()
        if chunk:
            _write_chunk(batch, attempt, chunk, stats, note)
        # خطای قرارداد دیگر در نوشتن تکه پیدا می‌شود؛ فهرست به ترتیب ردیف فایل
        return _partial(state)
    finally:
        workbook.close()


def _heartbeat(batch_id, attempt, progress, stats, errors):
    updated = TargetImportBatch.objects.filter(pk=batch_id, attempts=attempt).update(
        progress=progress, heartbeat_at=timezone.now(), errors=errors, **stats)
    if not updated:
        raise _Superseded()


def _write_chunk(batch, attempt, chunk, stats, note):
    """
    یک تراکنش: درج یا به‌روزرسانی مشترکین و مصرف‌های یک تکه. ردیف دسته با همین شماره‌ی تلاش قفل می‌شود؛ پس اجرای
    کهنه‌ای که زمان‌بند جایش را گرفته چیزی نمی‌نویسد و دو اجرا هم‌زمان در یک دسته نمی‌نویسند.
    """
    now = timezone.now()
    keynos = [keyno for _n, keyno, _f, _v in chunk]
    with transaction.atomic():
        if not TargetImportBatch.objects.select_for_update().filter(pk=batch.pk, attempts=attempt).exists():
            raise _Superseded()
        existing = {t.keyno: t for t in TargetSubscriber.objects.filter(company=batch.company, keyno__in=keynos)}
        to_create, to_update, unchanged_ids, accepted = [], [], [], []
        for row_number, keyno, fields, volumes in chunk:
            current = existing.get(keyno)
            if current is not None and current.contract != batch.contract:
                stats['rows_error'] += 1
                note('error', row_number, keyno, 'این اشتراک در فهرست قرارداد «%s» است.'
                     % current.get_contract_display())
                continue
            accepted.append((keyno, volumes))
            if current is None:
                to_create.append(TargetSubscriber(company=batch.company, contract=batch.contract, keyno=keyno,
                                                  first_batch=batch, last_batch=batch,
                                                  **{f: v for f, v in fields.items()}))
                continue
            changed = False
            for field, value in fields.items():
                # خانه‌ی خالی مقدار موجود را پاک نمی‌کند
                if value in (None, ''):
                    continue
                if getattr(current, field) != value:
                    setattr(current, field, value)
                    changed = True
            current.last_batch = batch
            if changed:
                current.updated_at = now
                to_update.append(current)
            else:
                unchanged_ids.append(current.pk)
        if to_create:
            TargetSubscriber.objects.bulk_create(to_create, batch_size=CHUNK_ROWS)
        if to_update:
            TargetSubscriber.objects.bulk_update(to_update, list(TARGET_FIELDS) + ['last_batch', 'updated_at'],
                                                 batch_size=500)
        if unchanged_ids:
            TargetSubscriber.objects.filter(pk__in=unchanged_ids).update(last_batch=batch)
        stats['targets_created'] += len(to_create)
        stats['targets_updated'] += len(to_update)
        stats['targets_unchanged'] += len(unchanged_ids)
        stats['rows_ok'] += len(accepted)

        ids = dict(TargetSubscriber.objects.filter(company=batch.company, keyno__in=[k for k, _v in accepted])
                   .values_list('keyno', 'id'))
        values = [(ids[keyno], year, month, volume) for keyno, volumes in accepted for year, month, volume in volumes]
        if values:
            created, updated = _upsert_consumption(values)
            stats['consumption_created'] += created
            stats['consumption_updated'] += updated
            stats['consumption_unchanged'] += len(values) - created - updated


def _upsert_consumption(values):
    """درج دسته‌ای مصرف با ON CONFLICT؛ فقط مقدار متفاوت بازنویسی می‌شود. (تازه، تغییرکرده)."""
    from psycopg2.extras import execute_values
    table = MonthlyConsumption._meta.db_table
    sql = (f'INSERT INTO {table} (target_id, year, month, volume_m3) VALUES %s '
           f'ON CONFLICT (target_id, year, month) DO UPDATE SET volume_m3 = EXCLUDED.volume_m3 '
           f'WHERE {table}.volume_m3 IS DISTINCT FROM EXCLUDED.volume_m3 '
           f'RETURNING (xmax = 0)')
    with connection.cursor() as cursor:
        result = execute_values(cursor.cursor, sql, values, page_size=5000, fetch=True)
    created = sum(1 for (inserted,) in result if inserted)
    return created, len(result) - created


# ---------------------------------------------------------------- زمان‌بند

def scheduler_step(now, today) -> int:
    """
    گام زمان‌بند هسته: دسته‌ای که رشته‌ی پس‌زمینه‌اش شروع نشده (در صف بیش از ۲ دقیقه) یا مرده (نبض کهنه‌تر از
    STALE_SECONDS) دوباره اجرا می‌شود؛ هر بار حداکثر یک دسته، چون اجرای کامل چند دقیقه طول می‌کشد.
    """
    stale = now - timedelta(seconds=STALE_SECONDS)
    candidate = (TargetImportBatch.objects
                 .filter(Q(status=TargetImportBatch.STATUS_PENDING, created_at__lt=now - timedelta(minutes=2))
                         | Q(status=TargetImportBatch.STATUS_RUNNING, heartbeat_at__lt=stale))
                 .order_by('created_at').values_list('pk', flat=True).first())
    if candidate is None:
        return 0
    return int(run_batch(candidate))
