from django.db import models
from django.contrib.auth.models import AbstractUser, Group

from django.utils import timezone

class CustomUser(AbstractUser):
    # New Fields
    requires_password_change = models.BooleanField(default=True)
    password_changed_at = models.DateTimeField(default=timezone.now)
    national_code = models.CharField(max_length=10, unique=True, null=True, blank=True)
    phone_number = models.CharField(max_length=15, null=True, blank=True)
    operational_zone = models.CharField(max_length=100, null=True, blank=True)
    supervisor = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='subordinates')
    company = models.CharField(max_length=150, null=True, blank=True, verbose_name="شرکت متبوع")
    address = models.TextField(null=True, blank=True, verbose_name="آدرس")
    avatar = models.ImageField(upload_to='avatars/%Y/%m/', null=True, blank=True, verbose_name="تصویر پرسنلی")
    blood_type = models.CharField(max_length=10, null=True, blank=True, verbose_name="گروه خونی")
    emergency_contact = models.CharField(max_length=50, null=True, blank=True, verbose_name="شماره تماس اضطراری")
    
    # فاز ۲ §۲.۱ — M2M به اپ انبار منتقل شد (همان جدول، همان اکسسور).
    # برای حفظ `user.assigned_warehouses` و `warehouse.assigned_users`، M2M اکنون
    # روی `Warehouse` در اپ `warehouses` اعلام می‌شود (به `warehouses/models.py` مراجعه کنید).
    ui_preferences = models.JSONField(default=dict, blank=True)
    
    updated_at = models.DateTimeField(auto_now=True)
    created_by = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='created_users')
    modified_by = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='modified_users')

    def __str__(self):
        return f"{self.username}"

    @property
    def primary_company(self):
        """
        دریافت شرکت اصلی کاربر از طریق جدول دسترسی‌های سازمانی یا انتساب مستقیم
        """
        try:
            access = self.company_accesses.filter(is_default=True).first() or self.company_accesses.first()
            if access and access.company:
                return access.company
        except Exception:
            pass
        return None

    class Meta:
        ordering = ['-id']
        permissions = [
            # System Tabs (منوی اصلی)
            ("view_sys_dashboard", "داشبورد مانیتورینگ کلی"),
            ("view_sys_users", "مدیریت کاربران و نقش‌ها"),
            ("view_sys_projects", "مدیریت انبارها و پروژه‌ها"),
            ("view_sys_id_cards", "صدور کارت پرسنلی"),
            ("view_sys_export", "صدور فایل تغذیه"),
            ("view_sys_settings", "تنظیمات سیستم"),
            ("view_sys_reports", "گزارش‌ساز"),
            ("perm_sys_settings", "تنظیمات کلان سیستم"),
            ("perm_sys_logs", "مشاهده لاگ‌های امنیتی (Audit)"),
            ("perm_usr_add", "ثبت پرسنل جدید"),
            ("perm_usr_edit", "ویرایش پرونده پرسنلی"),
            ("perm_usr_role", "تغییر ساختار سازمانی و نقش‌ها"),
            ("perm_workflow_thresholds", "تنظیم سقف مبلغ و یادآوری گردش کار"),
            # مجوزهای ماژول‌ها در `modules/<m>/module.py` (PERMISSIONS) اعلام می‌شوند
            # و هسته ردیفشان را در post_migrate می‌سازد (accounts/module_permissions.py).

            # Sensitive & Critical Permissions (حساس و بحرانی)
            ("perm_rollback_data", "بازگردانی و احیای جامع داده‌ها"),
            ("perm_rollback_single", "بازگردانی تکی یک فیلد یا سند"),
            ("perm_rollback_bulk", "بازگردانی گروهی و زمانی تراکنش‌ها"),
            ("perm_restore_deleted", "احیای داده‌های حذف‌شده"),
            ("perm_sys_backup_manage", "ایجاد و مدیریت فایل‌های پشتیبان"),
            ("perm_sys_backup_restore", "بازیابی پایگاه داده"),
            ("perm_sys_audit_export", "خروجی گرفتن و آرشیو لاگ‌های ممیزی"),
            ("perm_sys_purge_logs", "پاکسازی و حذف قطعی لاگ‌های ممیزی"),
            ("perm_sys_hard_delete", "حذف فیزیکی و قطعی داده‌ها"),
            ("perm_sys_emergency_freeze", "فریز اضطراری و قفل سراسری انبارها"),
            ("perm_sys_factory_reset", "بازنشانی مقادیر اولیه و ریست سیستم"),
        ]

