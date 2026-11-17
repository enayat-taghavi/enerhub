"""
API ورود فهرست مشترکین هدف (api/energy/targets/imports/، مرحله‌ی د۲).

قلمرو و مجوز مثل views.py: شرکت جاری درخواست و مجوز بخشی import_energy_targets در همان شرکت. مدیر کل پشت
حصار نوشتن ماژول است (ورود فهرست کار خود شرکت است). هر بارگذاری و هر دیدن دسته در ممیزی ثبت می‌شود.
"""
from django.shortcuts import get_object_or_404
from rest_framework import serializers, status
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from . import targets
from .models import CONTRACT_CHOICES, TargetImportBatch
from .views import EnergyPagination, ReadThrottle, _EnergyThrottle, audit, current_company, require_company_perm

PERM_IMPORT = 'import_energy_targets'


class ImportThrottle(_EnergyThrottle):
    scope, rate = 'energy_target_import', '10/hour'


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
