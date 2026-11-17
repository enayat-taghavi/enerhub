"""
خروجی اکسل فهرست مشترکین هدف در پس‌زمینه (مرحله‌ی د۴).

- چرا پس‌زمینه: نوشتن قالب استاندارد هسته (write_standard_sheet_stream) حدود یک میلی‌ثانیه برای هر ردیف طول
  می‌کشد؛ ۱۵۰ هزار ردیف بیش از سقف ۱۰۰ ثانیه‌ی کلادفلر است. پس همه‌ی خروجی‌ها کار پس‌زمینه‌اند و صفحه پیشرفت را
  می‌پرسد و فایل آماده را دانلود می‌کند.
- فایل در پوشه‌ی خصوصی بیرون از MEDIA_ROOT (export_root()، زیرپوشه‌ی شرکت) نوشته می‌شود؛ اول با نام موقت و پس از
  پایان با جابه‌جایی اتمی. فایل فقط رونوشت داده است و گام زمان‌بند آن را پس از ENERGY_EXPORT_KEEP_HOURS پاک می‌کند.
- کار مرده (نبض کهنه یا شروع‌نشده) «ناموفق» می‌شود و کاربر دوباره خروجی می‌گیرد؛ داده‌ای از دست نمی‌رود.
"""
import logging
import os
import threading
import time
import uuid
from datetime import date, timedelta
from pathlib import Path

import jdatetime
import openpyxl
from django.core.exceptions import ImproperlyConfigured
from django.db import IntegrityError, connection, transaction
from django.db.models import Q
from django.utils import timezone

from common.excel_utils import write_standard_sheet_stream

from . import conf, target_queries
from .models import CONTRACT_CHOICES, TargetExportJob, TargetSubscriber
from .targets import import_root, private_root

log = logging.getLogger(__name__)

PROGRESS_EVERY = 1000
HEARTBEAT_SECONDS = 30
STALE_SECONDS = 5 * 60
PENDING_GRACE = timedelta(minutes=2)

# ستون‌های خروجی: (برچسب فارسی، کلید، نوع) با قالب استاندارد هسته (ردیف برچسب و ردیف کلید)
EXPORT_COLUMNS = (
    ('شماره اشتراک', 'keyno', 'text'), ('نام', 'name', 'right'), ('قرارداد', 'contract', 'text'),
    ('وضعیت ثبت', 'registration', 'text'), ('موبایل', 'mobile', 'text'), ('روستا', 'village', 'right'),
    ('فرکانس', 'read_frequency', 'text'), ('نشانی', 'address', 'right'), ('نوع مصرف', 'usage_type', 'right'),
    ('کد نوع مصرف', 'usage_code', 'num'), ('تعداد واحد', 'unit_count', 'num'), ('ظرفیت', 'meter_capacity', 'num'),
    ('حداکثر مصرف ساعتی', 'max_hourly', 'num'), ('نوع فعالیت', 'activity_type', 'right'),
    ('زیربنا', 'floor_area', 'num'), ('شهری/روستایی', 'area_kind', 'text'), ('سازمان حمایتی', 'support_org', 'right'),
    ('وضعیت', 'gas_status', 'num'), ('شناسه قبض', 'bill_id', 'text'), ('کد ناحیه', 'region_code', 'num'),
    ('ناحیه', 'region_name', 'right'), ('حوزه', 'zone', 'num'), ('تاریخ شروع مصرف', 'consumption_start', 'text'),
    ('تاریخ آخرین قرائت', 'last_reading', 'text'),
)


class ExportInProgress(Exception):
    pass


def _nested(a: Path, b: Path) -> bool:
    return a == b or a in b.parents or b in a.parents


def export_root() -> Path:
    """پوشه‌ی خروجی‌ها؛ نه زیر MEDIA_ROOT و نه هم‌پوشان با پوشه‌ی فایل‌های ورود، چون پاک‌سازی در آن کار می‌کند."""
    root = private_root('ENERGY_EXPORT_DIR', 'energy_exports')
    if _nested(root.resolve(), import_root().resolve()):
        raise ImproperlyConfigured('ENERGY_EXPORT_DIR must not overlap ENERGY_IMPORT_DIR.')
    return root


