from django.apps import AppConfig


class IdempotencyConfig(AppConfig):
    """کلید یکتایی سراسری (طرح حسابداری آفلاین‌محور، بند ۳.۳): هر کار با Idempotency-Key فقط یک بار انجام می‌شود."""
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'idempotency'
    verbose_name = 'کلید یکتایی درخواست‌ها'
