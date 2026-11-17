from django.urls import path
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from . import views, views_targets


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def ping_view(request):
    """بررسی سلامت و دسترسی اندپوینت‌های ماژول بهینه‌سازی مصرف گاز (فقط کاربر واردشده)"""
    return Response({'status': 'ok', 'module': 'energy', 'title': 'بهینه‌سازی مصرف گاز'})


urlpatterns = [
    path('ping/', ping_view, name='energy_ping'),
    path('karvar-account/', views.KarvarAccountView.as_view(), name='energy_karvar_account'),
    path('karvar-account/test/', views.KarvarAccountTestView.as_view(), name='energy_karvar_account_test'),
    path('enrollments/', views.EnrollmentListView.as_view(), name='energy_enrollments'),
    path('enrollments/sync/', views.EnrollmentSyncView.as_view(), name='energy_enrollments_sync'),
    path('enrollments/<int:pk>/', views.EnrollmentDetailView.as_view(), name='energy_enrollment_detail'),
    path('enrollments/<int:pk>/verify/', views.EnrollmentVerifyView.as_view(), name='energy_enrollment_verify'),
    path('enrollments/<int:pk>/resend/', views.EnrollmentResendView.as_view(), name='energy_enrollment_resend'),
    path('targets/', views_targets.TargetListView.as_view(), name='energy_targets'),
    path('targets/options/', views_targets.TargetOptionsView.as_view(), name='energy_target_options'),
    path('targets/coverage/', views_targets.CoverageView.as_view(), name='energy_target_coverage'),
    path('targets/exports/', views_targets.TargetExportListView.as_view(), name='energy_target_exports'),
    path('targets/exports/<int:pk>/', views_targets.TargetExportDetailView.as_view(),
         name='energy_target_export_detail'),
    path('targets/exports/<int:pk>/download/', views_targets.TargetExportDownloadView.as_view(),
         name='energy_target_export_download'),
    path('targets/<int:pk>/', views_targets.TargetDetailView.as_view(), name='energy_target_detail'),
    path('targets/imports/', views_targets.TargetImportListView.as_view(), name='energy_target_imports'),
    path('targets/imports/<int:pk>/', views_targets.TargetImportDetailView.as_view(),
         name='energy_target_import_detail'),
]
