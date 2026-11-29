"""
نشانی‌های API سامانه‌های خارجی (طرح بخش ۵.۶).

- admin/...: فقط مدیر کل (is_superuser یا admin_all).
- jibit/...: کاربران واردشده با اجازهٔ استعلام در شرکت همان درخواست.
"""
from datetime import date

from django.db.models import Q
from rest_framework import status
from rest_framework.permissions import BasePermission, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.audit_utils import log_audit_event
from platform_core.registry import company_of

from . import registry
from .config import CONNECTION_FIELDS, get_config, preview_config, secrets_state, update_config
from .limits import LimitReached
from .models import IntegrationCall
from .permissions import can_refresh, can_use, is_platform_admin
from .providers.jibit import services as jibit
from .providers.jibit.errors import JibitError

NO_PERMISSION_MSG = 'اجازهٔ استعلام بانکی ندارید'
ADMIN_ONLY_MSG = 'فقط مدیر کل به این بخش دسترسی دارد'
COMPANY_REQUIRED_MSG = 'شناسهٔ شرکت لازم است'
USER_ORIGINS = ('form', 'batch', 'tool')

_JIBIT_STATUS = {
    'not_found': status.HTTP_404_NOT_FOUND,
    'invalid': status.HTTP_400_BAD_REQUEST,
    'blocked': 422,
    'limit': status.HTTP_429_TOO_MANY_REQUESTS,
}


def _error_response(exc):
    if isinstance(exc, JibitError):
        code = _JIBIT_STATUS.get(exc.category, status.HTTP_502_BAD_GATEWAY)
        return Response({'detail': exc.message_fa, 'code': exc.code, 'category': exc.category}, status=code)
    if isinstance(exc, jibit.IntegrationDisabled):
        return Response({'detail': exc.message_fa}, status=status.HTTP_409_CONFLICT)
    if isinstance(exc, LimitReached):
        return Response({'detail': exc.message_fa}, status=status.HTTP_429_TOO_MANY_REQUESTS)
    if isinstance(exc, ValueError):
        return Response({'detail': str(exc) or 'ورودی نامعتبر است'}, status=status.HTTP_400_BAD_REQUEST)
    raise exc


def _bad(detail):
    return Response({'detail': detail}, status=status.HTTP_400_BAD_REQUEST)


def _forbidden(detail=NO_PERMISSION_MSG):
    return Response({'detail': detail}, status=status.HTTP_403_FORBIDDEN)


def _int_or_none(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _body(request):
    return request.data if isinstance(request.data, dict) else {}


# ─── مدیر کل ───────────────────────────────────────────────────────────────────────────────────

class IsPlatformAdmin(BasePermission):
    message = ADMIN_ONLY_MSG

    def has_permission(self, request, view):
        return is_platform_admin(request.user)


class _AdminView(APIView):
    permission_classes = [IsAuthenticated, IsPlatformAdmin]

    def _spec_or_404(self, code):
        spec = registry.get(code)
        if spec is None:
            return None, Response({'detail': 'سامانه پیدا نشد'}, status=status.HTTP_404_NOT_FOUND)
        return spec, None


def _iso(value):
    return value.isoformat() if value else None


def _settings_payload(config, spec):
    updated_by = config.updated_by
    return {
        'code': spec.code,
        'label_fa': spec.label_fa,
        'description_fa': spec.description_fa,
        'enabled': config.enabled,
        'base': config.base,
        'base_labels': dict(spec.base_labels),
        'default_bases': dict(spec.default_bases),
        'bases': dict(config.bases or {}),
        'fake_mode': config.fake_mode,
        'daily_cap': config.daily_cap,
        'user_daily_cap': config.user_daily_cap,
        'secret_fields': [{'name': n, 'label_fa': label} for n, label in spec.secret_fields],
        'secrets': secrets_state(config, spec),
        'last_test_at': _iso(config.last_test_at),
        'last_test_ok': config.last_test_ok,
        'last_test_message': config.last_test_message,
        'updated_at': _iso(config.updated_at),
        'updated_by_name': (updated_by.get_full_name() or updated_by.username) if updated_by else '',
    }


class AdminProvidersView(_AdminView):
    def get(self, request):
        items = []
        for spec in registry.all_providers():
            config = get_config(spec.code)
            counts = jibit.today_counts(spec.code)
            items.append({
                'code': spec.code,
                'label_fa': spec.label_fa,
                'description_fa': spec.description_fa,
                'enabled': config.enabled,
                'fake_mode': config.fake_mode,
                'base': config.base,
                'base_label': spec.base_labels.get(config.base, config.base),
                'last_test_at': _iso(config.last_test_at),
                'last_test_ok': config.last_test_ok,
                'last_test_message': config.last_test_message,
                'today': {'paid': counts['paid'], 'cached': counts['cached']},
            })
        return Response({'results': items})


class AdminSettingsView(_AdminView):
    def get(self, request, code):
        spec, missing = self._spec_or_404(code)
        if missing:
            return missing
        return Response(_settings_payload(get_config(code), spec))

    def post(self, request, code):
        spec, missing = self._spec_or_404(code)
        if missing:
            return missing
        config = get_config(code)
        try:
            update_config(config, _body(request), request.user)
        except ValueError as exc:
            return _bad(str(exc))
        config.refresh_from_db()
        return Response(_settings_payload(config, spec))


class AdminTestConnectionView(_AdminView):
    def post(self, request, code):
        spec, missing = self._spec_or_404(code)
        if missing:
            return missing
        config = get_config(code)
        if spec.test_connection is None:
            return _bad('این سامانه آزمایش اتصال ندارد')
        data = _body(request)
        # مقدارهای اتصالِ فرم (ذخیره‌نشده): فقط در حافظه آزمایش می‌شوند و هیچ چیز ذخیره نمی‌شود
        preview = any(key in data for key in CONNECTION_FIELDS)
        if preview:
            try:
                preview_config(config, data)
            except ValueError as exc:
                return _bad(str(exc))
        ok, message = spec.test_connection(config, save_result=not preview)
        return Response({
            'ok': ok,
            'message': message,
            'last_test_at': None if preview else _iso(config.last_test_at),
            'preview': preview,
        })


class AdminUsageView(_AdminView):
    def get(self, request, code):
        spec, missing = self._spec_or_404(code)
        if missing:
            return missing
        if spec.usage is None:
            return Response({})
        return Response(spec.usage(get_config(code)))


def _mask(value):
    text = str(value or '')
    if len(text) <= 4:
        return '*' * len(text)
    return '*' * (len(text) - 4) + text[-4:]


_ORDERING = ('created_at', 'duration_ms', 'price_rials')


class AdminCallsView(_AdminView):
    def get(self, request):
        params = request.query_params
        qs = IntegrationCall.objects.select_related('company', 'user')

        for param, field in (('provider', 'provider'), ('outcome', 'outcome'), ('kind', 'kind'), ('origin', 'origin')):
            value = (params.get(param) or '').strip()
            if value:
                qs = qs.filter(**{field: value})
        for param, field in (('company', 'company_id'), ('user', 'user_id')):
            raw = params.get(param)
            if raw not in (None, ''):
                number = _int_or_none(raw)
                if number is None:
                    return _bad('فیلتر نامعتبر است')
                qs = qs.filter(**{field: number})
        for param, lookup in (('date_from', 'created_at__date__gte'), ('date_to', 'created_at__date__lte')):
            raw = params.get(param)
            if raw:
                try:
                    qs = qs.filter(**{lookup: date.fromisoformat(raw.strip())})
                except ValueError:
                    return _bad('تاریخ نامعتبر است')
        search = (params.get('search') or '').strip()
        if search:
            qs = qs.filter(Q(track_id__icontains=search))

        ordering = (params.get('ordering') or '-created_at').strip()
        if ordering.lstrip('-') not in _ORDERING:
            ordering = '-created_at'
        qs = qs.order_by(ordering, '-id')

        page = _int_or_none(params.get('page')) or 1
        page_size = min(_int_or_none(params.get('page_size')) or 50, 200)
        count = qs.count()
        start = (page - 1) * page_size
        results = []
        for call in qs[start:start + page_size]:
            user = call.user
            results.append({
                'id': call.id,
                'provider': call.provider,
                'company_id': call.company_id,
                'company_name': call.company.name if call.company_id and call.company else '',
                'user_id': call.user_id,
                'user_name': (user.get_full_name() or user.username) if user else '',
                'kind': call.kind,
                'value': _mask(call.value),
                'outcome': call.outcome,
                'error_code': call.error_code,
                'charged': call.charged,
                'price_rials': call.price_rials,
                'track_id': call.track_id,
                'duration_ms': call.duration_ms,
                'origin': call.origin,
                'created_at': _iso(call.created_at),
            })
        return Response({'count': count, 'results': results})


# ─── کاربران (جیبیت) ───────────────────────────────────────────────────────────────────────────

class JibitStatusView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        company_id = _int_or_none(request.query_params.get('company_id'))
        if company_id is None:
            return _bad(COMPANY_REQUIRED_MSG)
        config = get_config(jibit.PROVIDER)
        if not config.enabled:
            return Response({'enabled': False, 'fake_mode': False, 'can_use': False, 'can_refresh': False})
        use = can_use(request.user, company_id)
        return Response({
            'enabled': True,
            'fake_mode': config.fake_mode,
            'can_use': use,
            'can_refresh': bool(use and can_refresh(request.user, company_id)),
        })


class JibitLookupView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        data = _body(request)
        company_id = _int_or_none(data.get('company_id'))
        if company_id is None:
            return _bad(COMPANY_REQUIRED_MSG)
        kind = data.get('kind')
        if kind not in ('iban', 'card'):
            return _bad('نوع استعلام نامعتبر است')
        value = data.get('value')
        if not isinstance(value, str) or not value.strip() or len(value) > 64:
            return _bad('شبا یا شمارهٔ کارت لازم است')
        origin = data.get('origin') or 'form'
        if origin not in USER_ORIGINS:
            return _bad('منبع استعلام نامعتبر است')
        refresh = data.get('refresh', False)
        if not isinstance(refresh, bool):
            return _bad('مقدار نامعتبر است')
        expected_name = data.get('expected_name')
        if expected_name is not None and not isinstance(expected_name, str):
            return _bad('مقدار نامعتبر است')
        expected_name = (expected_name or '').strip()[:200] or None

        if not can_use(request.user, company_id):
            return _forbidden()
        if refresh and not can_refresh(request.user, company_id):
            return _forbidden()
        try:
            result = jibit.lookup(
                kind, value, user=request.user, company_id=company_id, origin=origin,
                refresh=refresh, expected_name=expected_name,
            )
        except (JibitError, jibit.IntegrationDisabled, LimitReached, ValueError) as exc:
            return _error_response(exc)
        return Response(result)


class JibitCachedView(APIView):
    """
    فقط جواب ذخیره‌شدهٔ استعلام (بی تماس با جیبیت، بی هزینه و بی سابقه) برای نشان دادن «استعلام‌شده یا نه»
    در صفحه‌ها. همان اجازهٔ استعلام لازم است؛ استعلام خاموش = بی جواب.
    """
    permission_classes = [IsAuthenticated]

    def post(self, request):
        data = _body(request)
        company_id = _int_or_none(data.get('company_id'))
        if company_id is None:
            return _bad(COMPANY_REQUIRED_MSG)
        kind = data.get('kind')
        if kind not in ('iban', 'card'):
            return _bad('نوع استعلام نامعتبر است')
        value = data.get('value')
        if not isinstance(value, str) or not value.strip() or len(value) > 64:
            return _bad('شبا یا شمارهٔ کارت لازم است')
        expected_name = data.get('expected_name')
        if expected_name is not None and not isinstance(expected_name, str):
            return _bad('مقدار نامعتبر است')
        expected_name = (expected_name or '').strip()[:200] or None

        if not can_use(request.user, company_id):
            return _forbidden()
        if not get_config(jibit.PROVIDER).enabled:
            return Response({'result': None})
        return Response({'result': jibit.cached_result(kind, value, expected_name=expected_name)})


class JibitMatchNationalCodeView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        data = _body(request)
        company_id = _int_or_none(data.get('company_id'))
        if company_id is None:
            return _bad(COMPANY_REQUIRED_MSG)
        for field in ('iban', 'national_code', 'birth_date'):
            value = data.get(field)
            if not isinstance(value, str) or not value.strip() or len(value) > 64:
                return _bad('شبا، کد ملی و تاریخ تولد لازم است')
        if not can_refresh(request.user, company_id):
            return _forbidden()
        try:
            result = jibit.match_national_code(
                data['iban'], data['national_code'], data['birth_date'],
                user=request.user, company_id=company_id, origin='form',
            )
        except (JibitError, jibit.IntegrationDisabled, LimitReached, ValueError) as exc:
            return _error_response(exc)
        return Response(result)


class JibitAcknowledgeView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        data = _body(request)
        entity_type = data.get('entity_type')
        entity_id = data.get('entity_id')
        if not isinstance(entity_type, str) or not entity_type.strip() or len(entity_type) > 60:
            return _bad('نوع رکورد لازم است')
        if isinstance(entity_id, bool) or not isinstance(entity_id, (int, str)) or not str(entity_id).strip() \
                or len(str(entity_id)) > 64:
            return _bad('شناسهٔ رکورد لازم است')
        warnings = data.get('warnings') or []
        if not isinstance(warnings, list) or not all(isinstance(w, str) for w in warnings):
            return _bad('فهرست هشدارها نامعتبر است')
        note = data.get('note') or ''
        if not isinstance(note, str):
            return _bad('مقدار نامعتبر است')

        entity_type = entity_type.strip()
        request_company = _int_or_none(data.get('company_id'))
        company_id = company_of(entity_type, entity_id)
        if company_id is None:
            return Response({'detail': 'رکورد پیدا نشد'}, status=status.HTTP_404_NOT_FOUND)
        if request_company is not None and request_company != company_id:
            return _forbidden()
        if not can_use(request.user, company_id):
            return _forbidden()
        log_audit_event(
            module='integrations',
            action='bank_warning_accepted',
            target_model=entity_type,
            target_object_id=entity_id,
            company_id=company_id,
            user=request.user,
            details={'warnings': [w[:300] for w in warnings[:10]], 'note': note[:300]},
        )
        return Response({'ok': True})
