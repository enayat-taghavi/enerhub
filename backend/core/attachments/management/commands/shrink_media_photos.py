"""کوچک کردن عکس‌های JPEG قدیمیِ ذخیره‌شده در media (بدون تغییر نام، مسیر یا ردیف پایگاه داده).

پیش‌فرض فقط گزارش است (dry-run). با `--apply` هر عکس:
۱. اول دست‌نخورده در `--backup-dir` (بیرون از MEDIA_ROOT) کپی و اندازه‌اش بررسی می‌شود؛
۲. با بلندترین ضلع `--max-side` و کیفیت `--quality` دوباره JPEG ساخته می‌شود (چرخش EXIF اعمال، پروفایل رنگ نگه داشته)؛
۳. فقط اگر دست‌کم ۱۰٪ کوچک‌تر شد، با جایگزینی اتمی (فایل موقت + os.replace) جای قبلی می‌نشیند.

مدل‌هایی که حجم یا چکیدهٔ فایل را در پایگاه داده نگه می‌دارند (sha256/checksum/size/file_size)
کنار گذاشته می‌شوند تا آن اطلاعات نادرست نشود. هر خطا فقط همان فایل را رد می‌کند و اصل فایل می‌ماند.
"""
import os
import shutil
import tempfile
from pathlib import Path

from django.apps import apps
from django.conf import settings
from django.core.files.storage import FileSystemStorage
from django.core.management.base import BaseCommand, CommandError
from django.db import models

JPEG_EXTENSIONS = ('.jpg', '.jpeg')
METADATA_FIELDS = {'sha256', 'checksum', 'size', 'file_size'}
MIN_SAVING = 0.10


def _is_inside(child: Path, parent: Path) -> bool:
    try:
        child.relative_to(parent)
        return True
    except ValueError:
        return False


def eligible_fields():
    """(model, field) هایی که فایل نگه می‌دارند و فرادادهٔ حجم/چکیده ندارند؛ بقیه با دلیل."""
    picked, skipped = [], []
    for model in apps.get_models():
        file_fields = [f for f in model._meta.get_fields() if isinstance(f, models.FileField)]
        if not file_fields:
            continue
        names = {f.name for f in model._meta.get_fields()}
        meta = sorted(names & METADATA_FIELDS)
        for field in file_fields:
            label = f'{model._meta.label}.{field.name}'
            if meta:
                skipped.append((label, 'stores ' + ','.join(meta)))
            elif not isinstance(field.storage, FileSystemStorage):
                skipped.append((label, 'not local storage'))
            else:
                picked.append((model, field))
    return picked, skipped


def shrink_jpeg(src: Path, max_side: int, quality: int) -> bytes:
    from PIL import Image, ImageOps

    with Image.open(src) as img:
        if img.format not in ('JPEG', 'MPO'):
            raise ValueError(f'not a JPEG ({img.format})')
        icc = img.info.get('icc_profile')
        img = ImageOps.exif_transpose(img)
        if img.mode != 'RGB':
            img = img.convert('RGB')
        img.thumbnail((max_side, max_side), Image.LANCZOS)
        out = tempfile.SpooledTemporaryFile(max_size=32 * 1024 * 1024)
        kwargs = {'format': 'JPEG', 'quality': quality, 'optimize': True, 'progressive': True}
        if icc:
            kwargs['icc_profile'] = icc
        img.save(out, **kwargs)
        out.seek(0)
        return out.read()


