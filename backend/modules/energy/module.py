"""
مشخصات ماژول بهینه‌سازی مصرف گاز (energy) — مانیفست رسمی ماژول بک‌اند
"""
from platform_core.registry import ModuleSpec

ENERGY_SPEC = ModuleSpec(
    code='energy',
    title_fa='بهینه‌سازی مصرف گاز',
    # energy_portal: پرتال مشترکین (حساب، ورود پیامکی و نشست جدا از کاربران هسته؛ قاعده‌ی سخت ۷)
    django_apps=('energy.apps.EnergyConfig', 'energy_portal.apps.EnergyPortalConfig'),
    api_prefixes=('api/energy/', 'api/portal/'),
    permission_markers=(
        'accounts.view_sys_energy',
    ),
    roles=('operator', 'supervisor', 'manager'),
    url_includes=(
        ('api/energy/', 'energy.urls'),
        ('api/portal/', 'energy_portal.urls'),
        # حساب پیامک پرتال، از پنل کارکنان (JWT کارمند)
        ('api/energy/portal-sms/', 'energy_portal.staff_urls'),
    ),
    audit_modules=(
        ('energy', 'بهینه‌سازی مصرف گاز'),
    ),
)

MODULE_SPEC = ENERGY_SPEC
SPEC = ENERGY_SPEC

# مجوزهای سفارشی این ماژول روی accounts.CustomUser در قالب اعلام طرح ۲.۲ (ت۱، ت۲، ت۳، ت۶).
# هسته ردیف‌های Permission ماژول نصب‌شده را در post_migrate می‌سازد (فقط ایجاد، هرگز حذف) و فهرست کامل،
# دسته‌ها و بسته‌های پیش‌فرض نقش‌ها را از همین اعلام به فرانت می‌دهد؛ فرانت ماژول قالب جدید
# permissionGroup، shortPermissionNames و rolePresets ندارد (نگهبان ۵۷ / module_coupling_scan می‌سنجد).

# دسته‌ها (اختیاری): menu کلید مبهمی است که فرانت به آیتم منوی همین ماژول نگاشت می‌کند، یا None.
ENERGY_PERMISSION_CATEGORIES = (
    {'key': 'main', 'label_fa': 'بهینه‌سازی مصرف گاز', 'order': 10, 'menu': None},
)

PERMISSION_CATEGORIES = ENERGY_PERMISSION_CATEGORIES

# هر مجوز:
#   scope='section': «کجا» فقط از انتساب کاربر به شرکت/پروژه/بخش می‌آید (ق۶)؛ بررسی با
#     accounts.scoped_permissions.can(user, code, section) / sections_where() / section_q()، نه has_perm سراسری (نگهبان ۵۸).
#     defaults: کلید نقش‌های انتساب (section_roles) که این مجوز در بستهٔ پیش‌فرض آن‌هاست.
#   scope='system' (پیش‌فرض): مجوز سامانه‌ای، فقط از نقش سامانه‌ای یا تیک مستقیم؛ defaults ندارد.
#   قالب قدیم ('code', 'نام') همچنان پذیرفته است و سامانه‌ای حساب می‌شود.
ENERGY_PERMISSIONS = (
    {'code': 'view_sys_energy', 'label_fa': 'بهینه‌سازی مصرف گاز', 'category': 'main',
     'scope': 'section', 'defaults': ('energy_member', 'energy_admin')},
    {'code': 'manage_energy_settings', 'label_fa': 'تنظیمات بهینه‌سازی مصرف گاز', 'category': 'main',
     'scope': 'section', 'defaults': ('energy_admin',)},
    {'code': 'register_energy_subscription', 'label_fa': 'ثبت اشتراک در کاروران', 'category': 'main',
     'scope': 'section', 'defaults': ('energy_member', 'energy_admin')},
    {'code': 'view_energy_requests', 'label_fa': 'دیدن درخواست‌های ثبت اشتراک', 'category': 'main',
     'scope': 'section', 'defaults': ('energy_member', 'energy_admin')},
    {'code': 'import_energy_targets', 'label_fa': 'ورود فهرست مشترکین هدف', 'category': 'main',
     'scope': 'section', 'defaults': ('energy_admin',)},
    {'code': 'view_energy_targets', 'label_fa': 'دیدن مشترکین هدف و پوشش', 'category': 'main',
     'scope': 'section', 'defaults': ('energy_member', 'energy_admin')},
    {'code': 'export_energy_targets', 'label_fa': 'خروجی اکسل مشترکین هدف', 'category': 'main',
     'scope': 'section', 'defaults': ('energy_admin',)},
)

PERMISSIONS = ENERGY_PERMISSIONS

# مدیر کل سامانه اشتراک ثبت و تأیید نمی‌کند (کار کسب‌وکار شرکت است)؛ تنظیم حساب کاروران و به‌روزرسانی
# فقط‌خواندنی وضعیت از کاروران برایش باز است (نگهبان ۶۰).
SUPERUSER_WRITE_FENCE = ('/api/energy/',)
SUPERUSER_WRITE_ALLOWLIST = (
    r'^/api/energy/karvar-account/$',
    r'^/api/energy/karvar-account/test/$',
    r'^/api/energy/portal-sms/$',
    r'^/api/energy/portal-sms/test/$',
    r'^/api/energy/enrollments/sync/$',
)
