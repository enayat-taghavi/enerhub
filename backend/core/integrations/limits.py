"""سقف روزانهٔ تماس‌های پولی (کل برنامه و هر کاربر). جواب‌های حافظه جزو سقف نیستند."""
from datetime import datetime, time

from django.utils import timezone

from .models import IntegrationCall


class LimitReached(Exception):
    def __init__(self, message_fa: str):
        super().__init__(message_fa)
        self.message_fa = message_fa


PROGRAM_CAP_MSG = 'سقف روزانهٔ استعلام برنامه پر شده'
USER_CAP_MSG = 'سقف روزانهٔ استعلام شما پر شده'


def today_start():
    """نیمه‌شب امروز به وقت محلی (Asia/Tehran)."""
    return timezone.make_aware(datetime.combine(timezone.localdate(), time.min))


def paid_today(provider: str, user=None) -> int:
    qs = IntegrationCall.objects.filter(provider=provider, charged=True, created_at__gte=today_start())
    if user is not None:
        qs = qs.filter(user_id=getattr(user, 'pk', user))
    return qs.count()


def check_caps(config, user) -> None:
    """پیش از تماس پولی؛ سقف ۰ یعنی هیچ تماس پولی مجاز نیست."""
    if paid_today(config.code) >= config.daily_cap:
        raise LimitReached(PROGRAM_CAP_MSG)
    if user is not None and getattr(user, 'pk', None):
        if paid_today(config.code, user) >= config.user_daily_cap:
            raise LimitReached(USER_CAP_MSG)