SENSITIVE_PERMISSION_CODENAMES = {
    'perm_rollback_data',
    'perm_rollback_single',
    'perm_rollback_bulk',
    'perm_restore_deleted',
    'perm_sys_backup_manage',
    'perm_sys_backup_restore',
    'perm_sys_audit_export',
    'perm_sys_purge_logs',
    'perm_sys_hard_delete',
    'perm_sys_emergency_freeze',
    'perm_sys_factory_reset',
}


class CustomRole(Group):
    """
    نقش سازمانی سفارشی — توسعه مدل Group جنگو
    فیلدهای اضافه: عنوان فارسی و رنگ سازمانی. طرح ۲.۲ (ت۱۱): نقش سامانه‌ای فهرست تخت مجوزهای سامانه‌ای است،
    بی درخت والد و فرزند.
    """
    title = models.CharField(max_length=150, verbose_name="عنوان فارسی")
    color = models.CharField(max_length=7, default="#94a3b8", verbose_name="رنگ سازمانی")
    created_at = models.DateTimeField(auto_now_add=True, null=True, blank=True, verbose_name="زمان ایجاد")
    updated_at = models.DateTimeField(auto_now=True, null=True, blank=True, verbose_name="زمان آخرین ویرایش")
    created_by = models.ForeignKey(
        'CustomUser', on_delete=models.SET_NULL, null=True, blank=True,
        related_name='created_roles', verbose_name="ایجادکننده"
    )
    modified_by = models.ForeignKey(
        'CustomUser', on_delete=models.SET_NULL, null=True, blank=True,
        related_name='modified_roles', verbose_name="ویرایش‌کننده"
    )

    class Meta:
        verbose_name = "نقش سازمانی"
        verbose_name_plural = "نقش‌های سازمانی"

    def __str__(self):
        return self.title or self.name



class UserTableViewState(models.Model):
    """
    ذخیره‌سازی وضعیت ستون‌های جداول (نمای سفارشی کاربر)
    """
    user = models.ForeignKey(CustomUser, on_delete=models.CASCADE, related_name='table_views')
    table_name = models.CharField(max_length=100)
    view_name = models.CharField(max_length=100)
    columns_state = models.JSONField(default=list)
    is_last_selected = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = "نمای جدول"
        verbose_name_plural = "نماهای جدول"
        ordering = ['-created_at']

    def __str__(self):
        return f"{self.user.username} - {self.table_name} - {self.view_name}"


