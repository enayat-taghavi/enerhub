"""
پایش سلامت (/api/accounts/health/): خانهٔ Redis باید خود Redis را پینگ کند (نه کش داخل پردازه)،
و خانهٔ وب‌سوکت باید یک پیام را واقعاً در لایهٔ کانال رفت‌وبرگشت دهد، روی نمونه‌ای جدا از نمونهٔ
مشترکی که سوکت‌های زنده از آن می‌خوانند.
"""
from unittest import mock

from channels.layers import get_channel_layer
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import CustomUser

URL = '/api/accounts/health/'
IN_MEMORY = {'default': {'BACKEND': 'channels.layers.InMemoryChannelLayer'}}


@override_settings(CHANNEL_LAYERS=IN_MEMORY, REDIS_URL=None)
class SystemHealthViewTests(TestCase):
    def setUp(self):
        self.user = CustomUser.objects.create_user('health_user', 'h@x.com', 'Pass-word-1')
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def get(self):
        res = self.client.get(URL)
        self.assertEqual(res.status_code, 200)
        return res.json()

    def test_requires_login(self):
        self.assertIn(APIClient().get(URL).status_code, (401, 403))

    def test_redis_not_configured_is_disabled_without_penalty(self):
        data = self.get()
        self.assertEqual(data['components']['redis']['status'], 'disabled')
        self.assertEqual(data['components']['websocket']['status'], 'healthy')
        self.assertEqual(data['components']['websocket']['layer_type'], 'InMemoryChannelLayer')
        self.assertEqual(data['health_score'], 100)

    @override_settings(REDIS_URL='redis://127.0.0.1:1/0')
    def test_unreachable_redis_is_unhealthy(self):
        data = self.get()
        self.assertEqual(data['components']['redis']['status'], 'unhealthy')
        self.assertNotIn('127.0.0.1', data['components']['redis']['message'])
        self.assertEqual(data['health_score'], 75)

    def test_layer_round_trip_failure_is_unhealthy(self):
        with mock.patch('channels.layers.InMemoryChannelLayer.receive', side_effect=RuntimeError('boom')):
            data = self.get()
        self.assertEqual(data['components']['websocket']['status'], 'unhealthy')
        self.assertEqual(data['health_score'], 85)

    def test_probe_does_not_use_the_shared_layer(self):
        shared = get_channel_layer()
        with mock.patch.object(shared, 'receive', side_effect=AssertionError('shared layer used')):
            data = self.get()
        self.assertEqual(data['components']['websocket']['status'], 'healthy')
