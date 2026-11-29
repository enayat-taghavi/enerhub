from django.db import transaction
from rest_framework import viewsets, permissions, status, views
from rest_framework.decorators import action
from rest_framework.response import Response
from .models import Notification, DeviceToken, WebPushSubscription
from .serializers import (
    NotificationSerializer, DeviceTokenSerializer, DeviceTokenRegisterSerializer,
    WebPushSubscriptionRegisterSerializer,
)
from . import webpush


LOCKED_ALERT_MESSAGE = 'این هشدار امنیتی را فقط از دستگاهی می‌توان بست که پیش از آن ورود، وارد حساب شده بود.'


class NotificationViewSet(viewsets.ModelViewSet):
    """
    اعلان‌های خودِ کاربر. هشدارهای ورود (`accounts.login_alerts`) روی دستگاهِ واردشده پنهان‌اند و
    فقط دستگاه‌های پیشین می‌توانند آن‌ها را خوانده یا پاک کنند (شناسه از سرآیند X-Device-Id).
    """
    serializer_class = NotificationSerializer
    permission_classes = [permissions.IsAuthenticated]

    def _alert_access(self) -> dict:
        if not hasattr(self, '_alert_access_cache'):
            from accounts.login_alerts import notification_access, request_device_id
            self._alert_access_cache = notification_access(self.request.user, request_device_id(self.request))
        return self._alert_access_cache

    def _hidden_ids(self):
        from accounts.login_alerts import HIDDEN
        return [nid for nid, state in self._alert_access().items() if state == HIDDEN]

    def _locked_response(self, notification):
        if notification.id in self._alert_access():
            return Response({'detail': LOCKED_ALERT_MESSAGE, 'error': LOCKED_ALERT_MESSAGE},
                            status=status.HTTP_403_FORBIDDEN)
        return None

    def get_queryset(self):
        qs = Notification.objects.filter(recipient=self.request.user).order_by('-created_at')
        hidden = self._hidden_ids()
        return qs.exclude(id__in=hidden) if hidden else qs

    def update(self, request, *args, **kwargs):
        return self._locked_response(self.get_object()) or super().update(request, *args, **kwargs)

    def destroy(self, request, *args, **kwargs):
        from accounts.login_alerts import is_protected_alert
        notification = self.get_object()
        if is_protected_alert(notification):
            # هشدار ورود هیچ‌وقت پاک نمی‌شود؛ دستگاه مجاز فقط آن را خوانده می‌کند
            msg = 'هشدار امنیتی ورود پاک نمی‌شود؛ فقط می‌توان آن را خوانده کرد.'
            return Response({'detail': msg, 'error': msg}, status=status.HTTP_403_FORBIDDEN)
        return super().destroy(request, *args, **kwargs)

    @action(detail=True, methods=['post'], url_path='mark-read')
    def mark_read(self, request, pk=None):
        notification = self.get_object()
        locked = self._locked_response(notification)
        if locked:
            return locked
        notification.is_read = True
        notification.save(update_fields=['is_read'])
        return Response({'status': 'marked_read', 'id': notification.id})

    @action(detail=False, methods=['post'], url_path='mark-all-read')
    def mark_all_read(self, request):
        updated_count = (Notification.objects.filter(recipient=request.user, is_read=False)
                         .exclude(id__in=list(self._alert_access())).update(is_read=True))
        return Response({'status': 'all_marked_read', 'updated_count': updated_count})

    @action(detail=False, methods=['get'], url_path='unread-count')
    def unread_count(self, request):
        count = self.get_queryset().filter(is_read=False).count()
        return Response({'unread_count': count})