class UserLoginLog(models.Model):
    """
    ثبت تاریخچه ورود و نشست‌های امنیتی کاربران (User Login & Security History)
    """
    STATUS_CHOICES = [
        ('SUCCESS', 'ورود موفق'),
        ('DAILY_ACTIVE', 'حضور روزانه'),
        ('FAILED_CREDENTIALS', 'کلمه عبور نادرست'),
        ('FAILED_LOCKED', 'مسدود شده توسط سیستم ضدنفوذ'),
        ('FAILED_INACTIVE', 'حساب کاربری غیرفعال'),
        ('LOGOUT', 'خروج امن'),
    ]

    user = models.ForeignKey(
        CustomUser, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='login_logs', verbose_name="کاربر"
    )
    username_attempted = models.CharField(max_length=150, verbose_name="نام کاربری ورودی", db_index=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True, verbose_name="آدرس آی‌پی", db_index=True)
    user_agent = models.TextField(null=True, blank=True, verbose_name="مشخصات مرورگر/دستگاه")
    device_model = models.CharField(max_length=150, null=True, blank=True, verbose_name="مدل دستگاه/سخت‌افزار", db_index=True)
    status = models.CharField(max_length=30, choices=STATUS_CHOICES, default='SUCCESS', verbose_name="وضعیت ورود", db_index=True)
    failure_reason = models.CharField(max_length=255, null=True, blank=True, verbose_name="علت شکست")
    metadata = models.JSONField(default=dict, blank=True, verbose_name="متادیتای تکمیلی")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True, verbose_name="زمان رویداد")

    class Meta:
        verbose_name = "لاگ ورود کاربر"
        verbose_name_plural = "لاگ‌های ورود کاربران"
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['user', 'created_at']),
            models.Index(fields=['status', 'created_at']),
            models.Index(fields=['ip_address', 'created_at']),
            models.Index(fields=['device_model', 'created_at']),
        ]

    def __str__(self):
        return f"{self.username_attempted} - {self.get_status_display()} ({self.created_at.strftime('%Y-%m-%d %H:%M') if self.created_at else ''})"


# ─────────────────────────────────────────────────────────────────────
# فاز ۲ §۲.۷ — رجیستری ماژول‌های ممیزی (Audit Modules Registry)
# ─────────────────────────────────────────────────────────────────────
# پایهٔ پلتفرم: کاربران، انبارها، تنظیمات، رویداد سیستمی. ماژول‌های انباری و
# حسابداری در `AppConfig.ready()` از طریق `register_audit_modules` ثبت می‌شوند
# تا هسته نام هیچ ماژولی را سخت‌کد نکند.
AUDIT_MODULES = {
    'users': 'کاربران و نقش‌ها',
    'warehouses': 'مدیریت انبارها',
    'settings': 'تنظیمات سیستم و انبار',
    'system': 'رویدادهای سیستمی',
    'workflow': 'گردش کار (سقف، تنظیمات و جانشین)',
    'integrations': 'سامانه‌های خارجی',
    'archive': 'بایگانی مدارک',
}


def register_audit_modules(modules):
    """ثبت ماژول‌های ممیزیِ متعلق به یک ماژول (درجای همان دیکشنری سراسری)."""
    AUDIT_MODULES.update(dict(modules))


def get_audit_module_choices():
    """فهرست زندهٔ ماژول‌های ممیزی (برای `choices` فیلد `module`)."""
    return list(AUDIT_MODULES.items())


