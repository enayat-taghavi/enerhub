"""
مدل‌های پرتال مشترکین. کد ورود و توکن نشست هرگز خام ذخیره نمی‌شوند (فقط درهم). همه‌ی پیوندها PROTECT است.
"""
from django.db import models
from django.utils import timezone


class SubscriberAccount(models.Model):
    """حساب مشترک با موبایل تأییدشده (قالب 09xxxxxxxxx). کاربر هسته نیست."""
    mobile = models.CharField(max_length=11, unique=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(default=timezone.now)
    last_login_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = 'حساب مشترک'
        verbose_name_plural = 'حساب‌های مشترکین'

    # DRF برای سقف درخواست و مجوز request.user.is_authenticated را می‌خواند
    @property
    def is_authenticated(self):
        return True

    @property
    def is_anonymous(self):
        return False

    def __str__(self):
        return f'مشترک {self.pk}'


class LoginCode(models.Model):
    """
    کد ورود پیامکی. فقط درهم HMAC کد (با کلید سرور و نمک) نگه داشته می‌شود. ردیف‌ها برای سقف‌های روزانه‌ی هر
    موبایل، هر IP و کل پیامک‌ها شمرده می‌شوند.
    """
    mobile = models.CharField(max_length=11)
    code_hash = models.CharField(max_length=64)
    salt = models.CharField(max_length=32)
    ip = models.GenericIPAddressField(null=True, blank=True)
    created_at = models.DateTimeField(default=timezone.now)
    expires_at = models.DateTimeField()
    attempts = models.PositiveSmallIntegerField(default=0)
    used_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = 'کد ورود مشترک'
        verbose_name_plural = 'کدهای ورود مشترکین'
        indexes = [
            models.Index(fields=['mobile', 'created_at'], name='portal_code_mobile_time'),
            models.Index(fields=['ip', 'created_at'], name='portal_code_ip_time'),
            models.Index(fields=['created_at'], name='portal_code_time'),
        ]


class PortalEnrollment(models.Model):
    """
    درخواست ثبتی که مشترک خودش از پرتال فرستاده است (مرحله‌ی ه۳). فقط صاحب پیوند می‌تواند کد کاروران همان
    درخواست را تأیید یا دوباره درخواست کند. درخواست ثبت خودش در اپ energy است و channel='subscriber' دارد.
    """
    account = models.ForeignKey(SubscriberAccount, on_delete=models.PROTECT, related_name='enrollments')
    request = models.OneToOneField('energy.EnrollmentRequest', on_delete=models.PROTECT, related_name='portal_link')
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        verbose_name = 'ثبت از پرتال'
        verbose_name_plural = 'ثبت‌های پرتال'
        indexes = [models.Index(fields=['account', 'created_at'], name='portal_enroll_account_time')]


class SubscriberSession(models.Model):
    """نشست مشترک؛ توکن تصادفی فقط به خود مشترک داده می‌شود و اینجا فقط درهم sha256 آن است."""
    account = models.ForeignKey(SubscriberAccount, on_delete=models.PROTECT, related_name='sessions')
    token_hash = models.CharField(max_length=64, unique=True)
    created_at = models.DateTimeField(default=timezone.now)
    last_used_at = models.DateTimeField(default=timezone.now)
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)
    user_agent = models.CharField(max_length=200, blank=True, default='')

    class Meta:
        verbose_name = 'نشست مشترک'
        verbose_name_plural = 'نشست‌های مشترکین'
