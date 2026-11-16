"""
اعلان داخل برنامهٔ رویداد کار (ص۱ تا ص۶ طرح ۲.۴، ق۵).

گیرندهٔ وب‌سوکت (realtime.on_task_event) پیش از فرستادن، با create_for_event برای هر گیرندهٔ رویداد یک ردیف
Notification می‌سازد (یک bulk_create) و FCM را پس از commit زمان‌بندی می‌کند. رویدادهای «برداشته شد»، «انجام
شد» خود اقدام‌کننده و لغو به دست ثبت‌کننده ردیف نمی‌سازند (فقط کارتابل را تازه می‌کنند). هشدار مدیر کل و
«خبر به بالاتر» بی‌دارندهٔ رتبهٔ بالاتر برای هر مدیر کل فعال ردیف می‌سازند.

شمار پرس‌وجو به شمار گیرندگان وابسته نیست: کاربران فعال، ردیف‌های جانشین، نام اصلی‌ها و دلیل عودت یا رد هر
کدام حداکثر یک پرس‌وجو.
"""
from django.contrib.auth import get_user_model

from . import events

NOTIFICATION_TYPE = 'workflow_task'
TARGET_MODEL = 'WorkflowInstance'
MY_TASKS_URL = '/app/my-tasks'

TITLES_FA = {
    events.RECEIVED: 'کار تازه در کارتابل شما',
    events.REMINDER: 'یادآوری: کاری منتظر اقدام شماست',
    events.ESCALATION: 'کاری بیش از مدت مجاز منتظر مانده است',
    events.SUPERUSER_ALERT: 'کاری بی‌دریافت‌کننده مانده است',
    events.WAITING: 'سندی منتظر تعیین نفر است',
    events.RETURNED: 'سند شما برای اصلاح عودت شد',
    events.REJECTED: 'سند شما رد شد',
}
COMPLETED_TITLE_FA = 'گردش سند شما پایان یافت'
REFERRAL_DONE_TITLE_FA = 'ارجاع شما انجام شد'
REFERRAL_DECLINED_TITLE_FA = 'گیرنده کار شما را نپذیرفت'
REFERRAL_TRACK = 'referral'
REFERRAL_KIND_FA = {'refer': 'ارجاع', 'inform': 'برای اطلاع'}
INSTRUCTION_PREVIEW = 200

# رویدادهایی که به دارندهٔ کار باز می‌رسند (آدرس «کارهای من» و متن «به جانشینی از …»)
TASK_HOLDER_KINDS = (events.RECEIVED, events.REMINDER)
CREATOR_KINDS = (events.RETURNED, events.REJECTED)
# بسته شدن شاخهٔ ارجاع برای ارجاع‌دهنده (پاسخ یا دلیل در متن)
REFERRER_KINDS = (events.DONE, events.DECLINED)


def _is_referral(event) -> bool:
    return event.get('track') == REFERRAL_TRACK


def title_for(event) -> str:
    """عنوان اعلان رویداد، یا '' اگر این رویداد ردیف اعلان نمی‌سازد (ص۲)."""
    kind = event.get('kind')
    if kind == events.DONE:
        # پایان گردش (بی کار) برای ثبت‌کننده، و بسته شدن شاخهٔ ارجاع برای ارجاع‌دهنده (ر۱۳ طرح ۲.۳-و)؛
        # «انجام شد» کار مرحله و خود اقدام‌کننده نه
        if event.get('task_id') is None:
            return COMPLETED_TITLE_FA
        return REFERRAL_DONE_TITLE_FA if _is_referral(event) else ''
    if kind == events.DECLINED:
        return REFERRAL_DECLINED_TITLE_FA if _is_referral(event) else ''
    return TITLES_FA.get(kind, '')


def _spec(event):
    from .registry import workflow_specs
    try:
        return workflow_specs().get(event.get('workflow_key'))
    except Exception:
        return None


def document_url(route: str, entity_id, company_id=None) -> str:
    """نشانی سند در گردش‌کار به‌همراه شناسه و پارامتر شرکت در صورت وجود."""
    url = route.replace('{id}', str(entity_id))
    # ?cid= شرکت سند: باز کردن اعلان زیر شرکت فعال دیگر، اول به همان شرکت می‌رود (openInCompany)
    if company_id:
        url = f"{url}{'&' if '?' in url else '?'}cid={company_id}"
    return url


def _url(event, spec) -> str:
    kind = event.get('kind')
    if kind in CREATOR_KINDS or kind in REFERRER_KINDS:
        if spec is not None and event.get('entity_id') is not None:
            return document_url(spec.route, event['entity_id'], event.get('company_id'))
        return ''
    return MY_TASKS_URL


def _body(event, spec, instance_title) -> str:
    wf_title = spec.title_fa if spec is not None else ''
    doc = f'«{instance_title}»' if instance_title else ''
    text = ': '.join(p for p in (wf_title, doc) if p) or 'سند'
    step = spec.step(event.get('step_key')) if spec is not None else None
    if step is not None and event.get('kind') not in CREATOR_KINDS and event.get('kind') not in REFERRER_KINDS:
        text = f'{text} — مرحلهٔ «{step.title_fa}»'
    return text


def _recipients(event) -> list:
    """شناسهٔ کاربران فعال گیرندهٔ ردیف اعلان، مرتب و یکتا."""
    User = get_user_model()
    if events.goes_to_superusers(event):
        qs = User.objects.filter(is_active=True, is_superuser=True)
    else:
        ids = {int(u) for u in event.get('user_ids') or () if u}
        if event.get('kind') in REFERRER_KINDS and _is_referral(event) and event.get('actor_id'):
            ids.discard(int(event['actor_id']))  # «انجام شد» و «نمی‌توانم» ارجاع فقط برای ارجاع‌دهنده
        if not ids:
            return []
        qs = User.objects.filter(is_active=True, pk__in=ids)
    return sorted(qs.values_list('pk', flat=True))


