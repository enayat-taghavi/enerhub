from django.urls import path

from .staged_views import StagedUploadCreateView, StagedUploadDetailView

urlpatterns = [
    path('', StagedUploadCreateView.as_view(), name='staged-upload-create'),
    path('<str:upload_id>/', StagedUploadDetailView.as_view(), name='staged-upload-detail'),
]
