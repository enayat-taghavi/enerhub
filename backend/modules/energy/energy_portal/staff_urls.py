"""مسیرهای کارکنان برای حساب پیامک پرتال؛ زیر api/energy/portal-sms/ (module.py)."""
from django.urls import path

from . import staff_views

urlpatterns = [
    path('', staff_views.PortalSmsAccountView.as_view(), name='energy_portal_sms_account'),
    path('test/', staff_views.PortalSmsAccountTestView.as_view(), name='energy_portal_sms_account_test'),
]
