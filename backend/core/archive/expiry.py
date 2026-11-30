# -*- coding: utf-8 -*-
"""
یادآوری سررسید مدارک بایگانی (طرح Documents/Company_Archive/plan.md، گام ه).

قدم زمان‌بند `company_doc_expiry` هر دور: مدرک زنده (نه حذف‌شده، نه منسوخ) با تاریخ انقضا تا ۳۰ روز آینده.
مرحله‌ها: ۱ = ۳۰ روز یا کمتر مانده، ۲ = ۷ روز یا کمتر، ۳ = منقضی. فقط وقتی مرحلهٔ هدف از مرحلهٔ فعلی بالاتر است
یک اعلان می‌رود (مرحله‌های میانی پریده می‌شوند). مرحله با update شرطی روی مرحلهٔ قبلی گذاشته می‌شود تا دو اجرای
هم‌زمان یک اعلان را دو بار نفرستند. تغییر تاریخ انقضا مرحله را صفر می‌کند (CompanyDocumentViewSet.perform_update).

گیرنده‌ها: کاربران فعالی که در آن شرکت (فعال) سطح «نوشتن» بخش `docs_archive` دارند؛ برای مدرک محرمانه
سطح «نوشتن» بخش `docs_confidential`. ابرکاربر خودکار افزوده نمی‌شود.
"""
from datetime import timedelta

from django.db import transaction

NOTIFICATION_TYPE = 'archive_doc_expiry'
NOTICE_DAYS = 30
URGENT_DAYS = 7
STAGE_EXPIRED = 3
_FA_DIGITS = str.maketrans('0123456789', '۰۱۲۳۴۵۶۷۸۹')


def target_stage(expiry_date, today):
    days = (expiry_date - today).days
    if days < 0:
        return STAGE_EXPIRED
    if days <= URGENT_DAYS:
        return 2
    if days <= NOTICE_DAYS:
        return 1
    return 0


def _recipients(company_id, confidential, cache):
    """شناسهٔ کاربران گیرنده (کش در یک دور برای هر شرکت و نوع)."""
    key = (company_id, confidential)
    if key in cache:
        return cache[key]
    from companies.models import UserCompanyAccess
    from companies.permission_sections import normalize_levels
    section = 'docs_confidential' if confidential else 'docs_archive'
    ids = []
    for uid, raw in UserCompanyAccess.objects.filter(
        company_id=company_id, company__is_active=True, user__is_active=True,
    ).values_list('user_id', 'section_levels'):
        if normalize_levels(raw).get(section) == 'write':
            ids.append(uid)
    cache[key] = sorted(set(ids))
    return cache[key]


def _texts(doc, stage, today):
    from common.date_utils import format_to_shamsi_str
    date_fa = format_to_shamsi_str(doc.expiry_date).translate(_FA_DIGITS)
    days = (doc.expiry_date - today).days
    if stage == STAGE_EXPIRED:
        title = 'مدرک منقضی شد'
        message = f'«{doc.title}» در تاریخ {date_fa} منقضی شده است ({str(-days).translate(_FA_DIGITS)} روز گذشته).'
    elif days == 0:
        title = 'سررسید مدرک نزدیک است'
        message = f'«{doc.title}» امروز ({date_fa}) منقضی می‌شود.'
    else:
        title = 'سررسید مدرک نزدیک است'
        message = f'«{doc.title}» در تاریخ {date_fa} منقضی می‌شود ({str(days).translate(_FA_DIGITS)} روز مانده).'
    return title, message


def send_expiry_notices(today):
    """یک دور: اعلان مرحلهٔ تازهٔ هر مدرک؛ خروجی تعداد مدرک‌های اعلان‌شده."""
    from notifications.services import notify_users
    from .models import CompanyDocument

    candidates = (CompanyDocument.objects
                  .filter(is_superseded=False, expiry_date__isnull=False,
                          expiry_date__lte=today + timedelta(days=NOTICE_DAYS), expiry_notice_stage__lt=STAGE_EXPIRED)
                  .only('id', 'company_id', 'title', 'expiry_date', 'is_confidential', 'expiry_notice_stage')
                  .order_by('expiry_date', 'id'))
    cache, sent = {}, 0
    for doc in candidates.iterator():
        stage = target_stage(doc.expiry_date, today)
        if stage <= doc.expiry_notice_stage:
            continue
        with transaction.atomic():
            # برنده فقط یک اجرا: ردیف با همان مرحلهٔ قبلی و همان تاریخ انقضا (اگر در این فاصله عوض نشده)
            won = CompanyDocument.objects.filter(
                pk=doc.pk, expiry_notice_stage=doc.expiry_notice_stage, expiry_date=doc.expiry_date,
                is_superseded=False,
            ).update(expiry_notice_stage=stage)
            if not won:
                continue
            user_ids = _recipients(doc.company_id, doc.is_confidential, cache)
            if user_ids:
                title, message = _texts(doc, stage, today)
                notify_users(user_ids, title=title, message=message, notification_type=NOTIFICATION_TYPE,
                             target_model='CompanyDocument', target_id=doc.pk, url=f'/app/archive/{doc.pk}',
                             company_id=doc.company_id)
        sent += 1
    return sent


def scheduler_step(now, today):
    return send_expiry_notices(today)
