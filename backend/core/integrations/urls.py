from django.urls import path

from .views import (
    AdminCallsView,
    AdminProvidersView,
    AdminSettingsView,
    AdminTestConnectionView,
    AdminUsageView,
    JibitAcknowledgeView,
    JibitCachedView,
    JibitLookupView,
    JibitMatchNationalCodeView,
    JibitStatusView,
)

urlpatterns = [
    path('admin/providers/', AdminProvidersView.as_view(), name='integrations-admin-providers'),
    path('admin/calls/', AdminCallsView.as_view(), name='integrations-admin-calls'),
    path('admin/<str:code>/settings/', AdminSettingsView.as_view(), name='integrations-admin-settings'),
    path('admin/<str:code>/test-connection/', AdminTestConnectionView.as_view(), name='integrations-admin-test'),
    path('admin/<str:code>/usage/', AdminUsageView.as_view(), name='integrations-admin-usage'),
    path('jibit/status/', JibitStatusView.as_view(), name='integrations-jibit-status'),
    path('jibit/lookup/', JibitLookupView.as_view(), name='integrations-jibit-lookup'),
    path('jibit/cached/', JibitCachedView.as_view(), name='integrations-jibit-cached'),
    path('jibit/match-national-code/', JibitMatchNationalCodeView.as_view(), name='integrations-jibit-match'),
    path('jibit/acknowledge/', JibitAcknowledgeView.as_view(), name='integrations-jibit-acknowledge'),
]
