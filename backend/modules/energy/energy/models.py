from django.conf import settings
from django.db import models
from django.db.models import Q

# تعریف مدل‌های داده‌ای ماژول بهینه‌سازی مصرف گاز در اینجا قرار می‌گیرد.
# توجه: بر اساس قواعد ماژولار، مدل‌های ماژول فقط به مدل‌های هسته (مانند accounts و companies)
# ارتباط Foreign Key برقرار می‌کنند و هرگز به مدل‌های ماژول‌های دیگر وابستگی مستقیم ندارند.
# حذف شرکت با این داده‌ها مسدود است (PROTECT و company_delete_blockers در apps.py)؛ هیچ داده‌ای آبشاری پاک نمی‌شود.


class KarvarAccount(models.Model):
    """
    حساب وب‌سرویس کاروران هر شرکت. رمز با همان رمزنگاری اتصال گوگل‌درایو هسته ذخیره می‌شود و هرگز به مرورگر
    برنمی‌گردد؛ توکن کاروران فقط در حافظه‌ی پروسه است (karvar/client.py).
    """
    company = models.OneToOneField('companies.Company', on_delete=models.PROTECT, related_name='karvar_account')
    username = models.CharField(max_length=150)
    password_encrypted = models.TextField(blank=True, null=True)
    is_active = models.BooleanField(default=True)
    last_check_at = models.DateTimeField(null=True, blank=True)
    last_check_ok = models.BooleanField(null=True, blank=True)
    last_error_code = models.CharField(max_length=40, blank=True, default='')
    last_synced_at = models.DateTimeField(null=True, blank=True)
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name='+')
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'حساب کاروران'
        verbose_name_plural = 'حساب‌های کاروران'


class Subscription(models.Model):
    """اشتراک گاز ثبت‌شده‌ی یک شرکت با مشخصاتی که کاروران از سامانه‌ی شرکت گاز برگردانده است."""
    company = models.ForeignKey('companies.Company', on_delete=models.PROTECT, related_name='energy_subscriptions')
    keyno = models.CharField(max_length=20)
    province_code = models.PositiveSmallIntegerField(null=True, blank=True)
    name = models.CharField(max_length=200, blank=True, default='')
    city_name = models.CharField(max_length=100, blank=True, default='')
    address = models.TextField(blank=True, default='')
    usage_type = models.CharField(max_length=20, blank=True, default='')
    mobile = models.CharField(max_length=11, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'اشتراک گاز'
        verbose_name_plural = 'اشتراک‌های گاز'
        constraints = [
            models.UniqueConstraint(fields=['company', 'keyno'], name='energy_subscription_company_keyno'),
        ]

    def __str__(self):
        return self.keyno


class EnrollmentRequest(models.Model):
    """
    درخواست ثبت یک اشتراک در کاروران (چهار وضعیت بند ۶ راهنما). هر اشتراک در هر لحظه حداکثر یک درخواست
    در انتظار دارد. کد تأیید هرگز ذخیره نمی‌شود.
    """
    STATUS_PENDING = 'pending'
    STATUS_VERIFIED = 'verified'
    STATUS_EXPIRED = 'expired'
    STATUS_VOIDED = 'voided'
    STATUS_CHOICES = (
        (STATUS_PENDING, 'در انتظار تأیید'),
        (STATUS_VERIFIED, 'تأییدشده'),
        (STATUS_EXPIRED, 'منقضی'),
        (STATUS_VOIDED, 'باطل‌شده'),
    )
    CHANNEL_CHOICES = (
        ('staff', 'کارمند'),
        ('subscriber', 'مشترک'),
    )

    company = models.ForeignKey('companies.Company', on_delete=models.PROTECT, related_name='energy_requests')
    subscription = models.ForeignKey(Subscription, on_delete=models.PROTECT, related_name='requests')
    status = models.CharField(max_length=10, choices=STATUS_CHOICES, default=STATUS_PENDING, db_index=True)
    channel = models.CharField(max_length=12, choices=CHANNEL_CHOICES, default='staff')
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name='+')
    mobile = models.CharField(max_length=11, blank=True, default='')
    requested_at = models.DateTimeField()
    expires_at = models.DateTimeField()
    verified_at = models.DateTimeField(null=True, blank=True)
    remaining_attempts = models.PositiveSmallIntegerField(default=5)
    resend_count = models.PositiveSmallIntegerField(default=0)
    last_sent_at = models.DateTimeField()
    last_error_code = models.CharField(max_length=40, blank=True, default='')
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'درخواست ثبت اشتراک'
        verbose_name_plural = 'درخواست‌های ثبت اشتراک'
        ordering = ('-requested_at', '-id')
        indexes = [models.Index(fields=['company', 'status', '-requested_at'], name='energy_req_company_status')]
        constraints = [
            models.UniqueConstraint(fields=['subscription'], condition=Q(status='pending'),
                                    name='energy_one_pending_request'),
        ]


class KarvarCallLog(models.Model):
    """ثبت تماس‌های کاروران بدون داده‌ی محرمانه: نه رمز، نه توکن، نه کد تأیید، نه موبایل."""
    company = models.ForeignKey('companies.Company', on_delete=models.SET_NULL, null=True, blank=True,
                                related_name='+')
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                             related_name='+')
    method = models.CharField(max_length=20)
    keyno = models.CharField(max_length=20, blank=True, default='')
    ok = models.BooleanField(default=False)
    http_status = models.PositiveSmallIntegerField(default=0)
    error_code = models.CharField(max_length=40, blank=True, default='')
    duration_ms = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        verbose_name = 'تماس کاروران'
        verbose_name_plural = 'تماس‌های کاروران'


class KarvarSimRequest(models.Model):
    """
    وضعیت درخواست‌های شبیه‌ساز کاروران (karvar/simulator.py). فقط شبیه‌ساز از آن استفاده می‌کند؛
    روی سرور اصلی (KARVAR_BACKEND=real) خالی می‌ماند. کد تأیید در آن ذخیره نمی‌شود.
    """
    STATUS_CHOICES = (
        ('pending', 'در انتظار تأیید'),
        ('verified', 'تأییدشده'),
        ('voided', 'باطل‌شده'),
    )

    karvar_username = models.CharField(max_length=150)
    keyno = models.CharField(max_length=20, db_index=True)
    mobile = models.CharField(max_length=11)
    status = models.CharField(max_length=10, choices=STATUS_CHOICES, default='pending')
    failed_attempts = models.PositiveSmallIntegerField(default=0)
    sms_count = models.PositiveSmallIntegerField(default=0)
    last_sms_at = models.DateTimeField()
    requested_at = models.DateTimeField()
    accepted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = 'درخواست شبیه‌ساز کاروران'
        verbose_name_plural = 'درخواست‌های شبیه‌ساز کاروران'