class AuditLog(models.Model):
    """
    ثبت ممیزی عملیات و تغییرات داده‌های سیستم (Audit Trail)
    """
    ACTION_CHOICES = [
        ('CREATE', 'ایجاد رکورد'),
        ('UPDATE', 'ویرایش رکورد'),
        ('DELETE', 'حذف رکورد'),
        ('BULK_UPDATE', 'ویرایش گروهی'),
        ('APPROVE', 'تایید سرپرست'),
        ('REJECT', 'رد درخواست'),
        ('RECOUNT', 'دستور بازشماری'),
        ('PRINT', 'چاپ لیبل / گزارش'),
        ('EXPORT', 'خروجی اکسل/CSV'),
        ('IMPORT', 'تزریق / ایمپورت داده'),
        ('ROLLBACK', 'بازگردانی اطلاعات'),
        ('VIEW', 'مشاهده‌ی داده‌ی حساس'),
    ]

    SEVERITY_CHOICES = [
        ('info', 'عادی (اطلاع‌رسانی)'),
        ('warning', 'هشدار (تغییرات محدود/حساس)'),
        ('critical', 'بحرانی (حذف داده / تغییر دسترسی‌ها)'),
    ]

    user = models.ForeignKey(
        CustomUser, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='audit_logs', verbose_name="کاربر اقدام‌کننده"
    )
    actor_username = models.CharField(max_length=150, null=True, blank=True, verbose_name="نام کاربری اقدام‌کننده در زمان رویداد")
    actor_name = models.CharField(max_length=255, null=True, blank=True, verbose_name="نام و نام خانوادگی اقدام‌کننده در زمان رویداد")
    # فاز ۲ §۲.۶ — نرم‌کردن ارجاع انبار: به‌جای FK به `warehouses.Warehouse`، یک
    # ستون عددی ساده با همان `db_column` نگه می‌داریم (همان ستون، همان ایندکس،
    # صفر مهاجرت داده) تا هسته به ماژول انبار وابسته نماند.
    warehouse_id = models.IntegerField(
        null=True, blank=True, db_index=True, db_column='warehouse_id',
        verbose_name="شناسهٔ انبار مرتبط",
    )
    company_id = models.IntegerField(
        null=True, blank=True, db_index=True, db_column='company_id',
        verbose_name="شناسهٔ شرکت مرتبط",
    )
    module = models.CharField(max_length=50, choices=get_audit_module_choices, default='system', verbose_name="ماژول", db_index=True)
    action = models.CharField(max_length=50, choices=ACTION_CHOICES, default='UPDATE', verbose_name="نوع عملیات", db_index=True)
    severity = models.CharField(max_length=20, choices=SEVERITY_CHOICES, default='info', verbose_name="سطح اهمیت", db_index=True)
    
    target_model = models.CharField(max_length=100, null=True, blank=True, verbose_name="مدل هدف", db_index=True)
    target_object_id = models.CharField(max_length=100, null=True, blank=True, verbose_name="شناسه رکورد هدف", db_index=True)
    target_repr = models.CharField(max_length=255, null=True, blank=True, verbose_name="شرح رکورد هدف")
    
    before_state = models.JSONField(null=True, blank=True, verbose_name="وضعیت قبل از تغییر")
    after_state = models.JSONField(null=True, blank=True, verbose_name="وضعیت بعد از تغییر")
    details = models.JSONField(default=dict, blank=True, verbose_name="جزئیات و توضیحات رویداد")
    
    ip_address = models.GenericIPAddressField(null=True, blank=True, verbose_name="آدرس آی‌پی")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True, verbose_name="زمان ثبت رویداد")

    class Meta:
        verbose_name = "لاگ ممیزی عملیات"
        verbose_name_plural = "لاگ‌های ممیزی عملیات"
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['module', 'created_at']),
            models.Index(fields=['action', 'created_at']),
            models.Index(fields=['severity', 'created_at']),
            models.Index(fields=['company_id', 'created_at']),
            models.Index(fields=['warehouse_id', 'created_at']),
            models.Index(fields=['user', 'created_at']),
        ]

    def __init__(self, *args, **kwargs):
        if 'company' in kwargs:
            comp = kwargs.pop('company')
            if 'company_id' not in kwargs and comp is not None:
                kwargs['company_id'] = getattr(comp, 'id', comp)
        if 'warehouse' in kwargs:
            wh = kwargs.pop('warehouse')
            if 'warehouse_id' not in kwargs and wh is not None:
                kwargs['warehouse_id'] = getattr(wh, 'id', wh)
        super().__init__(*args, **kwargs)

    @property
    def warehouse(self):
        """
        سازگاری رو به عقب برای کدهایی که obj.warehouse را می‌خوانند.
        """
        if not self.warehouse_id:
            return None
        from platform_core.registry import resolve_entity
        return resolve_entity('warehouse', self.warehouse_id)

    def __str__(self):
        return f"[{self.get_module_display()}] {self.get_action_display()} - {self.target_repr or self.target_object_id} ({self.created_at.strftime('%Y-%m-%d %H:%M') if self.created_at else ''})"


