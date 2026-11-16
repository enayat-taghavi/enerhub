# -*- coding: utf-8 -*-
"""
سقف درخواست برای endpointهای بدون توکن که هر کاربر واقعی در کار عادی به آن‌ها نیاز دارد
(ورود، تمدید نشست، تنظیمات عمومی بوت، مانیفست موبایل).

این‌ها نباید از سهمیهٔ روزانهٔ `anon` مصرف کنند: کاربران یک دفتر پشت یک IP مشترک‌اند و با پر شدن آن
سهمیه، تمدید نشست ۴۲۹ می‌گرفت و همه از برنامه بیرون می‌افتادند (soft، ۱۵ نوامبر ۲۰۲۶).
هر کلاس سطل جدا و نرخ «در دقیقه» دارد؛ محافظت در برابر حدس رمز با axes است.
"""
from rest_framework.throttling import SimpleRateThrottle


class _PerIpRateThrottle(SimpleRateThrottle):
    """سطل جدا برای هر scope و هر IP؛ برخلاف AnonRateThrottle برای درخواست توکن‌دار هم همان سطل."""

    def get_cache_key(self, request, view):
        return self.cache_format % {'scope': self.scope, 'ident': self.get_ident(request)}


class AuthLoginRateThrottle(_PerIpRateThrottle):
    scope = 'auth_login'


class AuthRefreshRateThrottle(_PerIpRateThrottle):
    scope = 'auth_refresh'


class PublicBootRateThrottle(_PerIpRateThrottle):
    scope = 'public_boot'