class DeviceTokenView(views.APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, token=None):
        if token:
            try:
                device_token = DeviceToken.objects.get(token=token, user=request.user)
                return Response(DeviceTokenSerializer(device_token).data)
            except DeviceToken.DoesNotExist:
                return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)
        tokens = DeviceToken.objects.filter(user=request.user)
        serializer = DeviceTokenSerializer(tokens, many=True)
        return Response(serializer.data)

    def post(self, request):
        if not isinstance(request.data, dict):
            return Response(
                {'detail': 'داده‌های ارسالی باید به صورت شیء (JSON Object) باشند.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        serializer = DeviceTokenRegisterSerializer(data=request.data)
        if not serializer.is_valid():
            first_err = None
            for field, errors in serializer.errors.items():
                if errors and isinstance(errors, list):
                    first_err = str(errors[0])
                    break
            msg = first_err or 'اطلاعات وارد شده نامعتبر است.'
            return Response(
                {'detail': msg, 'error': msg, 'errors': serializer.errors},
                status=status.HTTP_400_BAD_REQUEST
            )

        token = serializer.validated_data['token']
        platform = serializer.validated_data.get('platform', 'android')
        app_version = serializer.validated_data.get('app_version', '')

        # Upsert: if token exists, move to current user and update details
        device_token, created = DeviceToken.objects.update_or_create(
            token=token,
            defaults={
                'user': request.user,
                'platform': platform,
                'app_version': app_version,
            }
        )
        return Response(
            DeviceTokenSerializer(device_token).data,
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK
        )

    def delete(self, request, token=None):
        token_str = token
        if not token_str and isinstance(request.data, dict):
            token_str = request.data.get('token')
        if not token_str:
            token_str = request.query_params.get('token')

        if not token_str or not str(token_str).strip():
            return Response({'detail': 'توکن یافت نشد.'}, status=status.HTTP_404_NOT_FOUND)

        token_str = str(token_str).strip()
        try:
            device_token = DeviceToken.objects.get(token=token_str)
        except DeviceToken.DoesNotExist:
            return Response({'detail': 'توکن یافت نشد.'}, status=status.HTTP_404_NOT_FOUND)

        if device_token.user_id != request.user.id:
            return Response(
                {'detail': 'توکن یافت نشد.'},
                status=status.HTTP_404_NOT_FOUND
            )

        device_token.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


def _first_error_message(errors):
    """نخستین پیام خطا از خطاهای تودرتوی سریالایزر."""
    if isinstance(errors, dict):
        for value in errors.values():
            msg = _first_error_message(value)
            if msg:
                return msg
    elif isinstance(errors, list):
        for value in errors:
            msg = _first_error_message(value)
            if msg:
                return msg
    elif errors:
        return str(errors)
    return None


class WebPushKeyView(views.APIView):
    """کلید عمومی VAPID برای subscribe مرورگر؛ خالی یعنی وب‌پوش روی سرور خاموش است."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        return Response({'public_key': webpush.get_vapid_public_key()})


class WebPushSubscriptionView(views.APIView):
    """ثبت/حذف اشتراک وب‌پوش مرورگر کاربر فعلی (د۹ طرح ۵)."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        if not isinstance(request.data, dict):
            return Response(
                {'detail': 'داده‌های ارسالی باید به صورت شیء (JSON Object) باشند.'},
                status=status.HTTP_400_BAD_REQUEST
            )
        serializer = WebPushSubscriptionRegisterSerializer(data=request.data)
        if not serializer.is_valid():
            msg = _first_error_message(serializer.errors) or 'اطلاعات وارد شده نامعتبر است.'
            return Response(
                {'detail': msg, 'error': msg, 'errors': serializer.errors},
                status=status.HTTP_400_BAD_REQUEST
            )

        endpoint = serializer.validated_data['endpoint']
        keys = serializer.validated_data['keys']
        user_agent = str(request.META.get('HTTP_USER_AGENT', ''))[:300]
        with transaction.atomic():
            # Upsert: همان endpoint (همان مرورگر) به کاربر فعلی منتقل می‌شود، مثل DeviceToken
            subscription, created = WebPushSubscription.objects.update_or_create(
                endpoint_hash=webpush.endpoint_hash(endpoint),
                defaults={
                    'user': request.user,
                    'endpoint': endpoint,
                    'p256dh': keys['p256dh'],
                    'auth': keys['auth'],
                    'user_agent': user_agent,
                }
            )
            # حداکثر ۱۰ اشتراک برای هر کاربر؛ قدیمی‌ترین‌ها کنار می‌روند (ردیف سرور، نه دادهٔ کاربر)
            stale_ids = list(
                WebPushSubscription.objects.filter(user=request.user)
                .exclude(pk=subscription.pk)
                .order_by('-last_seen_at', '-pk')
                .values_list('pk', flat=True)[webpush.MAX_SUBSCRIPTIONS_PER_USER - 1:]
            )
            if stale_ids:
                WebPushSubscription.objects.filter(pk__in=stale_ids).delete()
        return Response(
            {'id': subscription.pk, 'created_at': subscription.created_at, 'last_seen_at': subscription.last_seen_at},
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK
        )

    def delete(self, request):
        endpoint = request.data.get('endpoint') if isinstance(request.data, dict) else None
        if not isinstance(endpoint, str) or not endpoint.strip():
            return Response({'detail': 'اشتراک یافت نشد.'}, status=status.HTTP_404_NOT_FOUND)
        deleted, _ = WebPushSubscription.objects.filter(
            endpoint_hash=webpush.endpoint_hash(endpoint.strip()), user=request.user
        ).delete()
        if not deleted:
            # اشتراک کاربر دیگر هم «یافت نشد» است (بی نشت)
            return Response({'detail': 'اشتراک یافت نشد.'}, status=status.HTTP_404_NOT_FOUND)
        return Response(status=status.HTTP_204_NO_CONTENT)
