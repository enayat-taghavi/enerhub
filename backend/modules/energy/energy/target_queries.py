"""
پرس‌وجوهای مشترکین هدف و پوشش (مرحله‌ی د۳ و د۴).

پیوند مشترک هدف و اشتراک ثبت‌شده از راه (شرکت، شماره اشتراک) است و ستون تازه ندارد. «تحت پوشش» یعنی
اشتراکی که دست‌کم یک درخواست ثبت «تأییدشده» دارد (شاخص ۱ پیوست ۳ قرارداد: تحت پوشش ÷ دامنه‌ی قرارداد).
ثبت‌شده‌ی بیرون از فهرست در کسر شاخص نیست و جدا شمرده می‌شود. همه‌ی پرس‌وجوها به یک شرکت محدودند.
"""
from datetime import datetime, time, timedelta

from django.db.models import Case, CharField, Count, Exists, F, Max, OuterRef, Q, Value, When
from django.utils import timezone

from .karvar.normalize import normalize_keyno
from .models import CONTRACT_CHOICES, EnrollmentRequest, Subscription, TargetSubscriber

REG_COVERED, REG_PENDING, REG_NONE = 'covered', 'pending', 'none'
REGISTRATION_CHOICES = (
    (REG_COVERED, 'تحت پوشش'),
    (REG_PENDING, 'درخواست در جریان'),
    (REG_NONE, 'ثبت‌نشده'),
)
AREA_VALUES = ('urban', 'rural')
SEARCH_MAX = 50
FILTER_KEYS = ('contract', 'region', 'usage', 'area', 'registration', 'search')


class FilterError(ValueError):
    """فیلتر نامعتبر؛ args[0] نام فیلد و args[1] پیام فارسی"""


def until_bound(until):
    """آغاز روز بعدِ تاریخ «تا تاریخ» به وقت محلی؛ تأییدِ پیش از آن شمرده می‌شود."""
    if until is None:
        return None
    return timezone.make_aware(datetime.combine(until + timedelta(days=1), time.min))


def _verified(until=None, **outer):
    qs = EnrollmentRequest.objects.filter(status=EnrollmentRequest.STATUS_VERIFIED, **outer)
    bound = until_bound(until)
    return qs.filter(verified_at__lt=bound) if bound else qs


def with_registration(qs, until=None):
    """ستون‌های is_covered، is_pending و registration برای هر مشترک هدف (پیوند با شرکت و شماره اشتراک)."""
    outer = {'company': OuterRef('company'), 'subscription__keyno': OuterRef('keyno')}
    pending = EnrollmentRequest.objects.filter(status=EnrollmentRequest.STATUS_PENDING, **outer)
    return qs.annotate(
        is_covered=Exists(_verified(until, **outer)),
        is_pending=Exists(pending),
    ).annotate(registration=Case(
        When(is_covered=True, then=Value(REG_COVERED)),
        When(is_pending=True, then=Value(REG_PENDING)),
        default=Value(REG_NONE), output_field=CharField()))


def _text(params, name) -> str:
    """مقدار فیلتر به‌صورت متن؛ بدنه‌ی JSON ممکن است عدد یا فهرست بفرستد"""
    raw = params.get(name)
    if raw is None:
        return ''
    if not isinstance(raw, (str, int)) or isinstance(raw, bool):
        raise FilterError(name, 'مقدار فیلتر نامعتبر است.')
    return str(raw).strip()


def _int_param(params, name):
    raw = _text(params, name)
    if not raw:
        return None
    if not (raw.isascii() and raw.isdigit()) or len(raw) > 9:
        raise FilterError(name, 'مقدار فیلتر نامعتبر است.')
    return int(raw)


