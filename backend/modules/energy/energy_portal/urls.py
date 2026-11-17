from django.urls import path

from . import views

urlpatterns = [
    path('auth/request-code/', views.RequestCodeView.as_view(), name='portal_request_code'),
    path('auth/verify-code/', views.VerifyCodeView.as_view(), name='portal_verify_code'),
    path('auth/logout/', views.LogoutView.as_view(), name='portal_logout'),
    path('me/', views.MeView.as_view(), name='portal_me'),
]
