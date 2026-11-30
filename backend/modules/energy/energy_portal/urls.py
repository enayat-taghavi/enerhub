from django.urls import path

from . import views

urlpatterns = [
    path('config/', views.PortalConfigView.as_view(), name='portal_config'),
    path('app/android/', views.PortalApkDownloadView.as_view(), name='portal_android_apk'),
    path('auth/challenge/', views.ChallengeView.as_view(), name='portal_challenge'),
    path('auth/request-code/', views.RequestCodeView.as_view(), name='portal_request_code'),
    path('auth/verify-code/', views.VerifyCodeView.as_view(), name='portal_verify_code'),
    path('auth/logout/', views.LogoutView.as_view(), name='portal_logout'),
    path('me/', views.MeView.as_view(), name='portal_me'),
    path('subscriptions/', views.SubscriptionListView.as_view(), name='portal_subscriptions'),
    path('requests/<int:pk>/', views.PortalRequestView.as_view(), name='portal_request'),
    path('requests/<int:pk>/verify/', views.PortalVerifyView.as_view(), name='portal_request_verify'),
    path('requests/<int:pk>/resend/', views.PortalResendView.as_view(), name='portal_request_resend'),
]