def filtered_targets(company, params):
    """
    فهرست مشترکین هدف یک شرکت با فیلترهای درخواست؛ (کوئری، فیلترهای پذیرفته‌شده برای ممیزی).
    هر فیلتر نامعتبر FilterError می‌دهد، نه نتیجه‌ی بی‌فیلتر.
    """
    qs = with_registration(TargetSubscriber.objects.filter(company=company))
    applied = {}
    contract = _text(params, 'contract')
    if contract:
        if contract not in dict(CONTRACT_CHOICES):
            raise FilterError('contract', 'قرارداد نامعتبر است.')
        qs = qs.filter(contract=contract)
        applied['contract'] = contract
    for name, field in (('region', 'region_code'), ('usage', 'usage_code')):
        value = _int_param(params, name)
        if value is not None:
            qs = qs.filter(**{field: value})
            applied[name] = value
    area = _text(params, 'area')
    if area:
        if area not in AREA_VALUES:
            raise FilterError('area', 'نوع محل نامعتبر است.')
        qs = qs.filter(area_kind=area)
        applied['area'] = area
    registration = _text(params, 'registration')
    if registration:
        if registration not in dict(REGISTRATION_CHOICES):
            raise FilterError('registration', 'وضعیت ثبت نامعتبر است.')
        qs = qs.filter(registration=registration)
        applied['registration'] = registration
    search = _text(params, 'search')[:SEARCH_MAX]
    if search:
        try:
            keyno = normalize_keyno(search)
        except ValueError:
            keyno = ''
        q = Q(name__icontains=search) | Q(address__icontains=search)
        if keyno:
            q |= Q(keyno__startswith=keyno)
        qs = qs.filter(q)
        applied['search'] = True        # متن جستجو در ممیزی نمی‌آید (ممکن است نام یا نشانی باشد)
    return qs.order_by('keyno'), applied


def filter_options(company):
    """ناحیه‌ها و نوع‌های مصرف موجود در فهرست شرکت، برای فیلترها."""
    base = TargetSubscriber.objects.filter(company=company)
    regions = (base.exclude(region_code=None).values('region_code')
               .annotate(name=Max('region_name'), count=Count('id')).order_by('region_code'))
    usages = (base.exclude(usage_code=None).values('usage_code')
              .annotate(name=Max('usage_type'), count=Count('id')).order_by('usage_code'))
    return {
        'regions': [{'code': r['region_code'], 'name': r['name'], 'count': r['count']} for r in regions],
        'usages': [{'code': u['usage_code'], 'name': u['name'], 'count': u['count']} for u in usages],
    }


def _percent(covered, total):
    return round(covered * 100 / total, 1) if total else None


UNKNOWN_LABEL = 'نامشخص'


def _rows(qs, key, name_field):
    """ردیف بی‌کد هم با برچسب «نامشخص» در پایان می‌آید تا جمع ردیف‌ها با کل شرکت یکی باشد."""
    rows = (qs.values(key).annotate(name=Max(name_field), targets=Count('id'),
                                    covered=Count('id', filter=Q(is_covered=True)))
            .order_by(F(key).asc(nulls_last=True)))
    return [{'code': r[key], 'name': (r['name'] or '') if r[key] is not None else UNKNOWN_LABEL,
             'targets': r['targets'], 'covered': r['covered'],
             'percent': _percent(r['covered'], r['targets'])} for r in rows]


def coverage(company, until=None):
    """
    شاخص ۱ برای کل شرکت، هر قرارداد، هر ناحیه و هر نوع مصرف؛ و شمار ثبت‌شده‌های بیرون از فهرست.
    با until فقط ثبت‌های تأییدشده تا پایان آن روز شمرده می‌شوند (گزارش شش‌ماهه).
    """
    outer = {'company': OuterRef('company'), 'subscription__keyno': OuterRef('keyno')}
    targets = TargetSubscriber.objects.filter(company=company).annotate(
        is_covered=Exists(_verified(until, **outer)))
    total = targets.aggregate(targets=Count('id'), covered=Count('id', filter=Q(is_covered=True)))
    by_contract = {r['contract']: r for r in targets.values('contract').annotate(
        targets=Count('id'), covered=Count('id', filter=Q(is_covered=True)))}
    contracts = []
    for code, label in CONTRACT_CHOICES:
        row = by_contract.get(code, {'targets': 0, 'covered': 0})
        contracts.append({'contract': code, 'label': label, 'targets': row['targets'], 'covered': row['covered'],
                          'percent': _percent(row['covered'], row['targets'])})
    in_list = TargetSubscriber.objects.filter(company=company, keyno=OuterRef('keyno'))
    outside = (Subscription.objects.filter(company=company)
               .filter(Exists(_verified(until, subscription=OuterRef('pk'))))
               .exclude(Exists(in_list)).count())
    return {
        'until': until.isoformat() if until else None,
        'total': {**total, 'percent': _percent(total['covered'], total['targets'])},
        'contracts': contracts,
        'regions': _rows(targets, 'region_code', 'region_name'),
        'usages': _rows(targets, 'usage_code', 'usage_type'),
        'registered_outside': outside,
    }
