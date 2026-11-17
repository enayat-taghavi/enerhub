from unittest.mock import patch
from django.contrib.auth import get_user_model
from django.test import TestCase
from accounts.middleware import get_user_valid_roles_for_app, get_current_active_app
from platform_core.registry import (
    audit_scope_keys,
    build_user_token_scopes,
    normalize_ws_app_scope,
    resolve_default_active_app,
    app_code_to_module,
    module_scope_codes,
    default_module,
    ModuleSpec,
)


# ماژول‌های ساختگی: این آزمون‌ها منطق رجیستری را می‌سنجند و به هیچ ماژول نصب‌شده‌ای وابسته نیستند.
# آلفا ماژول ساده است (کد توکن همان کد ماژول)؛ بتا کد توکن جدا، نام مستعار و کلید دامنهٔ ممیزی دارد.
# همین بررسی‌ها با مقدار واقعی ماژول‌ها در integration_tests/test_module_spec_auth_fields.py است.
ALPHA = ModuleSpec(code='alpha', title_fa='آلفا', default_priority=20, active_priority=10)
BETA = ModuleSpec(
    code='beta', title_fa='بتا', aliases=('beta_alias',), allowed_app_code='beta_app',
    scope_codes=('beta_app', 'beta_alias'), audit_scope_keys=('beta_key_one', 'beta_key_two'),
    default_priority=10, active_priority=20,
)
FAKE_MODULES = {'alpha': ALPHA, 'beta': BETA}


class PlatformCoreRegistryTests(TestCase):
    def setUp(self):
        # کاتالوگ و رجیستری هر دو فقط دو ماژول ساختگی را دارند (هر دو «نصب‌شده»)
        for target in ('platform_core.module_catalog.MODULE_CATALOG', 'platform_core.registry._REGISTRY'):
            patcher = patch.dict(target, FAKE_MODULES, clear=True)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_audit_scope_keys_reads_from_catalog_when_uninstalled(self):
        """
        در پروفایل تک‌ماژول (عدم حضور ماژول در _REGISTRY)، audit_scope_keys
        همچنان باید از MODULE_CATALOG کلیدهای دامنه ممیزی را برگرداند تا
        .exclude(...) در AuditLogViewSet خالی نشود.
        """
        with patch.dict('platform_core.registry._REGISTRY', {'alpha': ALPHA}, clear=True):
            keys = audit_scope_keys('beta')
            self.assertEqual(keys, ('beta_key_one', 'beta_key_two'))

    def test_normalize_ws_app_scope(self):
        cases = [
            ('alpha', 'alpha'),
            ('beta_app', 'beta_app'),
            ('beta_alias', 'beta_app'),
            ('beta', 'beta_app'),
            ('operations', None),
            (None, None),
            ('Alpha', None),
            ('unknown', None),
        ]
        for inp, expected in cases:
            with self.subTest(app_code=inp):
                self.assertEqual(normalize_ws_app_scope(inp), expected)

    def test_resolve_default_active_app(self):
        self.assertEqual(resolve_default_active_app(['beta_app']), 'beta_app')
        self.assertEqual(resolve_default_active_app(['alpha']), 'alpha')
        self.assertEqual(resolve_default_active_app(['alpha', 'beta_app']), 'alpha')
        self.assertEqual(resolve_default_active_app([]), 'beta_app')

    def test_build_user_token_scopes_for_normal_user(self):
        User = get_user_model()
        user = User.objects.create_user(
            username='test_normal_registry_user',
            password='Password123!',
            email='test_normal@test.com'
        )
        scopes = build_user_token_scopes(user)
        self.assertEqual(set(scopes.keys()), {'beta_app', 'alpha'})
        self.assertEqual(scopes['beta_app'], get_user_valid_roles_for_app(user, 'beta_alias'))
        self.assertEqual(scopes['alpha'], get_user_valid_roles_for_app(user, 'alpha'))

    def test_app_code_and_scope_codes_fallback_to_catalog_when_uninstalled(self):
        with patch.dict('platform_core.registry._REGISTRY', {'alpha': ALPHA}, clear=True):
            self.assertEqual(app_code_to_module('beta_alias'), 'beta')
            self.assertEqual(module_scope_codes('beta'), ('beta_app', 'beta_alias'))

    def test_resolve_default_active_app_active_priority(self):
        zeta_spec = ModuleSpec(code='zeta', title_fa='زتا', allowed_app_code='zeta', active_priority=5)
        with patch.dict('platform_core.module_catalog.MODULE_CATALOG', {'zeta': zeta_spec}):
            self.assertEqual(resolve_default_active_app(['zeta', 'alpha']), 'zeta')

    def test_get_current_active_app_outside_request_equals_default_module(self):
        self.assertEqual(get_current_active_app(), default_module())
