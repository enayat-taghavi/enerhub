"""
معمای محاسباتی (proof-of-work) پیش از هر درخواست کد ورود؛ کاملاً روی سرور خودمان، بی‌تصویر و بی‌سرویس بیرونی.

- سرور عدد تصادفی n را در بازه‌ی [0, max] برمی‌دارد و challenge = sha256(salt + n) را با امضای HMAC خودش می‌دهد؛
  n را نگه نمی‌دارد. مرورگر n را با جست‌وجو پیدا می‌کند (میانگین max/2 بار sha256).
- salt زمان انقضا را در خود دارد و امضا همه را می‌پوشاند؛ معمای کهنه یا دست‌خورده پذیرفته نمی‌شود.
- هر معما فقط یک کد ورود می‌سازد: challenge در LoginCode.challenge یکتا ذخیره می‌شود (login.py).
- جلوی آدم را نمی‌گیرد؛ فرستادن انبوه با اسکریپت را گران می‌کند. سقف‌های login.py همچنان برقرارند.
"""
import hashlib
import hmac
import re
import secrets
import time
from dataclasses import dataclass

from django.conf import settings

from energy import conf

ALGORITHM = 'SHA-256'
# فقط رقم ASCII (\d رقم فارسی را هم می‌گیرد) و fullmatch (با $ خط تازه‌ی پایانی هم پذیرفته می‌شد)
_SALT_RE = re.compile(r'[0-9a-f]{24}\.([0-9]{10})')
_HEX64_RE = re.compile(r'[0-9a-f]{64}')


class PowError(Exception):
    """معما نادرست، کهنه یا دست‌خورده است."""


@dataclass(frozen=True)
class Challenge:
    algorithm: str
    challenge: str
    salt: str
    signature: str
    max: int

    def as_dict(self):
        return {'algorithm': self.algorithm, 'challenge': self.challenge, 'salt': self.salt,
                'signature': self.signature, 'max': self.max}


def _max() -> int:
    return max(1, int(conf.get('PORTAL_POW_MAX')))


def _sign(challenge: str) -> str:
    key = f'energy_portal:pow:{settings.SECRET_KEY}'.encode('utf-8')
    return hmac.new(key, challenge.encode('ascii'), hashlib.sha256).hexdigest()


def _digest(salt: str, number: int) -> str:
    return hashlib.sha256(f'{salt}{number}'.encode('ascii')).hexdigest()


def make_challenge() -> Challenge:
    expires = int(time.time()) + int(conf.get('PORTAL_POW_TTL_SECONDS'))
    salt = f'{secrets.token_hex(12)}.{expires:010d}'
    limit = _max()
    challenge = _digest(salt, secrets.randbelow(limit + 1))
    return Challenge(ALGORITHM, challenge, salt, _sign(challenge), limit)


def check_solution(payload) -> str:
    """پاسخ درست ⇒ challenge (برای ثبت یک‌باره)؛ هر خطا ⇒ PowError."""
    if not isinstance(payload, dict):
        raise PowError('MISSING')
    challenge, salt, signature, number = (payload.get('challenge'), payload.get('salt'),
                                          payload.get('signature'), payload.get('number'))
    if not (isinstance(challenge, str) and isinstance(salt, str) and isinstance(signature, str)):
        raise PowError('MALFORMED')
    if not (_HEX64_RE.fullmatch(challenge) and _HEX64_RE.fullmatch(signature)):
        raise PowError('MALFORMED')
    match = _SALT_RE.fullmatch(salt)
    if match is None:
        raise PowError('MALFORMED')
    if isinstance(number, bool) or not isinstance(number, int) or not 0 <= number <= _max():
        raise PowError('MALFORMED')
    if not hmac.compare_digest(signature, _sign(challenge)):
        raise PowError('BAD_SIGNATURE')
    if int(match.group(1)) < int(time.time()):
        raise PowError('EXPIRED')
    if not hmac.compare_digest(challenge, _digest(salt, number)):
        raise PowError('WRONG_ANSWER')
    return challenge


def solve(data: dict) -> dict:
    """حل معما (برای آزمون‌ها و ابزارها)؛ مرورگر همین کار را در portal/pow.ts انجام می‌دهد."""
    for number in range(int(data['max']) + 1):
        if _digest(data['salt'], number) == data['challenge']:
            return {'challenge': data['challenge'], 'salt': data['salt'], 'signature': data['signature'],
                    'number': number}
    raise PowError('UNSOLVABLE')
