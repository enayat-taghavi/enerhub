"""
مدل‌های بخش «سامانه‌های خارجی» (طرح استعلام بانکی جیبیت، بخش ۶).

- IntegrationConfig: یک ردیف تنظیمات برای هر سامانه (در اولین خواندن ساخته می‌شود، نه در مهاجرت).
- BankInquiryResult: حافظهٔ جواب‌های موفق استعلام بانکی، مشترک بین شرکت‌ها.
- IntegrationCall: سابقهٔ هر تماس و هزینهٔ تعرفه‌ای، مال هر شرکت.
"""
from django.conf import settings
from django.db import models
from django.utils import timezone


class IntegrationConfig(models.Model):
    code = models.CharField(max_length=40, unique=True)
    enabled = models.BooleanField(default=False)
    base = models.CharField(max_length=20, default='ir')
    bases = models.JSONField(default=dict, blank=True)
    fake_mode = models.BooleanField(default=False)
    daily_cap = models.PositiveIntegerField(default=200)
    user_daily_cap = models.PositiveIntegerField(default=50)
    # کلیدها رمزشده (crypto.encrypt_json)؛ هرگز در جواب API یا لاگ نمی‌آیند
    secrets = models.TextField(blank=True, default='')
    last_test_at = models.DateTimeField(null=True, blank=True)
    last_test_ok = models.BooleanField(null=True, blank=True)
    last_test_message = models.CharField(max_length=300, blank=True, default='')
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='+',
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'تنظیمات سامانهٔ خارجی'
        verbose_name_plural = 'تنظیمات سامانه‌های خارجی'

    def __str__(self):
        return self.code


class BankInquiryResult(models.Model):
    KIND_CHOICES = (
        ('iban', 'شبا'),
        ('card', 'کارت'),
        ('iban_national', 'تطبیق شبا و کد ملی'),
    )
    SOURCE_CHOICES = (
        ('jibit', 'جیبیت'),
        ('derived', 'به‌دست‌آمده'),
        ('fake', 'آزمایشی'),
    )

    kind = models.CharField(max_length=20, choices=KIND_CHOICES)
    value = models.CharField(max_length=80)
    bank_code = models.CharField(max_length=3, blank=True, default='')
    bank_identifier = models.CharField(max_length=40, blank=True, default='')
    card_type = models.CharField(max_length=30, blank=True, default='')
    owner_names = models.JSONField(default=list, blank=True)
    card_owner_name = models.CharField(max_length=200, blank=True, default='')
    account_number = models.CharField(max_length=40, blank=True, default='')
    iban = models.CharField(max_length=34, blank=True, default='')
    account_status = models.CharField(max_length=40, blank=True, default='')
    matched = models.BooleanField(null=True, blank=True)
    source = models.CharField(max_length=10, choices=SOURCE_CHOICES, default='jibit')
    raw = models.JSONField(default=dict, blank=True)
    first_at = models.DateTimeField(auto_now_add=True)
    last_at = models.DateTimeField(default=timezone.now)
    last_track_id = models.CharField(max_length=50, blank=True, default='')

    class Meta:
        verbose_name = 'جواب استعلام بانکی'
        verbose_name_plural = 'جواب‌های استعلام بانکی'
        constraints = [
            models.UniqueConstraint(fields=['kind', 'value'], name='integrations_bankinquiry_kind_value_uniq'),
        ]

    def __str__(self):
        return f'{self.kind}:{self.value}'


class IntegrationCall(models.Model):
    OUTCOME_CHOICES = (
        ('success', 'موفق'),
        ('cached', 'از حافظه'),
        ('not_found', 'پیدا نشد'),
        ('error', 'خطا'),
        ('timeout', 'نامعلوم (مهلت تمام شد)'),
        ('fake', 'آزمایشی'),
        ('limit', 'سقف پر شد'),
    )
    ORIGIN_CHOICES = (
        ('form', 'فرم'),
        ('batch', 'دستهٔ پرداخت'),
        ('tool', 'ابزار'),
        ('admin', 'مدیر'),
    )

    provider = models.CharField(max_length=40)
    company = models.ForeignKey(
        'companies.Company', on_delete=models.SET_NULL, null=True, blank=True, related_name='+',
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='+',
    )
    kind = models.CharField(max_length=30)
    value = models.CharField(max_length=80, blank=True, default='')
    result = models.ForeignKey(
        BankInquiryResult, on_delete=models.SET_NULL, null=True, blank=True, related_name='calls',
    )
    outcome = models.CharField(max_length=20, choices=OUTCOME_CHOICES)
    error_code = models.CharField(max_length=60, blank=True, default='')
    charged = models.BooleanField(default=False)
    price_rials = models.IntegerField(null=True, blank=True)
    track_id = models.CharField(max_length=50, blank=True, default='')
    duration_ms = models.IntegerField(null=True, blank=True)
    origin = models.CharField(max_length=20, choices=ORIGIN_CHOICES, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        verbose_name = 'تماس با سامانهٔ خارجی'
        verbose_name_plural = 'تماس‌های سامانه‌های خارجی'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['provider', 'company', 'created_at'], name='integ_call_prov_comp_idx'),
            models.Index(fields=['provider', 'user', 'created_at'], name='integ_call_prov_user_idx'),
        ]

    def __str__(self):
        return f'{self.provider}:{self.kind}:{self.outcome}'
