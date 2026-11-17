"""
احراز هویت مشترک: نشست با توکن تصادفی در سرآیند «Authorization: Subscriber <توکن>».

- فقط روی نماهای api/portal/ به کار می‌رود. توکن مشترک در نماهای کارکنان پذیرفته نیست (کلاس پیش‌فرض هسته فقط
  JWT با «Bearer» را می‌شناسد) و JWT کارمند هم اینجا پذیرفته نیست.
- فقط درهم sha256 توکن ذخیره می‌شود؛ نشست با هر استفاده تمدید می‌شود (هر بار حداکثر یک نوشتن در ساعت).
"""
import hashlib
import secrets
from datetime import timedelta

from django.utils import timezone
from rest_framework.authentication import BaseAuthentication, get_authorization_header
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.permissions import BasePermission

from energy import conf

from .models import SubscriberAccount, SubscriberSession

KEYWORD = 'Subscriber'
TOKEN_BYTES = 32
TOKEN_MAX_LEN = 100
SLIDE_EVERY = timedelta(hours=1)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode('utf-8')).hexdigest()


def session_lifetime() -> timedelta:
    return timedelta(days=int(conf.get('PORTAL_SESSION_DAYS')))


def open_session(account: SubscriberAccount, user_agent: str = '') -> tuple[str, SubscriberSession]:
    token = secrets.token_urlsafe(TOKEN_BYTES)
    now = timezone.now()
    session = SubscriberSession.objects.create(
        account=account, token_hash=hash_token(token), created_at=now, last_used_at=now,
        expires_at=now + session_lifetime(), user_agent=(user_agent or '')[:200])
    return token, session


class SubscriberTokenAuthentication(BaseAuthentication):
    def authenticate(self, request):
        parts = get_authorization_header(request).split()
        if not parts or parts[0].lower() != KEYWORD.lower().encode():
            return None
        if len(parts) != 2 or len(parts[1]) > TOKEN_MAX_LEN:
            raise AuthenticationFailed('نشست نامعتبر است؛ دوباره وارد شوید.', code='session_invalid')
        try:
            token = parts[1].decode('ascii')
        except UnicodeDecodeError:
            raise AuthenticationFailed('نشست نامعتبر است؛ دوباره وارد شوید.', code='session_invalid')
        now = timezone.now()
        session = (SubscriberSession.objects.select_related('account')
                   .filter(token_hash=hash_token(token), revoked_at__isnull=True, expires_at__gt=now).first())
        if session is None or not session.account.is_active:
            raise AuthenticationFailed('نشست به پایان رسیده است؛ دوباره وارد شوید.', code='session_expired')
        if now - session.last_used_at >= SLIDE_EVERY:
            SubscriberSession.objects.filter(pk=session.pk, revoked_at__isnull=True).update(
                last_used_at=now, expires_at=now + session_lifetime())
        return session.account, session

    def authenticate_header(self, request):
        return KEYWORD


class IsSubscriber(BasePermission):
    message = 'برای این کار وارد پرتال شوید.'

    def has_permission(self, request, view):
        return isinstance(request.user, SubscriberAccount) and isinstance(request.auth, SubscriberSession)
