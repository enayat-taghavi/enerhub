"""
اتصال به وب‌سرویس کاروران.

انتخاب انتقال با تنظیم KARVAR_BACKEND: «simulator» (پیش‌فرض؛ آزمون‌ها و محیط آزمایشی) یا «real» (فقط سرور اصلی).
تماس واقعی submit-key، verify-otp و resend-otp به مشترک واقعی پیامک می‌فرستد و اشتراک را سه روز قفل می‌کند؛
پس پیش‌فرض همیشه شبیه‌ساز است.
"""
import sys
import threading

from .. import conf
from .client import HttpTransport, KarvarClient, OutboundLimiter, clear_token_cache  # noqa: F401
from .errors import KarvarError, message_for  # noqa: F401

_LOCK = threading.Lock()
_SIMULATOR = None
_LIMITER = None


def backend_name() -> str:
    return 'real' if conf.get('KARVAR_BACKEND') == 'real' else 'simulator'


def _running_tests() -> bool:
    return len(sys.argv) > 1 and sys.argv[1] == 'test'


def get_transport():
    global _SIMULATOR
    if backend_name() == 'real':
        if _running_tests():
            # آزمون‌ها هرگز به کاروران واقعی نمی‌روند، حتی اگر .env روی real باشد
            raise RuntimeError('KARVAR_BACKEND=real is not allowed while running tests')
        return HttpTransport(conf.get('KARVAR_BASE_URL'))
    with _LOCK:
        if _SIMULATOR is None:
            from .simulator import SimulatorTransport
            _SIMULATOR = SimulatorTransport()
        return _SIMULATOR


def get_limiter() -> OutboundLimiter:
    """یک محدودکننده برای کل پروسه: همه‌ی کاربران ما از یک نشانی IP به کاروران می‌روند."""
    global _LIMITER
    with _LOCK:
        if _LIMITER is None:
            _LIMITER = OutboundLimiter(conf.get('KARVAR_OUTBOUND_PER_SECOND'))
        return _LIMITER


def build_client(username: str, password: str, cache_key: str = '') -> KarvarClient:
    return KarvarClient(get_transport(), username, password, cache_key=cache_key, limiter=get_limiter())
