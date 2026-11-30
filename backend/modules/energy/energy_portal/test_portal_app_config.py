import shutil
import tempfile
from pathlib import Path

from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from settings_core.models import SystemSetting
from settings_core.services import clear_setting_cache


class PortalAppConfigAndApkTests(TestCase):
    def setUp(self):
        clear_setting_cache()
        cache.clear()
        self.client = APIClient()
        self.temp_dir = tempfile.mkdtemp()

    def tearDown(self):
        clear_setting_cache()
        shutil.rmtree(self.temp_dir, ignore_errors=True)

    def _publish_apk(self):
        apk_dir = Path(self.temp_dir) / 'mobile' / 'apk'
        apk_dir.mkdir(parents=True, exist_ok=True)
        (apk_dir / 'enerhub-portal.apk').write_bytes(b'PORTAL_APK_BYTES')

    def test_config_empty_until_apk_published(self):
        with override_settings(MEDIA_ROOT=self.temp_dir):
            res = self.client.get('/api/portal/config/')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['android_download_url'], '')
        self.assertEqual(res.headers.get('Cache-Control'), 'no-store')

    def test_config_points_only_to_own_download_endpoint(self):
        self._publish_apk()
        with override_settings(MEDIA_ROOT=self.temp_dir):
            res = self.client.get('/api/portal/config/')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['android_download_url'], '/api/portal/app/android/')

    def test_config_ignores_any_external_url_setting(self):
        SystemSetting.objects.create(key='portal_app_download_url', value='https://evil.example/app.apk')
        with override_settings(MEDIA_ROOT=self.temp_dir):
            res = self.client.get('/api/portal/config/')
        self.assertEqual(res.data['android_download_url'], '')

    def test_portal_apk_download_has_its_own_limit(self):
        self._publish_apk()
        with override_settings(MEDIA_ROOT=self.temp_dir):
            codes = []
            for _ in range(31):
                res = self.client.get('/api/portal/app/android/')
                codes.append(res.status_code)
                if hasattr(res, 'close'):
                    res.close()
        self.assertEqual(codes[:30], [200] * 30)
        self.assertEqual(codes[30], 429)

    def test_portal_apk_download_missing_gives_404(self):
        with override_settings(MEDIA_ROOT=self.temp_dir):
            res = self.client.get('/api/portal/app/android/')
            self.assertEqual(res.status_code, 404)

    def test_portal_apk_download_streams_file(self):
        apk_dir = Path(self.temp_dir) / 'mobile' / 'apk'
        apk_dir.mkdir(parents=True, exist_ok=True)
        (apk_dir / 'enerhub-portal.apk').write_bytes(b'PORTAL_APK_BYTES')

        with override_settings(MEDIA_ROOT=self.temp_dir):
            res = self.client.get('/api/portal/app/android/')
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.headers.get('Content-Type'), 'application/vnd.android.package-archive')
            self.assertEqual(res.headers.get('Cache-Control'), 'no-store')
            self.assertIn('enerhub-portal.apk', res.headers.get('Content-Disposition', ''))
            if hasattr(res, 'close'):
                res.close()

    def test_cors_allows_https_localhost_for_portal(self):
        res = self.client.options(
            '/api/portal/auth/challenge/',
            HTTP_ORIGIN='https://localhost',
            HTTP_ACCESS_CONTROL_REQUEST_METHOD='POST',
            HTTP_ACCESS_CONTROL_REQUEST_HEADERS='authorization,content-type,x-app-version,x-app-platform',
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.headers.get('Access-Control-Allow-Origin'), 'https://localhost')
