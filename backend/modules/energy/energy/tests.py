from django.test import TestCase


class EnergyModuleTests(TestCase):
    def test_module_registered_in_catalog(self):
        """راستی‌آزمایی بارگذاری ماژول در کاتالوگ پلتفرم"""
        from platform_core.module_catalog import MODULE_CATALOG
        self.assertIn('energy', MODULE_CATALOG)
        spec = MODULE_CATALOG['energy']
        self.assertEqual(spec.code, 'energy')

    def test_module_registered_in_registry(self):
        """راستی‌آزمایی ثبت ماژول در رجیستری قابلیت‌های هسته"""
        from platform_core.registry import get_module
        spec = get_module('energy')
        self.assertIsNotNone(spec)
        self.assertEqual(spec.code, 'energy')