def file_of(job) -> Path | None:
    """مسیر فایل یک کار، فقط اگر درون پوشه‌ی خروجی و xlsx باشد"""
    if not job.file_path:
        return None
    root = export_root().resolve()
    path = (root / job.file_path).resolve()
    if root not in path.parents or path.suffix != '.xlsx':
        return None
    return path


def _jalali(value):
    return jdatetime.date.fromgregorian(date=value).strftime('%Y/%m/%d') if isinstance(value, date) else ''


def export_rows(qs):
    contracts = dict(CONTRACT_CHOICES)
    registrations = dict(target_queries.REGISTRATION_CHOICES)
    areas = dict(TargetSubscriber.AREA_CHOICES)
    keys = [key for _label, key, _kind in EXPORT_COLUMNS]
    for row in qs.values(*keys).iterator(chunk_size=2000):
        row['contract'] = contracts.get(row['contract'], row['contract'])
        row['registration'] = registrations.get(row['registration'], row['registration'])
        row['area_kind'] = areas.get(row['area_kind'], row['area_kind'])
        row['consumption_start'] = _jalali(row['consumption_start'])
        row['last_reading'] = _jalali(row['last_reading'])
        yield [row[key] if row[key] is not None else '' for key in keys]


def create_job(company, user, params):
    """
    فیلترها را می‌سنجد (FilterError) و کار در صف می‌سازد؛ (کار، فیلترهای پذیرفته‌شده برای ممیزی).
    هر کاربر در هر شرکت حداکثر یک خروجی در جریان دارد (ExportInProgress).
    """
    qs, applied = target_queries.filtered_targets(company, params)
    if TargetExportJob.objects.filter(company=company, created_by=user,
                                      status__in=TargetExportJob.ACTIVE_STATUSES).exists():
        raise ExportInProgress()
    raw = {key: str(params.get(key)).strip()[:target_queries.SEARCH_MAX]
           for key in target_queries.FILTER_KEYS if str(params.get(key) or '').strip()}
    try:
        # قید energy_one_active_export دو درخواست هم‌زمان را هم می‌گیرد
        with transaction.atomic():
            job = TargetExportJob.objects.create(company=company, created_by=user, filters=raw,
                                                 total_rows=qs.count())
    except IntegrityError as exc:
        raise ExportInProgress() from exc
    return job, applied


def start_in_background(job_id):
    def _spawn():
        threading.Thread(target=_thread_main, args=(job_id,), daemon=True, name=f'energy-export-{job_id}').start()
    transaction.on_commit(_spawn)


def _thread_main(job_id):
    try:
        run_job(job_id)
    finally:
        connection.close()


class _Stopped(Exception):
    """کار دیگر در حال اجرا نیست (زمان‌بند آن را مرده دانسته است)."""


