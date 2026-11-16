from django.db import models
from django.utils import timezone


class SyncChange(models.Model):
    """
    یک تغییر سند در دفتر تغییرها. فقط شناسه دارد، نه دادهٔ سند (بند ۳.۹)؛ خروجی sync/pull همیشه از همان
    فیلتر دسترسی صفحه‌ها ساخته می‌شود. شناسهٔ افزایشی `id` همان شمارهٔ `seq` کلاینت است.
    شناسه‌ها عددی‌اند (نه کلید خارجی) تا هسته به مدل ماژول‌ها وابسته نشود و حذف سند ردیف دفتر را نبرد.
    """
    ACTION_UPSERT = 'upsert'
    ACTION_DELETE = 'delete'
    # دو رویداد زیر به یک کاربر (owner_id) تعلق دارند، نه به یک سند
    ACTION_ACCESS_REVOKED = 'access_revoked'   # پیوند کاربر با شرکت برداشته شد
    ACTION_ACCESS_CHANGED = 'access_changed'   # انتساب بخش/پروژهٔ کاربر عوض شد؛ کلاینت بار اول را دوباره می‌گیرد
    ACTION_CHOICES = (
        (ACTION_UPSERT, 'ساخت یا تغییر'),
        (ACTION_DELETE, 'حذف'),
        (ACTION_ACCESS_REVOKED, 'لغو دسترسی'),
        (ACTION_ACCESS_CHANGED, 'تغییر دسترسی'),
    )
    USER_ACTIONS = (ACTION_ACCESS_REVOKED, ACTION_ACCESS_CHANGED)

    id = models.BigAutoField(primary_key=True)
    company_id = models.IntegerField()
    doc_type = models.CharField(max_length=50)
    doc_id = models.BigIntegerField(null=True, blank=True)
    action = models.CharField(max_length=20, choices=ACTION_CHOICES)
    section_id = models.IntegerField(null=True, blank=True)
    owner_id = models.IntegerField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        indexes = [
            models.Index(fields=['company_id', 'id'], name='synclog_company_seq_idx'),
            models.Index(fields=['owner_id', 'id'], name='synclog_owner_seq_idx'),
        ]
        verbose_name = 'تغییر سند'
        verbose_name_plural = 'دفتر تغییرها'

    def __str__(self):
        return f'#{self.id} {self.company_id}:{self.doc_type}/{self.doc_id} {self.action}'
