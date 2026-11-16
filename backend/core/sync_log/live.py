"""
گام ۹ طرح آفلاین‌محور: نشانهٔ زندهٔ «دفتر تغییرها جلو رفت» (`sync_changed`).

هر ردیف تازهٔ دفتر (سند یا رویداد دسترسی) پس از commit یک رویداد کوچک می‌فرستد:
- ردیف سند: به کانال همان شرکت `company_{cid}_notifications`، با `company_id` و بیشترین `seq` همان تراکنش؛
- رویداد دسترسی کاربر (`owner_id`): به کانال شخصی `user_{uid}`، با `access: True` و بی `company_id`
  (کاربری که دسترسی‌اش رفته دیگر عضو کانال آن شرکت نیست و فیلتر شرکت مصرف‌کننده رویداد را می‌انداخت).

پی‌لود فقط شماره است، نه دادهٔ سند: کلاینت با دیدن شماره‌ای جلوتر از مکان‌نمای خودش `sync/pull` را صدا می‌زند
که دادهٔ هر کاربر را با فیلتر دسترسی همان کاربر می‌دهد. رویداد گم‌شده (افتادن پیام در Redis) چیزی را گم نمی‌کند:
رویداد بعدی یا اتصال دوباره همان pull را می‌اندازد. هرگز به `global_notifications` نمی‌رود.
رویدادهای یک تراکنش یکی می‌شوند (برای هر شرکت/کاربر یک پیام با بیشترین شماره).
"""
import logging
import threading

from django.db import transaction

logger = logging.getLogger(__name__)

EVENT_TYPE = 'sync_changed'
_local = threading.local()


def _flush_pending(conn):
    """آیا فراخوان _flush هنوز در صف پس از commit همین اتصال است (تراکنش برنگشته)."""
    for entry in getattr(conn, 'run_on_commit', None) or ():
        try:
            if entry[1] is _flush:
                return True
        except (TypeError, IndexError):
            continue
    return False


def _buffer():
    buf = getattr(_local, 'buf', None)
    # تراکنش پیشین برگشت (فراخوانش دور ریخته شد): یادداشت‌هایش رویداد نمی‌شوند
    if buf is not None and not _flush_pending(transaction.get_connection()):
        buf = None
    if buf is None:
        buf = _local.buf = {'company': {}, 'owner': {}}
    return buf


def note(company_id, seq, owner_id=None):
    """یک ردیف تازهٔ دفتر؛ ارسال پس از commit تراکنش جاری (بی تراکنش: همان دم)."""
    if not company_id and not owner_id:
        return
    buf = _buffer()
    bucket, key = (buf['owner'], int(owner_id)) if owner_id else (buf['company'], int(company_id))
    prev = bucket.get(key)
    bucket[key] = seq if prev is None or (seq is not None and seq > prev) else prev
    # هر یادداشت یک فراخوان پس از commit دارد؛ اولی همه را می‌فرستد و بقیه چیزی نمی‌یابند
    transaction.on_commit(_flush)


def live_messages(company_seqs, owner_seqs):
    """[(group, payload)]؛ تابع خالص برای آزمون."""
    out = []
    for cid, seq in sorted(company_seqs.items()):
        out.append((f'company_{cid}_notifications', {
            'type': 'send_notification', 'type_str': EVENT_TYPE, 'message': '', 'company_id': cid, 'seq': seq,
        }))
    for uid, seq in sorted(owner_seqs.items()):
        out.append((f'user_{uid}', {
            'type': 'send_notification', 'type_str': EVENT_TYPE, 'message': '', 'access': True,
            'user_id': uid, 'seq': seq,
        }))
    assert not any(group == 'global_notifications' for group, _ in out)
    return out


def _flush():
    buf = getattr(_local, 'buf', None)
    _local.buf = None
    if not buf or not (buf['company'] or buf['owner']):
        return
    messages = live_messages(buf['company'], buf['owner'])
    try:
        from channels.layers import get_channel_layer
        from asgiref.sync import async_to_sync
        channel_layer = get_channel_layer()
        if channel_layer is None:
            return
        for group, payload in messages:
            async_to_sync(channel_layer.group_send)(group, payload)
    except Exception as exc:  # رویداد زنده نباید ذخیرهٔ اصلی را بشکند
        logger.warning(f'[WebSocket] Error broadcasting sync_changed: {exc}')