def _beat(job_id, written, total):
    progress = min(99, written * 100 // total) if total else 99
    if not TargetExportJob.objects.filter(pk=job_id, status=TargetExportJob.STATUS_RUNNING).update(
            rows_written=written, progress=progress, heartbeat_at=timezone.now()):
        raise _Stopped()


def run_job(job_id) -> bool:
    """ساخت فایل یک کار در صف. True اگر این اجرا آن را تمام کرد."""
    now = timezone.now()
    if not TargetExportJob.objects.filter(pk=job_id, status=TargetExportJob.STATUS_PENDING).update(
            status=TargetExportJob.STATUS_RUNNING, heartbeat_at=now):
        return False
    job = TargetExportJob.objects.select_related('company').get(pk=job_id)
    folder = export_root() / str(int(job.company_id))
    folder.mkdir(parents=True, exist_ok=True)
    name = f'{uuid.uuid4().hex}.xlsx'
    tmp = folder / f'.{name}.part'
    written = 0
    try:
        qs, _applied = target_queries.filtered_targets(job.company, job.filters)

        def rows():
            nonlocal written
            last = time.monotonic()
            for row in export_rows(qs):
                yield row
                written += 1
                # نبض هر ۱۰۰۰ ردیف یا هر ۳۰ ثانیه، تا زمان‌بند کار زنده را مرده نپندارد
                if written % PROGRESS_EVERY == 0 or time.monotonic() - last >= HEARTBEAT_SECONDS:
                    _beat(job_id, written, job.total_rows)
                    last = time.monotonic()

        workbook = openpyxl.Workbook(write_only=True)
        sheet = workbook.create_sheet(title='targets')
        write_standard_sheet_stream(sheet, EXPORT_COLUMNS, rows())
        _beat(job_id, written, job.total_rows)
        workbook.save(tmp)
        final = folder / name
        os.replace(tmp, final)
    except _Stopped:
        tmp.unlink(missing_ok=True)
        return False
    except Exception:  # noqa: BLE001 — خطای پیش‌بینی‌نشده کار را می‌بندد؛ کاربر دوباره خروجی می‌گیرد
        log.exception('energy target export %s failed', job_id)
        tmp.unlink(missing_ok=True)
        TargetExportJob.objects.filter(pk=job_id, status=TargetExportJob.STATUS_RUNNING).update(
            status=TargetExportJob.STATUS_FAILED, error_message='ساخت فایل خروجی انجام نشد؛ دوباره تلاش کنید.',
            finished_at=timezone.now())
        return True
    updated = TargetExportJob.objects.filter(pk=job_id, status=TargetExportJob.STATUS_RUNNING).update(
        status=TargetExportJob.STATUS_DONE, progress=100, rows_written=written,
        file_path=final.relative_to(export_root()).as_posix(), file_size=final.stat().st_size,
        heartbeat_at=timezone.now(), finished_at=timezone.now())
    if not updated:
        final.unlink(missing_ok=True)
        return False
    return True


def scheduler_step(now, today) -> int:
    """
    گام زمان‌بند هسته: کار مرده (در صف بیش از ۲ دقیقه یا نبض کهنه‌تر از STALE_SECONDS) «ناموفق» می‌شود؛ فایل
    خروجی کهنه‌تر از ENERGY_EXPORT_KEEP_HOURS پاک می‌شود (فقط رونوشت داده است، ردیف کار می‌ماند).
    """
    dead = TargetExportJob.objects.filter(
        Q(status=TargetExportJob.STATUS_PENDING, created_at__lt=now - PENDING_GRACE)
        | Q(status=TargetExportJob.STATUS_RUNNING, heartbeat_at__lt=now - timedelta(seconds=STALE_SECONDS)))
    changed = dead.update(status=TargetExportJob.STATUS_FAILED, finished_at=now,
                          error_message='ساخت فایل متوقف شد؛ دوباره خروجی بگیرید.')
    keep = timedelta(hours=int(conf.get('ENERGY_EXPORT_KEEP_HOURS')))
    for job in TargetExportJob.objects.filter(status=TargetExportJob.STATUS_DONE, file_removed_at=None,
                                              finished_at__lt=now - keep).exclude(file_path=''):
        path = file_of(job)
        try:
            if path is not None:
                path.unlink(missing_ok=True)
        except OSError:
            # مثلاً فایلی که هنوز دانلود می‌شود (ویندوز)؛ دور بعد دوباره
            log.warning('energy export file %s not removed yet', job.pk, exc_info=True)
            continue
        TargetExportJob.objects.filter(pk=job.pk).update(file_removed_at=now)
        changed += 1
    # نیمه‌کاره‌ی کاری که پروسه‌اش وسط نوشتن مرده است (فقط .<uuid>.xlsx.part در زیرپوشه‌ی شرکت)
    root = export_root()
    if root.is_dir():
        cutoff = (now - timedelta(seconds=STALE_SECONDS)).timestamp()
        for part in root.glob('*/.*.xlsx.part'):
            try:
                if part.stat().st_mtime < cutoff:
                    part.unlink(missing_ok=True)
            except OSError:
                continue
    return changed