def _behalf_names(event, user_ids) -> dict:
    """{user_id: 'نام اصلی، …'} برای کسانی که کار را فقط از راه ردیف جانشین دارند (ص۳)."""
    if event.get('kind') not in TASK_HOLDER_KINDS or not event.get('task_id') or not user_ids:
        return {}
    from .models import WorkflowTaskRecipient
    from .substitutes import person
    rows = list(WorkflowTaskRecipient.objects.filter(task_id=event['task_id'], user_id__in=user_ids)
                .select_related('on_behalf_of').only('user_id', 'on_behalf_of'))
    principals = {r.user_id for r in rows if r.on_behalf_of_id is None}
    names = {}
    for r in rows:
        if r.on_behalf_of_id is None or r.user_id in principals:
            continue
        names.setdefault(r.user_id, set()).add(person(r.on_behalf_of)['name'])
    return {uid: '، '.join(sorted(n)) for uid, n in names.items()}


def _reason(event) -> str:
    """دلیل آخرین عودت یا رد همین نمونه (ق۷: دلیل اجباری است)."""
    from .models import WorkflowStep
    action = WorkflowStep.RETURN if event.get('kind') == events.RETURNED else WorkflowStep.REJECT
    row = (WorkflowStep.objects.filter(instance_id=event.get('instance_id'), action=action)
           .order_by('-at', '-id').values_list('reason', flat=True).first())
    return (row or '').strip()


def _instance_title(event) -> str:
    from .models import WorkflowInstance
    summary = (WorkflowInstance.objects.filter(pk=event.get('instance_id'))
               .values_list('summary', flat=True).first()) or {}
    title = summary.get('title') if isinstance(summary, dict) else None
    return str(title).strip() if title else ''


def _referral_body(event, body) -> str:
    """ر۱۳: نوع ارجاع و دستور (تا ۲۰۰ نویسه) برای گیرنده؛ پاسخ کوتاه برای ارجاع‌دهنده در «انجام شد»."""
    from .models import WorkflowTask
    row = (WorkflowTask.objects.filter(pk=event.get('task_id'))
           .values_list('step_kind', 'instruction', 'reply').first())
    if row is None:
        return body
    kind, instruction, reply = row
    text = f'{body} — {REFERRAL_KIND_FA.get(kind, kind)}'
    closing = event.get('kind') in REFERRER_KINDS
    extra = (reply if closing else instruction) or ''
    extra = ' '.join(extra.split())
    if len(extra) > INSTRUCTION_PREVIEW:
        extra = extra[:INSTRUCTION_PREVIEW - 1] + '…'
    if extra:
        label = ('دلیل' if event.get('kind') == events.DECLINED else 'پاسخ') if closing else 'دستور'
        text = f'{text} — {label}: {extra}'
    return text


WAIT_NO_HOLDER_FA = 'برای نقش این مرحله کسی تعیین نشده است. نفری با این نقش تعیین کنید.'
# بند ۵ کاربر (طرح نبودن نفر، بند ۴-۳)
WAIT_CREATOR_ONLY_FA = ('تنها دارندهٔ این نقش ثبت‌کنندهٔ سند است. تنظیم «ایجادکننده می‌تواند سند خودش را تأیید کند» '
                        'را روشن کنید یا نفر دومی با این نقش تعیین کنید.')


def _waiting_hint(event) -> str:
    """راهنمای خبر انتظار بر پایهٔ wait_reason کار (یک پرس‌وجو)."""
    from .models import WorkflowTask
    reason = WorkflowTask.objects.filter(pk=event.get('task_id')).values_list('wait_reason', flat=True).first()
    return WAIT_CREATOR_ONLY_FA if reason == WorkflowTask.WAIT_CREATOR_ONLY else WAIT_NO_HOLDER_FA


def create_for_event(event) -> dict:
    """
    ساخت ردیف‌های اعلان یک رویداد کار و زمان‌بندی FCM. خروجی {user_id: Notification}؛ رویدادی که اعلان ندارد {}.
    فراخواننده خطا را می‌گیرد؛ این تابع هرگز داخل تراکنش موتور اجرا نمی‌شود (پس از commit).
    """
    title = title_for(event)
    if not title:
        return {}
    user_ids = _recipients(event)
    if not user_ids:
        return {}
    spec = _spec(event)
    body = _body(event, spec, _instance_title(event))
    if event.get('kind') in CREATOR_KINDS:
        reason = _reason(event)
        if reason:
            body = f'{body} — دلیل: {reason}'
    if _is_referral(event) and event.get('kind') in TASK_HOLDER_KINDS + REFERRER_KINDS:
        body = _referral_body(event, body)
    if event.get('kind') == events.WAITING:
        body = f'{body} — {_waiting_hint(event)}'
    behalf = _behalf_names(event, user_ids)
    url = _url(event, spec)

    from notifications.services import create_notifications
    created = create_notifications(
        user_ids,
        title=title,
        message=body,
        message_for={uid: f'{body} (به جانشینی از {names})' for uid, names in behalf.items()},
        notification_type=NOTIFICATION_TYPE,
        target_model=TARGET_MODEL,
        target_id=str(event.get('instance_id') or ''),
        url=url,
        active_only=False,  # _recipients فقط کاربران فعال را برمی‌گرداند
    )
    return {n.recipient_id: n for n in created}
