"""رمز کردن کلیدهای سامانه‌های خارجی با Fernet؛ کلید رمز از SECRET_KEY ساخته می‌شود."""
import base64
import hashlib
import json

from cryptography.fernet import Fernet
from django.conf import settings


def _fernet() -> Fernet:
    digest = hashlib.sha256(b'integrations-secrets:' + settings.SECRET_KEY.encode()).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_json(data: dict) -> str:
    payload = json.dumps(data or {}, ensure_ascii=False).encode('utf-8')
    return _fernet().encrypt(payload).decode('ascii')


def decrypt_json(token: str) -> dict:
    """متن رمزشده را باز می‌کند؛ روی متن خالی یا خراب `{}` می‌دهد و هرگز خطا نمی‌دهد."""
    if not token:
        return {}
    try:
        raw = _fernet().decrypt(str(token).encode('ascii'))
        data = json.loads(raw.decode('utf-8'))
    except Exception:
        return {}
    return data if isinstance(data, dict) else {}
