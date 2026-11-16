# -*- coding: utf-8 -*-
"""
ورود، تمدید نشست و تنظیمات عمومی نباید از سهمیهٔ روزانهٔ anon (۲۰۰ در روز برای هر IP) مصرف کنند؛
کاربران یک دفتر پشت یک IP مشترک‌اند (رخداد soft، ۱۵ نوامبر ۲۰۲۶).
"""
from django.core.cache import cache
from rest_framework.test import APITestCase
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import CustomUser

ANON_DAILY_LIMIT = 200


class SharedIpAuthThrottleTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.user = CustomUser.objects.create_user(username='throttle_user', password='Str0ng!Pass#1')

    def tearDown(self):
        cache.clear()

    def test_refresh_beyond_anon_daily_limit_is_not_throttled(self):
        for _ in range(ANON_DAILY_LIMIT + 5):
            response = self.client.post('/api/auth/refresh/', {'refresh': 'not-a-token'}, format='json')
            self.assertEqual(response.status_code, 401)
        refresh = str(RefreshToken.for_user(self.user))
        response = self.client.post('/api/auth/refresh/', {'refresh': refresh}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertIn('access', response.data)

    def test_login_and_public_config_work_after_anon_quota_is_used_up(self):
        for _ in range(ANON_DAILY_LIMIT + 5):
            self.assertEqual(self.client.get('/api/public/config/').status_code, 200)
        response = self.client.post(
            '/api/auth/login/', {'username': 'throttle_user', 'password': 'Str0ng!Pass#1'}, format='json')
        self.assertEqual(response.status_code, 200)

    def test_refresh_still_has_a_per_minute_ceiling(self):
        statuses = {
            self.client.post('/api/auth/refresh/', {'refresh': 'not-a-token'}, format='json').status_code
            for _ in range(305)
        }
        self.assertIn(429, statuses)
