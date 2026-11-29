import io
import os
import shutil
import tempfile
from pathlib import Path

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings
from PIL import Image

from attachments.management.commands.shrink_media_photos import eligible_fields


def _big_jpeg(path: Path, size=(3000, 2000)):
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.effect_noise(size, 60).convert('RGB')
    img.save(path, format='JPEG', quality=97)
    return path.read_bytes()


class ShrinkMediaPhotosTests(TestCase):
    def setUp(self):
        self.media = Path(tempfile.mkdtemp())
        self.backup = Path(tempfile.mkdtemp()) / 'originals'
        self.addCleanup(shutil.rmtree, self.media, True)
        self.addCleanup(shutil.rmtree, self.backup.parent, True)
        override = override_settings(MEDIA_ROOT=str(self.media))
        override.enable()
        self.addCleanup(override.disable)
        self.user = get_user_model().objects.create_user(username='shrink_u', password='x')
        self.rel = 'avatars/2026/11/photo.jpg'
        self.original = _big_jpeg(self.media / self.rel)
        self.user.avatar.name = self.rel
        self.user.save(update_fields=['avatar'])

    def run_cmd(self, *args):
        out, err = io.StringIO(), io.StringIO()
        call_command('shrink_media_photos', *args, stdout=out, stderr=err)
        return out.getvalue(), err.getvalue()

    def test_dry_run_changes_nothing(self):
        out, _ = self.run_cmd()
        self.assertIn('DRY-RUN', out)
        self.assertIn('would shrink avatars/2026/11/photo.jpg', out)
        self.assertEqual((self.media / self.rel).read_bytes(), self.original)
        self.assertFalse(self.backup.exists())

    def test_apply_needs_backup_dir_outside_media(self):
        with self.assertRaises(CommandError):
            self.run_cmd('--apply')
        with self.assertRaises(CommandError):
            self.run_cmd('--apply', '--backup-dir', str(self.media / 'bk'))
        self.assertEqual((self.media / self.rel).read_bytes(), self.original)

    def test_apply_shrinks_and_keeps_original_copy(self):
        out, _ = self.run_cmd('--apply', '--backup-dir', str(self.backup))
        self.assertIn('APPLIED: 1 photos', out)
        new = (self.media / self.rel).read_bytes()
        self.assertLess(len(new), len(self.original) * 0.9)
        with Image.open(self.media / self.rel) as img:
            self.assertEqual(img.format, 'JPEG')
            self.assertEqual(max(img.size), 1600)
        self.assertEqual((self.backup / self.rel).read_bytes(), self.original)
        self.assertEqual([p.name for p in (self.media / 'avatars/2026/11').iterdir()], ['photo.jpg'])
        self.user.refresh_from_db()
        self.assertEqual(self.user.avatar.name, self.rel)

        # اجرای دوباره چیزی را عوض نمی‌کند و پشتیبان اصل دست‌نخورده می‌ماند
        out, _ = self.run_cmd('--apply', '--backup-dir', str(self.backup))
        self.assertIn('APPLIED: 0 photos', out)
        self.assertEqual((self.media / self.rel).read_bytes(), new)
        self.assertEqual((self.backup / self.rel).read_bytes(), self.original)

    def test_unreadable_photo_is_kept(self):
        (self.media / self.rel).write_bytes(b'\xff\xd8 broken' * 40000)
        broken = (self.media / self.rel).read_bytes()
        out, err = self.run_cmd('--apply', '--backup-dir', str(self.backup))
        self.assertIn('failed=1', out)
        self.assertIn('cannot read', err)
        self.assertEqual((self.media / self.rel).read_bytes(), broken)

    def test_small_photo_and_prefix_filter_skip(self):
        out, _ = self.run_cmd('--prefix', 'petty_cash/')
        self.assertIn('DRY-RUN (nothing changed): 0 photos', out)
        out, _ = self.run_cmd('--min-kb', '100000')
        self.assertIn('small=1', out)

    def test_models_with_size_or_checksum_are_skipped(self):
        picked, skipped = eligible_fields()
        picked_labels = {f'{m._meta.label}.{f.name}' for m, f in picked}
        skipped_labels = {label for label, _ in skipped}
        self.assertIn('attachments.Attachment.file', skipped_labels)
        self.assertIn('communications.MessageAttachment.file', skipped_labels)
        self.assertNotIn('attachments.Attachment.file', picked_labels)
        self.assertIn(f'{get_user_model()._meta.label}.avatar', picked_labels)
