from django.conf import settings
from django.db import models


class IdempotencyRecord(models.Model):
    """
    پاسخ ذخیره‌شدهٔ یک کار تغییر (POST/PUT/PATCH/DELETE) با سرتیتر Idempotency-Key.
    یکتایی روی (کاربر، کلید): کلید کاربر دیگر هرگز به این ردیف نمی‌رسد.
    فقط پاسخ‌های صریح (2xx و 4xx) ذخیره می‌شوند؛ 5xx هیچ ردیفی نمی‌گذارد تا ارسال دوباره واقعاً اجرا شود.
    """
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='+')
    key = models.CharField(max_length=100)
    method = models.CharField(max_length=10)
    path = models.CharField(max_length=500)
    company_id = models.IntegerField(null=True, blank=True)
    body_hash = models.CharField(max_length=64)
    response_status = models.PositiveSmallIntegerField()
    response_body = models.BinaryField(blank=True, default=b'')
    response_content_type = models.CharField(max_length=200, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['user', 'key'], name='idempotency_user_key_uniq'),
        ]
        verbose_name = 'کلید یکتایی درخواست'
        verbose_name_plural = 'کلیدهای یکتایی درخواست'

    def __str__(self):
        return f'{self.user_id}:{self.key} {self.method} {self.path} → {self.response_status}'