def get_app_module_choices():
    """
    فهرست پویا از رجیستری قابلیت‌ها (فاز ۳ §۳.۶). کد 'personnel' عیناً حفظ می‌شود
    و ماژول‌های رجیستری مثل 'accounting' به‌عنوان alias اضافه می‌شوند تا دادهٔ قدیمی
    SoD (با 'personnel') سازگار بماند.
    """
    from platform_core.registry import installed_modules, get_module
    base = [
        ('warehouse', 'سامانه انبارداری و انبارگردانی'),
        ('personnel', 'سامانه کارکرد، مالی و خزانه‌داری'),
    ]
    seen = {'warehouse', 'personnel'}
    for code in installed_modules():
        spec = get_module(code)
        if spec and code not in seen:
            base.append((code, spec.title_fa))
            seen.add(code)
    return base


class UserDeviceSession(models.Model):
    """
    پایش زنده نشست‌ها، تبلت‌ها و پایانه‌های متصل به سامانه (Active Multi-Device Telemetry & Session Hub)
    """
    user = models.ForeignKey(
        CustomUser, on_delete=models.CASCADE, related_name='device_sessions',
        verbose_name="کاربر متصل"
    )
    session_key = models.CharField(max_length=128, unique=True, db_index=True, verbose_name="کلید یکتای سشن")
    tab_id = models.CharField(max_length=120, db_index=True, verbose_name="شناسه تب کلاینت")
    device_model = models.CharField(max_length=200, default="ناشناخته", verbose_name="مدل دستگاه")
    os_name = models.CharField(max_length=100, default="Unknown", verbose_name="سیستم‌عامل")
    browser_name = models.CharField(max_length=100, default="Unknown", verbose_name="مرورگر")
    ip_address = models.GenericIPAddressField(null=True, blank=True, verbose_name="آدرس آی‌پی")
    app_scope = models.CharField(max_length=50, default="warehouse", verbose_name="قلمرو فعال (انبار/مالی)")
    active_role = models.CharField(max_length=50, default="counter", verbose_name="نقش فعال")
    pending_queue_count = models.PositiveIntegerField(default=0, verbose_name="تعداد تراکنش‌های معلق صف")
    conflict_count = models.PositiveIntegerField(default=0, verbose_name="تعداد تداخل‌های حل‌نشده")
    is_revoked = models.BooleanField(default=False, db_index=True, verbose_name="آیا نشست ابطال شده است؟")
    # HMAC شناسهٔ پنهان مرورگر (login_alerts.device_key)؛ با «پایان نشست» ورودهای همین کلید ناآشنا می‌شوند
    device_key = models.CharField(max_length=40, blank=True, default='', verbose_name="کلید دستگاه")
    last_heartbeat = models.DateTimeField(auto_now=True, db_index=True, verbose_name="آخرین پالس زنده")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="زمان شروع نشست")

    class Meta:
        verbose_name = "نشست فعال دستگاه"
        verbose_name_plural = "نشست‌های فعال دستگاه‌ها و ناوگان"
        ordering = ['-last_heartbeat']
        indexes = [
            models.Index(fields=['user', 'is_revoked', 'last_heartbeat']),
            models.Index(fields=['session_key']),
            models.Index(fields=['tab_id']),
        ]

    def __str__(self):
        status = "🚫 ابطال‌شده" if self.is_revoked else "🟢 آنلاین"
        return f"{self.user.username} ({self.device_model}) - {self.tab_id} [{status}]"


# ─── مجوزهای ریز (طرح ۲.۲، ت۳ و ت۴): فقط تفاوت با پیش‌فرض ذخیره می‌شود ───────────────────────

OVERRIDE_MODES = (
    ('add', 'افزوده'),
    ('remove', 'برداشته'),
)


