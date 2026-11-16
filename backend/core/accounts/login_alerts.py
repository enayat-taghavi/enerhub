# -*- coding: utf-8 -*-
"""
اعلان «ورود از دستگاه تازه» به خودِ کاربر (همهٔ دستگاه‌هایش: اعلان درون‌برنامه، وب‌سوکت و پوش).

دستگاه «آشنا» = ورود موفق قبلی همین کاربر با همان مدل دستگاه و همان مرورگر/سیستم‌عامل.
شمارهٔ نسخه‌ها از user agent برداشته می‌شود تا به‌روزرسانی ماهانهٔ مرورگر اعلان نسازد.
اولین ورودِ یک حساب اعلان ندارد (دستگاه دیگری نیست که خبردار شود).
"""
import logging
import re

logger = logging.getLogger(__name__)

MY_DEVICES_URL = '/app/my-devices'
NOTIFICATION_TYPE = 'new_device_login'
_HISTORY_LIMIT = 300


def device_signature(user_agent, device_model) -> tuple:
    ua = re.sub(r'[\d._]+', '', (user_agent or '').lower())
    ua = re.sub(r'\s+', ' ', ua).strip()
    return ua, (device_model or '').strip().lower()


def notify_if_new_device(user, *, user_agent, device_model, ip_address) -> bool:
    """پیش از ثبت لاگ ورود موفقِ فعلی صدا زده می‌شود. خطا هرگز ورود را نمی‌شکند."""
    try:
        from .models import UserLoginLog
        history = list(
            UserLoginLog.objects.filter(user=user, status='SUCCESS')
            .order_by('-created_at')
            .values_list('user_agent', 'device_model')[:_HISTORY_LIMIT]
        )
        if not history:
            return False
        current = device_signature(user_agent, device_model)
        if current in {device_signature(ua, dm) for ua, dm in history}:
            return False

        label = (device_model or '').strip()[:80] or 'دستگاه ناشناخته'
        where = f' (نشانی {ip_address})' if ip_address else ''
        from notifications.services import notify_users
        notify_users(
            [user.id],
            title='ورود از دستگاه تازه',
            message=f'با حساب شما از «{label}»{where} وارد شدند. اگر شما نبودید، رمز خود را عوض کنید.',
            notification_type=NOTIFICATION_TYPE,
            target_model='UserDeviceSession',
            url=MY_DEVICES_URL,
        )
        return True
    except Exception:
        logger.exception('[login_alerts] new-device notification failed (user=%s)', getattr(user, 'pk', None))
        return False
