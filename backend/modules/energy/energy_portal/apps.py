from django.apps import AppConfig


class EnergyPortalConfig(AppConfig):
    """
    پرتال مشترکین (api/portal/): حساب، ورود با کد پیامکی و نشست مشترک.

    مشترک کاربر هسته نیست (قاعده‌ی سخت ۷): جدول، توکن، کلاس احراز هویت و پیشوند API جدا دارد و هرگز در
    فهرست کاربران یا مخاطبان چت نمی‌آید. این اپ بخشی از ماژول energy است و فقط به اپ energy وابسته است.
    """
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'energy_portal'
    verbose_name = 'پرتال مشترکین گاز'

    def ready(self):
        # کاوه‌نگار (پیامک کد ورود) در صفحه‌ی «سامانه‌های خارجی» هسته
        from . import integration  # noqa: F401
