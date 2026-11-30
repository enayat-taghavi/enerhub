from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import CompanyDocumentTypeViewSet, CompanyDocumentViewSet

router = DefaultRouter()
router.register(r'documents', CompanyDocumentViewSet, basename='archive-documents')
router.register(r'document-types', CompanyDocumentTypeViewSet, basename='archive-document-types')

urlpatterns = [
    path('', include(router.urls)),
]
