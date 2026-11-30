from django.conf import settings
from django.db import models
from django.utils import timezone
from companies.models import Company

from .constants import (
    _CO,
    _CO_PR,
    _PR_SE,
    BUILTIN_DOCUMENT_TYPES,
    BUILTIN_DOCUMENT_TYPE_MAP,
    CUSTOM_DOCUMENT_TYPE,
    DOC_LEVEL_COMPANY,
    DOC_LEVEL_PROJECT,
    DOC_LEVEL_SECTION,
    DOC_LEVELS,
    archive_title_key,
)


class CompanyDocumentType(models.Model):
    """
    نوع مدرکِ تعریف‌شدهٔ هر شرکت (ت۸ طرح بایگانی). حذف نمی‌شود، فقط غیرفعال می‌شود؛
    نام یکسان‌شده (`title_key`) در هر شرکت یکتاست تا فهرست نوع‌ها تکراری نشود.
    """
    SCOPE_COMPANY = 'company'
    SCOPE_PROJECT = 'project'
    SCOPE_ALL = 'all'
    SCOPE_CHOICES = (
        (SCOPE_COMPANY, 'شرکت'),
        (SCOPE_PROJECT, 'پروژه و بخش'),
        (SCOPE_ALL, 'همه'),
    )
    SCOPE_LEVELS = {SCOPE_COMPANY: _CO, SCOPE_PROJECT: _PR_SE, SCOPE_ALL: DOC_LEVELS}

    company = models.ForeignKey(Company, on_delete=models.CASCADE, related_name='document_types', verbose_name="شرکت")
    title = models.CharField(max_length=100, verbose_name="عنوان نوع")
    title_key = models.CharField(max_length=100, editable=False, verbose_name="نام یکسان‌شده")
    level_scope = models.CharField(max_length=10, choices=SCOPE_CHOICES, default=SCOPE_ALL, verbose_name="سطح")
    has_expiry = models.BooleanField(default=False, verbose_name="تاریخ انقضا دارد")
    is_active = models.BooleanField(default=True, verbose_name="فعال")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name='+', verbose_name="سازنده")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "نوع مدرک شرکت"
        verbose_name_plural = "نوع‌های مدرک شرکت"
        ordering = ['title']
        constraints = [
            models.UniqueConstraint(fields=['company', 'title_key'], name='archive_unique_company_document_type_key'),
        ]

    def __str__(self):
        return f"{self.company_id} - {self.title}"

    @property
    def levels(self):
        return self.SCOPE_LEVELS.get(self.level_scope, DOC_LEVELS)

    def save(self, *args, **kwargs):
        self.title = (self.title or '').strip()
        self.title_key = archive_title_key(self.title)
        update_fields = kwargs.get('update_fields')
        if update_fields is not None and 'title' in update_fields:
            kwargs['update_fields'] = {*update_fields, 'title_key'}
        super().save(*args, **kwargs)


class ActiveCompanyDocumentManager(models.Manager):
    """مدیر پیش‌فرض: مدرک حذف‌شدهٔ نرم دیده نمی‌شود (فهرست، شمارش، سلامت مدارک، همگام‌سازی)."""

    def get_queryset(self):
        return super().get_queryset().filter(deleted_at__isnull=True)