class RoleBundleOverride(models.Model):
    """
    تفاوت بستهٔ مجوز یک نقش انتساب با سهم پیش‌فرض ماژول‌ها (ت۳). یک بسته برای کل نصب است، نه هر شرکت.
    بستهٔ مؤثر = سهم پیش‌فرض ماژول‌های نصب‌شده + افزوده‌ها − برداشته‌ها (accounts/scoped_permissions.py).
    «بازگشت به پیش‌فرض» یعنی حذف همین ردیف‌ها.
    """
    role_key = models.CharField(max_length=30, db_index=True, verbose_name="کلید نقش انتساب")
    permission = models.ForeignKey(
        'auth.Permission', on_delete=models.CASCADE, related_name='role_bundle_overrides', verbose_name="مجوز"
    )
    mode = models.CharField(max_length=10, choices=OVERRIDE_MODES, verbose_name="نوع تفاوت")
    updated_by = models.ForeignKey(
        CustomUser, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='role_bundle_overrides_updated', verbose_name="آخرین ویرایش‌کننده"
    )
    updated_at = models.DateTimeField(auto_now=True, verbose_name="زمان آخرین ویرایش")

    class Meta:
        verbose_name = "تفاوت بستهٔ مجوز نقش"
        verbose_name_plural = "تفاوت‌های بستهٔ مجوز نقش‌ها"
        constraints = [
            models.UniqueConstraint(fields=['role_key', 'permission'], name='unique_role_bundle_override'),
            models.CheckConstraint(check=models.Q(mode__in=['add', 'remove']), name='role_bundle_override_mode'),
        ]

    def __str__(self):
        return f"{self.role_key}: {self.mode} {self.permission_id}"


class UserPermissionOverride(models.Model):
    """
    تفاوت مجوز یک کاربر با آنچه از نقش‌هایش دارد (ت۴). تفاوت مجوز بخشی برای هر شرکت جداست و فقط در
    بخش‌هایی از همان شرکت اعمال می‌شود که کاربر در آن‌ها انتساب فعال دارد؛ تفاوت مجوز سامانه‌ای شرکت ندارد
    و همه‌جا اعمال می‌شود. قاعدهٔ «بخشی ⇔ شرکت دارد» در clean() و scoped_permissions.validate_user_override
    سنجیده می‌شود، چون دامنهٔ مجوز در اعلام ماژول است، نه در پایگاه داده.
    """
    user = models.ForeignKey(
        CustomUser, on_delete=models.CASCADE, related_name='permission_overrides', verbose_name="کاربر"
    )
    permission = models.ForeignKey(
        'auth.Permission', on_delete=models.CASCADE, related_name='user_overrides', verbose_name="مجوز"
    )
    company = models.ForeignKey(
        'companies.Company', on_delete=models.CASCADE, null=True, blank=True,
        related_name='user_permission_overrides', verbose_name="شرکت (فقط برای مجوز بخشی)"
    )
    mode = models.CharField(max_length=10, choices=OVERRIDE_MODES, verbose_name="نوع تفاوت")
    created_by = models.ForeignKey(
        CustomUser, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='permission_overrides_created', verbose_name="ثبت‌کننده"
    )
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="زمان ثبت")

    class Meta:
        verbose_name = "تفاوت مجوز کاربر"
        verbose_name_plural = "تفاوت‌های مجوز کاربران"
        constraints = [
            models.UniqueConstraint(
                fields=['user', 'permission', 'company'], condition=models.Q(company__isnull=False),
                name='unique_user_override_company',
            ),
            models.UniqueConstraint(
                fields=['user', 'permission'], condition=models.Q(company__isnull=True),
                name='unique_user_override_system',
            ),
            models.CheckConstraint(check=models.Q(mode__in=['add', 'remove']), name='user_override_mode'),
        ]

    def clean(self):
        super().clean()
        from .scoped_permissions import validate_user_override
        validate_user_override(self.permission, self.company_id)

    def __str__(self):
        return f"{self.user_id}: {self.mode} {self.permission_id} @ {self.company_id or '-'}"
