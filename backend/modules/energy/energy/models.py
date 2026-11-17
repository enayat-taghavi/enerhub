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


CONTRACT_CHOICES = (
    ('residential', 'طرح بهینه‌سازی ۱۵۰ هزار مشترک'),
    ('greenhouse', 'گلخانه و صنایع کوچک'),
)


class TargetImportBatch(models.Model):
    """
    یک بار ورود فایل اکسل فهرست مشترکین هدف شرکت گاز (مرحله‌ی د۲). فایل اصلی در پوشه‌ی خصوصی بیرون از media می‌ماند (targets.import_root).
    در هر شرکت حداکثر یک دسته‌ی در صف یا در حال پردازش وجود دارد (قید energy_one_active_import).
    """
    STATUS_PENDING = 'pending'
    STATUS_RUNNING = 'running'
    STATUS_DONE = 'done'
    STATUS_FAILED = 'failed'
    STATUS_CHOICES = (
        (STATUS_PENDING, 'در صف'),
        (STATUS_RUNNING, 'در حال پردازش'),
        (STATUS_DONE, 'انجام شد'),
        (STATUS_FAILED, 'ناموفق'),
    )
    ACTIVE_STATUSES = (STATUS_PENDING, STATUS_RUNNING)

    company = models.ForeignKey('companies.Company', on_delete=models.PROTECT, related_name='energy_target_imports')
    contract = models.CharField(max_length=20, choices=CONTRACT_CHOICES)
    file_name = models.CharField(max_length=255)
    file_path = models.CharField(max_length=500)
    file_size = models.PositiveBigIntegerField(default=0)
    file_sha256 = models.CharField(max_length=64, db_index=True)
    status = models.CharField(max_length=10, choices=STATUS_CHOICES, default=STATUS_PENDING)
    attempts = models.PositiveSmallIntegerField(default=0)
    progress = models.PositiveSmallIntegerField(default=0)
    heartbeat_at = models.DateTimeField(null=True, blank=True)
    rows_total = models.PositiveIntegerField(default=0)
    rows_ok = models.PositiveIntegerField(default=0)
    rows_error = models.PositiveIntegerField(default=0)
    warnings_count = models.PositiveIntegerField(default=0)
    targets_created = models.PositiveIntegerField(default=0)
    targets_updated = models.PositiveIntegerField(default=0)
    targets_unchanged = models.PositiveIntegerField(default=0)
    consumption_created = models.PositiveIntegerField(default=0)
    consumption_updated = models.PositiveIntegerField(default=0)
    consumption_unchanged = models.PositiveIntegerField(default=0)
    # ستون‌های شناخته‌نشده‌ی سرستون و ردیف‌های خطادار/هشدار (هر کدام تا سقف ERRORS_CAP مورد)
    unknown_columns = models.JSONField(default=list, blank=True)
    errors = models.JSONField(default=list, blank=True)
    error_message = models.CharField(max_length=300, blank=True, default='')
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name='+')
    created_at = models.DateTimeField(auto_now_add=True)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = 'دسته‌ی ورود فهرست هدف'
        verbose_name_plural = 'دسته‌های ورود فهرست هدف'
        ordering = ('-created_at', '-id')
        constraints = [
            models.UniqueConstraint(fields=['company'], condition=Q(status__in=('pending', 'running')),
                                    name='energy_one_active_import'),
        ]

    def __str__(self):
        return self.file_name


class TargetSubscriber(models.Model):
    """
    مشترک هدف از فهرست شرکت گاز. هر شماره اشتراک در هر شرکت یک ردیف و یک قرارداد دارد. ثبت اشتراک به این
    فهرست محدود نیست؛ پیوند با Subscription از راه (company, keyno) است.
    """
    AREA_CHOICES = (
        ('urban', 'شهری'),
        ('rural', 'روستایی'),
    )

    company = models.ForeignKey('companies.Company', on_delete=models.PROTECT, related_name='energy_targets')
    contract = models.CharField(max_length=20, choices=CONTRACT_CHOICES)
    keyno = models.CharField(max_length=20)
    name = models.CharField(max_length=200, blank=True, default='')
    mobile = models.CharField(max_length=11, blank=True, default='')
    village = models.CharField(max_length=100, blank=True, default='')
    read_frequency = models.CharField(max_length=5, blank=True, default='')
    address = models.TextField(blank=True, default='')
    usage_type = models.CharField(max_length=60, blank=True, default='')
    usage_code = models.PositiveSmallIntegerField(null=True, blank=True)
    unit_count = models.PositiveIntegerField(null=True, blank=True)
    meter_capacity = models.PositiveIntegerField(null=True, blank=True)
    max_hourly = models.DecimalField(max_digits=12, decimal_places=3, null=True, blank=True)
    activity_type = models.CharField(max_length=60, blank=True, default='')
    floor_area = models.PositiveIntegerField(null=True, blank=True)
    area_kind = models.CharField(max_length=5, choices=AREA_CHOICES, blank=True, default='')
    support_org = models.CharField(max_length=100, blank=True, default='')
    gas_status = models.SmallIntegerField(null=True, blank=True)
    bill_id = models.CharField(max_length=20, blank=True, default='')
    region_code = models.PositiveIntegerField(null=True, blank=True)
    region_name = models.CharField(max_length=100, blank=True, default='')
    zone = models.PositiveIntegerField(null=True, blank=True)
    consumption_start = models.DateField(null=True, blank=True)
    last_reading = models.DateField(null=True, blank=True)
    first_batch = models.ForeignKey(TargetImportBatch, on_delete=models.PROTECT, related_name='+')
    last_batch = models.ForeignKey(TargetImportBatch, on_delete=models.PROTECT, related_name='+')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'مشترک هدف'
        verbose_name_plural = 'مشترکین هدف'
        constraints = [
            models.UniqueConstraint(fields=['company', 'keyno'], name='energy_target_company_keyno'),
        ]
        indexes = [
            models.Index(fields=['company', 'contract'], name='energy_target_contract'),
            models.Index(fields=['company', 'region_code'], name='energy_target_region'),
            models.Index(fields=['company', 'usage_code'], name='energy_target_usage'),
        ]

    def __str__(self):
        return self.keyno


class TargetExportJob(models.Model):
    """
    خروجی اکسل فهرست مشترکین هدف در پس‌زمینه (مرحله‌ی د۴). فایل فقط رونوشت داده است: در پوشه‌ی خصوصی بیرون
    از media ساخته و فقط به سازنده‌اش در همان شرکت داده می‌شود و پس از ENERGY_EXPORT_KEEP_HOURS پاک می‌شود.
    """
    STATUS_PENDING = 'pending'
    STATUS_RUNNING = 'running'
    STATUS_DONE = 'done'
    STATUS_FAILED = 'failed'
    STATUS_CHOICES = (
        (STATUS_PENDING, 'در صف'),
        (STATUS_RUNNING, 'در حال ساخت'),
        (STATUS_DONE, 'آماده'),
        (STATUS_FAILED, 'ناموفق'),
    )
    ACTIVE_STATUSES = (STATUS_PENDING, STATUS_RUNNING)

    company = models.ForeignKey('companies.Company', on_delete=models.PROTECT, related_name='energy_target_exports')
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name='+')
    filters = models.JSONField(default=dict, blank=True)
    status = models.CharField(max_length=10, choices=STATUS_CHOICES, default=STATUS_PENDING)
    progress = models.PositiveSmallIntegerField(default=0)
    total_rows = models.PositiveIntegerField(default=0)
    rows_written = models.PositiveIntegerField(default=0)
    file_path = models.CharField(max_length=500, blank=True, default='')
    file_size = models.PositiveBigIntegerField(default=0)
    error_message = models.CharField(max_length=300, blank=True, default='')
    heartbeat_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    file_removed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = 'خروجی فهرست هدف'
        verbose_name_plural = 'خروجی‌های فهرست هدف'
        ordering = ('-created_at', '-id')
        indexes = [models.Index(fields=['company', 'created_by', '-created_at'], name='energy_export_owner')]
        constraints = [
            models.UniqueConstraint(fields=['company', 'created_by'], condition=Q(status__in=('pending', 'running')),
                                    name='energy_one_active_export'),
        ]

    def __str__(self):
        return f'خروجی {self.pk}'


class MonthlyConsumption(models.Model):
    """مصرف ماهانه‌ی یک مشترک هدف (سال و ماه شمسی، مترمکعب)؛ ماهِ هنوز خوانده‌نشده ردیف ندارد."""
    target = models.ForeignKey(TargetSubscriber, on_delete=models.PROTECT, related_name='consumptions')
    year = models.PositiveSmallIntegerField()
    month = models.PositiveSmallIntegerField()
    volume_m3 = models.DecimalField(max_digits=14, decimal_places=3)

    class Meta:
        verbose_name = 'مصرف ماهانه'
        verbose_name_plural = 'مصرف‌های ماهانه'
        constraints = [
            models.UniqueConstraint(fields=['target', 'year', 'month'], name='energy_consumption_period'),
            models.CheckConstraint(check=Q(month__gte=1, month__lte=12), name='energy_consumption_month'),
            models.CheckConstraint(check=Q(volume_m3__gte=0), name='energy_consumption_non_negative'),
        ]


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