class Command(BaseCommand):
    help = 'Shrink stored JPEG photos in place (dry-run unless --apply; originals copied to --backup-dir first).'

    def add_arguments(self, parser):
        parser.add_argument('--apply', action='store_true', help='Actually replace files (default: report only).')
        parser.add_argument('--backup-dir', help='Folder outside MEDIA_ROOT for the untouched originals (required with --apply).')
        parser.add_argument('--max-side', type=int, default=1600)
        parser.add_argument('--quality', type=int, default=85)
        parser.add_argument('--min-kb', type=int, default=200, help='Skip files smaller than this.')
        parser.add_argument('--prefix', action='append', default=[], help='Only file names starting with this (repeatable), e.g. petty_cash/.')
        parser.add_argument('--limit', type=int, default=0, help='Stop after this many replaced files (0 = no limit).')

    def handle(self, *args, **opts):
        apply = opts['apply']
        if not (320 <= opts['max_side'] <= 8000) or not (50 <= opts['quality'] <= 95):
            raise CommandError('--max-side must be 320..8000 and --quality 50..95.')
        media_root = Path(settings.MEDIA_ROOT).resolve()
        backup_root = None
        if apply:
            if not opts['backup_dir']:
                raise CommandError('--apply needs --backup-dir (a folder outside MEDIA_ROOT).')
            backup_root = Path(opts['backup_dir']).resolve()
            if _is_inside(backup_root, media_root) or _is_inside(media_root, backup_root):
                raise CommandError('--backup-dir must be outside MEDIA_ROOT.')
            backup_root.mkdir(parents=True, exist_ok=True)

        picked, skipped = eligible_fields()
        for label, why in skipped:
            self.stdout.write(f'skip field {label}: {why}')

        names = {}
        for model, field in picked:
            for name in model._default_manager.exclude(**{field.name: ''}).exclude(**{f'{field.name}__isnull': True}) \
                    .values_list(field.name, flat=True).distinct():
                if name and name.lower().endswith(JPEG_EXTENSIONS) and \
                        (not opts['prefix'] or any(name.startswith(p) for p in opts['prefix'])):
                    names.setdefault(name, field.storage)

        stats = {'seen': 0, 'small': 0, 'missing': 0, 'no_gain': 0, 'failed': 0, 'done': 0}
        before = after = 0
        min_bytes = opts['min_kb'] * 1024
        for name in sorted(names):
            if opts['limit'] and stats['done'] >= opts['limit']:
                break
            stats['seen'] += 1
            try:
                path = Path(names[name].path(name)).resolve()
            except Exception:
                stats['failed'] += 1
                self.stderr.write(f'bad path: {name}')
                continue
            if not _is_inside(path, media_root) or path.is_symlink() or not path.is_file():
                stats['missing'] += 1
                continue
            size = path.stat().st_size
            if size < min_bytes:
                stats['small'] += 1
                continue
            try:
                data = shrink_jpeg(path, opts['max_side'], opts['quality'])
            except Exception as exc:  # فایل خراب یا غیر JPEG: دست‌نخورده می‌ماند
                stats['failed'] += 1
                self.stderr.write(f'cannot read {name}: {exc}')
                continue
            if len(data) > size * (1 - MIN_SAVING):
                stats['no_gain'] += 1
                continue
            if apply:
                try:
                    self._replace(path, media_root, backup_root, data)
                except Exception as exc:
                    stats['failed'] += 1
                    self.stderr.write(f'kept original {name}: {exc}')
                    continue
            stats['done'] += 1
            before += size
            after += len(data)
            self.stdout.write(f'{"shrunk" if apply else "would shrink"} {name}: {size // 1024}KB -> {len(data) // 1024}KB')

        mode = 'APPLIED' if apply else 'DRY-RUN (nothing changed)'
        self.stdout.write(
            f'{mode}: {stats["done"]} photos {before / 1048576:.1f}MB -> {after / 1048576:.1f}MB '
            f'(saved {(before - after) / 1048576:.1f}MB); seen={stats["seen"]} small={stats["small"]} '
            f'missing={stats["missing"]} no_gain={stats["no_gain"]} failed={stats["failed"]}')
        if apply and stats['done']:
            self.stdout.write(f'Originals kept in {backup_root}')

    @staticmethod
    def _replace(path: Path, media_root: Path, backup_root: Path, data: bytes):
        original_size = path.stat().st_size
        backup = backup_root / path.relative_to(media_root)
        backup.parent.mkdir(parents=True, exist_ok=True)
        if backup.exists():
            # نسخهٔ پشتیبان از اجرای قبلی هست؛ فقط اگر همان اصل فایل است ادامه بده (هرگز رونویسی نمی‌شود)
            if backup.stat().st_size != original_size:
                raise RuntimeError(f'backup {backup} differs from the current file')
        else:
            shutil.copy2(path, backup)
            if backup.stat().st_size != original_size:
                backup.unlink(missing_ok=True)
                raise RuntimeError('backup copy size mismatch')
        st = path.stat()
        fd, tmp = tempfile.mkstemp(dir=path.parent, prefix='.shrink-', suffix='.tmp')
        try:
            with os.fdopen(fd, 'wb') as fh:
                fh.write(data)
                fh.flush()
                os.fsync(fh.fileno())
            os.chmod(tmp, st.st_mode & 0o777)
            if hasattr(os, 'chown'):  # اجرا با root نباید مالک فایل را عوض کند
                try:
                    os.chown(tmp, st.st_uid, st.st_gid)
                except PermissionError:
                    pass
            os.utime(tmp, (st.st_atime, st.st_mtime))
            os.replace(tmp, path)
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise
