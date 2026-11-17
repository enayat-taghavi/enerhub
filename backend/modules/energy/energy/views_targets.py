"""
API فهرست مشترکین هدف (api/energy/targets/، مرحله‌ی د۲ تا د۵).

- ورود فایل: مجوز import_energy_targets. مدیر کل پشت حصار نوشتن ماژول است (ورود فهرست کار خود شرکت است).
- فهرست، صفحه‌ی مشترک و داشبورد پوشش: مجوز view_energy_targets؛ خروجی اکسل: export_energy_targets.
- قلمرو و مجوز مثل views.py: شرکت جاری درخواست و مجوز بخشی در همان شرکت.
- ممیزی: هر بارگذاری، دیدن دسته، دیدن صفحه‌ی فهرست (فیلتر و شمار، بی خود ردیف‌ها)، دیدن مشترک و خروجی.
  داشبورد فقط شمار دارد و ممیزی نمی‌شود. پاسخ‌های دارای داده‌ی مشترک no-store هستند.
"""
from datetime import date

from django.http import FileResponse
from django.shortcuts import get_object_or_404
from rest_framework import serializers, status
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from . import target_exports, target_queries, targets
from .models import CONTRACT_CHOICES, EnrollmentRequest, TargetExportJob, TargetImportBatch, TargetSubscriber
from .views import EnergyPagination, ReadThrottle, _EnergyThrottle, audit, current_company, require_company_perm

PERM_IMPORT = 'import_energy_targets'
PERM_VIEW_TARGETS = 'view_energy_targets'
PERM_EXPORT_TARGETS = 'export_energy_targets'


class ImportThrottle(_EnergyThrottle):
    scope, rate = 'energy_target_import', '10/hour'


class ExportThrottle(_EnergyThrottle):
    scope, rate = 'energy_target_export', '10/hour'


def _no_store(response):
    response['Cache-Control'] = 'no-store'
    return response


class BatchSerializer(serializers.ModelSerializer):
    contract_display = serializers.CharField(source='get_contract_display')
    status_display = serializers.CharField(source='get_status_display')
    created_by_name = serializers.SerializerMethodField()

    class Meta:
        model = TargetImportBatch
        fields = ('id', 'contract', 'contract_display', 'file_name', 'file_size', 'status', 'status_display',
                  'progress', 'attempts', 'rows_total', 'rows_ok', 'rows_error', 'warnings_count',
                  'targets_created', 'targets_updated', 'targets_unchanged', 'consumption_created',
                  'consumption_updated', 'consumption_unchanged', 'unknown_columns', 'error_message',
                  'created_by_name', 'created_at', 'started_at', 'finished_at')

    def get_created_by_name(self, obj):
        user = obj.created_by
        return (user.get_full_name() or user.username) if user else ''


class BatchDetailSerializer(BatchSerializer):
    class Meta(BatchSerializer.Meta):
        fields = BatchSerializer.Meta.fields + ('errors',)


class UploadSerializer(serializers.Serializer):
    contract = serializers.ChoiceField(choices=CONTRACT_CHOICES,
                                       error_messages={'invalid_choice': 'قرارداد نامعتبر است.'})
    file = serializers.FileField(error_messages={'required': 'فایل اکسل را انتخاب کنید.'})

    def validate_file(self, value):
        if value.size > targets.MAX_UPLOAD_BYTES:
            raise ValidationError(f'حجم فایل بیش از {targets.MAX_UPLOAD_BYTES // (1024 * 1024)} مگابایت است.')
        if not value.name.lower().endswith('.xlsx'):
            raise ValidationError('فقط فایل اکسل با پسوند xlsx پذیرفته می‌شود.')
        return value


class TargetImportListView(APIView):
    permission_classes = [IsAuthenticated]

    def get_throttles(self):
        return [ImportThrottle() if self.request.method == 'POST' else ReadThrottle()]

    def get(self, request):
        company = current_company(request)
        require_company_perm(request, company, PERM_IMPORT)
        qs = TargetImportBatch.objects.filter(company=company).select_related('created_by')
        paginator = EnergyPagination()
        # فهرست دسته‌ها داده‌ی مشترک ندارد (نام فایل و شمارنده‌ها) و صفحه آن را هنگام ورود مدام می‌خواند؛
        # دیدن ردیف‌های خطادار (شماره اشتراک) در جزئیات ممیزی می‌شود.
        page = paginator.paginate_queryset(qs, request, view=self)
        response = paginator.get_paginated_response(BatchSerializer(page, many=True).data)
        # دسته‌ی در جریان جدا از صفحه‌بندی، تا کارت پیشرفت در هر صفحه‌ی سابقه دیده شود
        active = qs.filter(status__in=TargetImportBatch.ACTIVE_STATUSES).first()
        response.data['active'] = BatchSerializer(active).data if active else None
        return response

    def post(self, request):
        company = current_company(request)
        require_company_perm(request, company, PERM_IMPORT)
        data = UploadSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        upload = data.validated_data['file']
        try:
            batch = targets.create_batch(company, request.user, data.validated_data['contract'], upload.name,
                                         upload.chunks())
        except targets.ActiveImportExists:
            return Response({'detail': 'یک فایل دیگر در حال ورود است؛ پس از پایان آن دوباره بفرستید.',
                             'code': 'IMPORT_IN_PROGRESS'}, status=status.HTTP_409_CONFLICT)
        except targets.ImportFileError as exc:
            raise ValidationError({'file': str(exc)})
        previous = (TargetImportBatch.objects.filter(company=company, file_sha256=batch.file_sha256,
                                                     status=TargetImportBatch.STATUS_DONE)
                    .exclude(pk=batch.pk).values_list('pk', flat=True).first())
        audit(request, 'CREATE', company, 'TARGET_IMPORT_UPLOAD', target=batch,
              extra={'contract': batch.contract, 'file_size': batch.file_size, 'sha256': batch.file_sha256,
                     'same_as_batch': previous})
        targets.start_in_background(batch.pk)
        body = BatchSerializer(batch).data
        body['same_file_batch'] = previous
        return Response(body, status=status.HTTP_202_ACCEPTED)


class TargetImportDetailView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [ReadThrottle]

    def get(self, request, pk):
        company = current_company(request)
        require_company_perm(request, company, PERM_IMPORT)
        batch = get_object_or_404(TargetImportBatch.objects.select_related('created_by'), pk=pk, company=company)
        audit(request, 'VIEW', company, 'TARGET_IMPORT_VIEW', target=batch)
        return Response(BatchDetailSerializer(batch).data)


# ---------------------------------------------------------------- مشترکین هدف و پوشش (د۳ تا د۵)

def _filtered(request, company):
    try:
        return target_queries.filtered_targets(company, request.query_params)
    except target_queries.FilterError as exc:
        raise ValidationError({exc.args[0]: exc.args[1]})



class TargetRowSerializer(serializers.ModelSerializer):
    contract_display = serializers.CharField(source='get_contract_display')
    area_kind_display = serializers.CharField(source='get_area_kind_display')
    registration = serializers.CharField()

    class Meta:
        model = TargetSubscriber
        fields = ('id', 'keyno', 'name', 'contract', 'contract_display', 'region_code', 'region_name',
                  'usage_code', 'usage_type', 'area_kind', 'area_kind_display', 'last_reading', 'registration')


class TargetDetailSerializer(TargetRowSerializer):
    class Meta(TargetRowSerializer.Meta):
        fields = TargetRowSerializer.Meta.fields + (
            'mobile', 'village', 'read_frequency', 'address', 'unit_count', 'meter_capacity', 'max_hourly',
            'activity_type', 'floor_area', 'support_org', 'gas_status', 'bill_id', 'zone', 'consumption_start',
            'created_at', 'updated_at')


class TargetListView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [ReadThrottle]

    def get(self, request):
        company = current_company(request)
        require_company_perm(request, company, PERM_VIEW_TARGETS)
        qs, applied = _filtered(request, company)
        paginator = EnergyPagination()
        page = paginator.paginate_queryset(qs, request, view=self)
        audit(request, 'VIEW', company, 'TARGET_LIST',
              extra={'filters': applied, 'page': paginator.page.number, 'count': paginator.page.paginator.count})
        return _no_store(paginator.get_paginated_response(TargetRowSerializer(page, many=True).data))


class TargetOptionsView(APIView):
    """ناحیه‌ها و نوع‌های مصرف فهرست برای فیلترها (فقط شمار، بی داده‌ی مشترک)"""
    permission_classes = [IsAuthenticated]
    throttle_classes = [ReadThrottle]

    def get(self, request):
        company = current_company(request)
        require_company_perm(request, company, PERM_VIEW_TARGETS)
        return Response(target_queries.filter_options(company))


class TargetDetailView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [ReadThrottle]

    def get(self, request, pk):
        company = current_company(request)
        require_company_perm(request, company, PERM_VIEW_TARGETS)
        target = get_object_or_404(
            target_queries.with_registration(TargetSubscriber.objects.filter(company=company)), pk=pk)
        body = TargetDetailSerializer(target).data
        body['consumptions'] = [
            {'year': y, 'month': m, 'volume_m3': str(v)}
            for y, m, v in target.consumptions.order_by('year', 'month').values_list('year', 'month', 'volume_m3')]
        requests = (EnrollmentRequest.objects.filter(company=company, subscription__keyno=target.keyno)
                    .order_by('-requested_at', '-id')[:20])
        body['requests'] = [
            {'id': r.id, 'status': r.status, 'status_display': r.get_status_display(), 'channel': r.channel,
             'requested_at': r.requested_at, 'verified_at': r.verified_at} for r in requests]
        audit(request, 'VIEW', company, 'TARGET_VIEW', target=target)
        return _no_store(Response(body))


class CoverageView(APIView):
    """شاخص ۱ پیوست ۳ قرارداد؛ until (تاریخ میلادی YYYY-MM-DD) برای گزارش شش‌ماهه"""
    permission_classes = [IsAuthenticated]
    throttle_classes = [ReadThrottle]

    def get(self, request):
        company = current_company(request)
        require_company_perm(request, company, PERM_VIEW_TARGETS)
        raw = (request.query_params.get('until') or '').strip()
        until = None
        if raw:
            try:
                until = date.fromisoformat(raw[:10])
            except ValueError:
                until = None
            if until is None or not 2000 <= until.year <= 2100:
                raise ValidationError({'until': 'تاریخ نامعتبر است.'})
        return Response(target_queries.coverage(company, until))


class ExportJobSerializer(serializers.ModelSerializer):
    status_display = serializers.CharField(source='get_status_display')
    file_available = serializers.SerializerMethodField()

    class Meta:
        model = TargetExportJob
        fields = ('id', 'status', 'status_display', 'progress', 'total_rows', 'rows_written', 'file_size',
                  'error_message', 'created_at', 'finished_at', 'file_available')

    def get_file_available(self, obj):
        return obj.status == TargetExportJob.STATUS_DONE and obj.file_removed_at is None and bool(obj.file_path)


def _own_job(request, company, pk):
    """هر کاربر فقط خروجی‌های خودش را در شرکت جاری می‌بیند (فایل رونوشت داده‌ی مشترک است)."""
    return get_object_or_404(TargetExportJob, pk=pk, company=company, created_by=request.user)


class TargetExportListView(APIView):
    """
    POST: کار خروجی اکسل با همان فیلترهای فهرست (۲۰۲)؛ GET: پنج خروجی آخر کاربر در شرکت جاری.
    ممیزی هنگام ساخت (فیلتر و شمار) و هنگام دانلود.
    """
    permission_classes = [IsAuthenticated]

    def get_throttles(self):
        return [ExportThrottle() if self.request.method == 'POST' else ReadThrottle()]

    def get(self, request):
        company = current_company(request)
        require_company_perm(request, company, PERM_EXPORT_TARGETS)
        jobs = TargetExportJob.objects.filter(company=company, created_by=request.user)[:5]
        return Response(ExportJobSerializer(jobs, many=True).data)

    def post(self, request):
        company = current_company(request)
        require_company_perm(request, company, PERM_EXPORT_TARGETS)
        params = request.data if hasattr(request.data, 'get') else {}
        try:
            job, applied = target_exports.create_job(company, request.user, params)
        except target_queries.FilterError as exc:
            raise ValidationError({exc.args[0]: exc.args[1]})
        except target_exports.ExportInProgress:
            return Response({'detail': 'خروجی قبلی شما هنوز در حال ساخت است.', 'code': 'EXPORT_IN_PROGRESS'},
                            status=status.HTTP_409_CONFLICT)
        audit(request, 'EXPORT', company, 'TARGET_EXPORT', target=job,
              extra={'filters': applied, 'count': job.total_rows})
        target_exports.start_in_background(job.pk)
        return Response(ExportJobSerializer(job).data, status=status.HTTP_202_ACCEPTED)


class TargetExportDetailView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [ReadThrottle]

    def get(self, request, pk):
        company = current_company(request)
        require_company_perm(request, company, PERM_EXPORT_TARGETS)
        return Response(ExportJobSerializer(_own_job(request, company, pk)).data)


class TargetExportDownloadView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [ReadThrottle]

    def get(self, request, pk):
        company = current_company(request)
        require_company_perm(request, company, PERM_EXPORT_TARGETS)
        job = _own_job(request, company, pk)
        if job.status != TargetExportJob.STATUS_DONE:
            return Response({'detail': 'فایل هنوز آماده نیست.', 'code': 'EXPORT_NOT_READY'},
                            status=status.HTTP_409_CONFLICT)
        path = target_exports.file_of(job) if job.file_path and job.file_removed_at is None else None
        if path is None or not path.is_file():
            return Response({'detail': 'فایل این خروجی پاک شده است؛ دوباره خروجی بگیرید.', 'code': 'EXPORT_GONE'},
                            status=status.HTTP_410_GONE)
        audit(request, 'EXPORT', company, 'TARGET_EXPORT_DOWNLOAD', target=job, extra={'count': job.rows_written})
        response = FileResponse(path.open('rb'), as_attachment=True, filename=f'energy_targets_{job.pk}.xlsx',
                                content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        return _no_store(response)