class CompanyDocument(models.Model):
    """
    بایگانی و آرشیو مدارک، اسناد، مجوزها و قراردادهای شرکت، پروژه یا بخش.
    حذف نرم است (`deleted_at`)؛ ردیف و فایل هرگز پاک نمی‌شوند. `objects` حذف‌شده‌ها را کنار می‌گذارد
    و `all_objects` (مدیر پایه) همه را می‌بیند.
    """
    DOCUMENT_TYPES = [(code, title) for code, title, _levels, _exp in BUILTIN_DOCUMENT_TYPES] + [
        (CUSTOM_DOCUMENT_TYPE, 'نوع تعریف‌شدهٔ شرکت'),
    ]

    company = models.ForeignKey(Company, on_delete=models.PROTECT, related_name='documents', verbose_name="شرکت متبوع")
    # خالی = مدرک شرکت؛ بخش پر یعنی پروژه هم پر و برابر پروژهٔ همان بخش (سریالایزر می‌سنجد)
    project = models.ForeignKey('companies.Project', on_delete=models.PROTECT, null=True, blank=True,
                                related_name='archive_documents', verbose_name="پروژه")
    section = models.ForeignKey('companies.ProjectSection', on_delete=models.PROTECT, null=True, blank=True,
                                related_name='archive_documents', verbose_name="بخش")
    document_type = models.CharField(max_length=50, choices=DOCUMENT_TYPES, default='other', verbose_name="نوع مدرک")
    custom_type = models.ForeignKey(CompanyDocumentType, on_delete=models.PROTECT, null=True, blank=True,
                                    related_name='documents', verbose_name="نوع تعریف‌شده")
    doc_number = models.CharField(max_length=50, blank=True, default='', verbose_name="شماره")
    title = models.CharField(max_length=200, verbose_name="عنوان مدرک")
    file = models.FileField(upload_to='company_documents/', verbose_name="فایل ضمیمه")
    file_size = models.BigIntegerField(default=0, verbose_name="اندازه فایل به بایت")
    issue_date = models.DateField(null=True, blank=True, verbose_name="تاریخ صدور")
    expiry_date = models.DateField(null=True, blank=True, verbose_name="تاریخ انقضا")
    is_confidential = models.BooleanField(default=False, verbose_name="سند محرمانه (صرفاً مدیران ارشد)")
    version = models.IntegerField(default=1, verbose_name="شماره ویرایش / نسخه")
    is_superseded = models.BooleanField(default=False, verbose_name="سند منسوخ / جایگزین شده با نسخه جدید")
    previous_version = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True,
                                         related_name='next_versions', verbose_name="نسخهٔ قبلی")
    description = models.TextField(blank=True, null=True, verbose_name="توضیحات و نکات")
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, verbose_name="کاربر بارگذاری‌کننده")
    deleted_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان حذف")
    deleted_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name='+', verbose_name="حذف‌کننده")
    # آخرین یادآوری انقضای فرستاده‌شده: ۰ هیچ، ۱ سی‌روزه، ۲ هفت‌روزه، ۳ منقضی (تغییر تاریخ انقضا صفرش می‌کند)
    expiry_notice_stage = models.PositiveSmallIntegerField(default=0, verbose_name="مرحلهٔ یادآوری انقضا")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="تاریخ ثبت")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="تاریخ آخرین ویرایش")

    objects = ActiveCompanyDocumentManager()
    all_objects = models.Manager()

    class Meta:
        verbose_name = "مدرک شرکت"
        verbose_name_plural = "مدارک و اسناد شرکت‌ها"
        ordering = ['-created_at']
        # دسترسی FK و بررسی ارجاع (`_has_outside_references` هسته) مدرک حذف‌شده را هم می‌بیند
        base_manager_name = 'all_objects'

    def __str__(self):
        return f"{self.company.name} - {self.type_title} - {self.title}"

    @property
    def level(self):
        if self.section_id:
            return DOC_LEVEL_SECTION
        if self.project_id:
            return DOC_LEVEL_PROJECT
        return DOC_LEVEL_COMPANY

    @property
    def type_title(self):
        """نام نمایشی نوع: عنوان نوع تعریف‌شده یا عنوان نوع ثابت."""
        if self.document_type == CUSTOM_DOCUMENT_TYPE and self.custom_type_id:
            return self.custom_type.title
        return self.get_document_type_display()

    @property
    def expiry_status(self):
        """
        محاسبه وضعیت انقضا:
        permanent: بدون تاریخ انقضا
        expired: منقضی شده
        expiring_soon: کمتر از ۳۰ روز مانده
        valid: معتبر
        """
        if not self.expiry_date:
            return 'permanent'
        today = timezone.now().date()
        diff = (self.expiry_date - today).days
        if diff < 0:
            return 'expired'
        elif diff <= 30:
            return 'expiring_soon'
        return 'valid'

    @property
    def days_until_expiry(self):
        if not self.expiry_date:
            return None
        return (self.expiry_date - timezone.now().date()).days
