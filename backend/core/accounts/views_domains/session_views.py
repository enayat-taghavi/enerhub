# -*- coding: utf-8 -*-
"""
Device session heartbeat, fleet sessions listing, and session revocation views.
"""
import logging
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .helpers import logger


def _fleet_groups(user_id):
    """کانال‌های رویداد نشست یک کاربر (طرح ۲.۹): مدیران کل و شرکت‌های همان کاربر؛ هرگز کانال عمومی."""
    from notifications.consumers import SUPERUSER_GROUP
    from ..permission_events import companies_of_users
    return [SUPERUSER_GROUP] + [f'company_{cid}_notifications' for cid in sorted(companies_of_users([user_id]))]


def _send_fleet_event(groups, payload):
    try:
        from channels.layers import get_channel_layer
        from asgiref.sync import async_to_sync
        channel_layer = get_channel_layer()
        if channel_layer:
            for group in groups:
                async_to_sync(channel_layer.group_send)(group, payload)
    except Exception as ws_err:  # رویداد بلادرنگ نباید پاسخ اصلی را بشکند
        logger.warning(f"[fleet] broadcast failed: {ws_err}")


class DeviceHeartbeatView(APIView):
    """
    دریافت تله‌متری زنده و پالس ضربان قلب کلاینت/تبلت (Device Heartbeat & Presence API)
    در صورت ابطال نشست، خطای ۴۰۳ با کد SESSION_REVOKED ارسال می‌شود.
    """
    permission_classes = [IsAuthenticated]

    def post(self, request):
        user = request.user
        data = request.data or {}

        tab_id = str(data.get('tab_id', 'tab_default')).strip()
        device_model = str(data.get('device_model', 'ناشناخته')).strip()
        os_name = str(data.get('os_name', 'Unknown')).strip()
        browser_name = str(data.get('browser_name', 'Unknown')).strip()
        from accounts.middleware import get_current_active_app
        raw_scope = data.get('app_scope')
        if not raw_scope:
            raw_scope = getattr(request, 'active_app', None) or get_current_active_app()
        app_scope = str(raw_scope).strip()
        active_role = str(data.get('active_role', 'counter')).strip()
        pending_queue_count = max(0, int(data.get('pending_queue_count', 0)))
        conflict_count = max(0, int(data.get('conflict_count', 0)))

        # استخراج آی‌پی کاربر
        from accounts.middleware import get_client_ip
        ip_address = get_client_ip(request)

        session_key = f"{user.id}_{tab_id}"

        from ..login_alerts import device_key as login_device_key, request_device_id
        device_key = login_device_key(request_device_id(request))

        from ..models import UserDeviceSession

        # پاکسازی سشن‌های ابطال‌شده قدیمی اگر کاربر دیگری با این تب لاگین کرده است
        stale_revoked = UserDeviceSession.objects.filter(tab_id=tab_id, is_revoked=True)
        if stale_revoked.exists():
            for s_rev in stale_revoked:
                if s_rev.user_id != user.id:
                    s_rev.delete()

        def revoked_response(s):
            return Response(
                {
                    'error': 'SESSION_REVOKED',
                    'detail': 'نشست این دستگاه بسته شد. برای ادامه دوباره وارد شوید.',
                    'session_id': s.id,
                    'tab_id': tab_id
                },
                status=status.HTTP_403_FORBIDDEN
            )

        def update_existing(s):
            s.user = user
            s.device_model = device_model or s.device_model
            s.os_name = os_name or s.os_name
            s.browser_name = browser_name or s.browser_name
            s.ip_address = ip_address
            s.app_scope = app_scope
            s.active_role = active_role
            s.pending_queue_count = pending_queue_count
            s.conflict_count = conflict_count
            if device_key:
                s.device_key = device_key
            s.save()

        session = UserDeviceSession.objects.filter(session_key=session_key).first()

        if session and session.is_revoked:
            return revoked_response(session)

        is_new_session = False
        if session:
            update_existing(session)
        else:
            try:
                # دو ضربان هم‌زمان از یک تب (مثلاً بازگشت به برنامه و تایمر) هر دو نشست تازه می‌سازند؛
                # دومی به کلید یکتا می‌خورد و به‌جای خطای ۵۰۰ همان نشست ساخته‌شده را به‌روز می‌کند.
                with transaction.atomic():
                    session = UserDeviceSession.objects.create(
                        user=user,
                        session_key=session_key,
                        tab_id=tab_id,
                        device_model=device_model,
                        os_name=os_name,
                        browser_name=browser_name,
                        ip_address=ip_address,
                        app_scope=app_scope,
                        active_role=active_role,
                        pending_queue_count=pending_queue_count,
                        conflict_count=conflict_count,
                        device_key=device_key,
                        is_revoked=False
                    )
                is_new_session = True
            except IntegrityError:
                session = UserDeviceSession.objects.get(session_key=session_key)
                if session.is_revoked:
                    return revoked_response(session)
                update_existing(session)

        # برودکست بلادرنگ ناوگان (طرح ۲.۹): فقط برای نشست تازه، نه هر ضربان؛ فقط مدیران کل و شرکت‌های همین کاربر
        if is_new_session:
            _send_fleet_event(_fleet_groups(user.id), {
                'type': 'send_notification',
                'type_str': 'fleet_update',
                'message': '',
                'sender_tab_id': tab_id,
                'client_tab_id': tab_id,
                'session_id': session.id,
                'broadcast_to_sender': False
            })

        return Response({
            'status': 'ok',
            'session_id': session.id,
            'is_revoked': False,
            'server_time': timezone.now().isoformat()
        }, status=status.HTTP_200_OK)

class FleetSessionsListView(APIView):
    """
    واکشی فهرست زنده ناوگان تبلت‌ها و پایانه‌های متصل به سازمان (Connected Fleet Telemetry)
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from ..models import UserDeviceSession
        user = request.user
        # طرح ۲.۹ (S5): فقط مدیر کل یا دارندهٔ مجوز گزارش سامانه؛ غیرمدیر کل فقط نشست کاربران دامنهٔ خودش
        if not (user.is_superuser or user.has_perm('accounts.perm_sys_logs')):
            from rest_framework.exceptions import PermissionDenied
            raise PermissionDenied("مشاهدهٔ نشست‌های دستگاه‌ها نیاز به مجوز گزارش‌های سامانه دارد.")
        # تبلت‌ها و پایانه‌هایی که در ۲۴ ساعت اخیر حداقل یک پالس ارسال کرده‌اند
        cutoff = timezone.now() - timezone.timedelta(hours=24)
        sessions_qs = UserDeviceSession.objects.filter(last_heartbeat__gte=cutoff)
        if not user.is_superuser:
            from ..scope import get_visible_users_for_user
            sessions_qs = sessions_qs.filter(user_id__in=get_visible_users_for_user(user).values('id'))
        active_sessions = sessions_qs.select_related('user').order_by('-last_heartbeat')[:100]

        now_dt = timezone.now()
        fleet_data = []

        caller_tab_id = request.headers.get('X-Client-Tab-Id') or request.query_params.get('tab_id')

        for s in active_sessions:
            delta_seconds = (now_dt - s.last_heartbeat).total_seconds()
            is_online = (not s.is_revoked) and (delta_seconds <= 90)

            fleet_data.append({
                'id': s.id,
                'user_id': s.user_id,
                'username': s.user.username,
                'user_full_name': s.user.get_full_name() or s.user.username,
                'tab_id': s.tab_id,
                'device_model': s.device_model,
                'os_name': s.os_name,
                'browser_name': s.browser_name,
                'ip_address': s.ip_address or '—',
                'app_scope': s.app_scope,
                'active_role': s.active_role,
                'pending_queue_count': s.pending_queue_count,
                'conflict_count': s.conflict_count,
                'is_revoked': s.is_revoked,
                'is_online': is_online,
                'is_current': (s.tab_id == caller_tab_id) if caller_tab_id else False,
                'last_heartbeat_iso': s.last_heartbeat.isoformat(),
                'last_heartbeat_seconds_ago': int(delta_seconds),
                'created_at_iso': s.created_at.isoformat(),
            })

        return Response({
            'status': 'success',
            'count': len(fleet_data),
            'online_count': sum(1 for d in fleet_data if d['is_online']),
            'fleet': fleet_data
        }, status=status.HTTP_200_OK)

class RevokeDeviceSessionView(APIView):
    """
    ابطال فوری نشست و اخراج اجباری کلاینت/تبلت مشکوک (Revoke Device Session & Force Logout)
    منحصر به مدیر ارشد سیستم (Superuser) با ثبت لاگ ممیزی
    """
    permission_classes = [IsAuthenticated]

    def post(self, request, session_id):
        actor = request.user
        # طرح ۲.۹: مدیر کل، یا دارندهٔ مجوز گزارش سامانه فقط برای نشست کاربران دامنهٔ خودش
        if not (actor.is_superuser or actor.has_perm('accounts.perm_sys_logs')):
            from rest_framework.exceptions import PermissionDenied
            raise PermissionDenied("ابطال نشست دستگاه‌ها نیاز به مجوز گزارش‌های سامانه دارد.")

        from ..models import UserDeviceSession, AuditLog
        sessions_qs = UserDeviceSession.objects.all()
        if not actor.is_superuser:
            from ..scope import get_visible_users_for_user
            sessions_qs = sessions_qs.filter(user_id__in=get_visible_users_for_user(actor).values('id'))
        session = sessions_qs.filter(id=session_id).first()
        if not session:
            return Response({'error': 'نشست مورد نظر یافت نشد.'}, status=status.HTTP_404_NOT_FOUND)

        target_user = session.user
        user_groups = list(target_user.groups.values_list('name', flat=True)) if target_user else []
        active_role = (session.active_role or '').lower()

        is_target_supervisor = (
            target_user.is_superuser or
            target_user.is_staff or
            active_role in ('supervisor', 'manager', 'admin', 'head_supervisor', 'system_admin') or
            any('supervisor' in g.lower() or 'سرپرست' in g or 'مدیر' in g or 'admin' in g.lower() or 'manager' in g.lower() for g in user_groups)
        )
        if is_target_supervisor:
            return Response(
                {'error': 'نشست سرپرستان (Supervisor) و مدیران سیستم مشمول مصونیت نظارتی بوده و قابل ابطال نمی‌باشد.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        session.is_revoked = True
        session.save(update_fields=['is_revoked', 'last_heartbeat'])

        # ثبت رسمی در لاگ ممیزی سیستم
        try:
            action_code = 'ROLLBACK' if 'ROLLBACK' in dict(AuditLog.ACTION_CHOICES) else 'UPDATE'
            AuditLog.objects.create(
                user=request.user,
                actor_username=request.user.username,
                actor_name=request.user.get_full_name() or request.user.username,
                module='system',
                action=action_code,
                severity='warning',
                target_model='UserDeviceSession',
                target_object_id=str(session.id),
                target_repr=f"ابطال نشست دستگاه {session.device_model} متعلق به {session.user.username} (Tab: {session.tab_id})",
                details={
                    'session_id': session.id,
                    'tab_id': session.tab_id,
                    'device_model': session.device_model,
                    'target_user': session.user.username,
                    'revoked_by': request.user.username,
                    'ip': session.ip_address
                },
                ip_address=request.META.get('REMOTE_ADDR')
            )
        except Exception as e:
            logger.warning(f"[RevokeDeviceSessionView] Failed to record audit log: {e}")

        # فرمان ابطال و خروج فوری: فقط به کانال شخصی صاحب نشست و مدیران کل (طرح ۲.۹)
        from notifications.consumers import SUPERUSER_GROUP
        _send_fleet_event([f'user_{session.user_id}', SUPERUSER_GROUP], {
            'type': 'send_notification',
            'type_str': 'session_revoked',
            'message': f'نشست دستگاه «{session.device_model}» ابطال شد.',
            'revoked_tab_id': session.tab_id,
            'session_id': session.id,
            'client_tab_id': session.tab_id,
            'broadcast_to_sender': True
        })

        return Response({
            'status': 'success',
            'message': f'نشست دستگاه «{session.device_model}» با موفقیت ابطال شد و فرمان خروج اجباری صادر گردید.',
            'session_id': session.id,
            'is_revoked': True
        }, status=status.HTTP_200_OK)

MY_DEVICES_WINDOW_DAYS = 30
ONLINE_SECONDS = 90


def _device_key(session):
    """یک «دستگاه» = همهٔ تب‌های یک مرورگر روی یک دستگاه؛ IP در کلید نیست چون در موبایل عوض می‌شود."""
    return (session.device_model or '', session.os_name or '', session.browser_name or '')


def _my_open_sessions(user):
    from ..models import UserDeviceSession
    cutoff = timezone.now() - timezone.timedelta(days=MY_DEVICES_WINDOW_DAYS)
    return UserDeviceSession.objects.filter(user=user, is_revoked=False, last_heartbeat__gte=cutoff)


class MyDeviceSessionsView(APIView):
    """دستگاه‌های فعال خودِ کاربر (هر کاربر واردشده؛ فقط نشست‌های خودش)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        caller_tab_id = request.headers.get('X-Client-Tab-Id') or request.query_params.get('tab_id')
        now_dt = timezone.now()
        devices = {}
        for s in _my_open_sessions(request.user).order_by('-last_heartbeat')[:300]:
            seconds_ago = int((now_dt - s.last_heartbeat).total_seconds())
            device = devices.get(_device_key(s))
            if device is None:
                # ردیف‌ها از تازه‌ترین ضربان مرتب‌اند؛ اولین ردیف هر دستگاه نمایندهٔ آن است
                device = devices[_device_key(s)] = {
                    'id': s.id,
                    'device_model': s.device_model,
                    'os_name': s.os_name,
                    'browser_name': s.browser_name,
                    'ip_address': s.ip_address or '',
                    'tab_count': 0,
                    'is_online': seconds_ago <= ONLINE_SECONDS,
                    'is_current': False,
                    'last_heartbeat_iso': s.last_heartbeat.isoformat(),
                    'last_heartbeat_seconds_ago': seconds_ago,
                    'created_at_iso': s.created_at.isoformat(),
                }
            device['tab_count'] += 1
            if caller_tab_id and s.tab_id == caller_tab_id:
                device['is_current'] = True
            if s.created_at.isoformat() < device['created_at_iso']:
                device['created_at_iso'] = s.created_at.isoformat()
        rows = sorted(devices.values(), key=lambda d: (not d['is_current'], d['last_heartbeat_seconds_ago']))
        return Response({'count': len(rows), 'devices': rows}, status=status.HTTP_200_OK)


class EndMyDeviceSessionView(APIView):
    """بستن نشست یکی از دستگاه‌های دیگرِ خودِ کاربر (همهٔ تب‌های همان دستگاه)."""
    permission_classes = [IsAuthenticated]

    def post(self, request, session_id):
        user = request.user
        own = _my_open_sessions(user)
        target = own.filter(id=session_id).first()
        if not target:
            # نشست کاربر دیگر هم همین پاسخ را می‌گیرد تا وجودش فاش نشود
            return Response({'error': 'این دستگاه یافت نشد یا نشست آن قبلاً بسته شده است.'},
                            status=status.HTTP_404_NOT_FOUND)

        caller_tab_id = request.headers.get('X-Client-Tab-Id') or (request.data or {}).get('tab_id')
        key = _device_key(target)
        sessions = [s for s in own if _device_key(s) == key]
        if caller_tab_id and any(s.tab_id == caller_tab_id for s in sessions):
            return Response({'error': 'برای بستن همین دستگاه از «خروج از حساب» استفاده کنید.'},
                            status=status.HTTP_400_BAD_REQUEST)

        from ..models import UserDeviceSession, AuditLog
        from ..login_alerts import distrust_device_keys
        UserDeviceSession.objects.filter(id__in=[s.id for s in sessions]).update(is_revoked=True)
        # ورود دوبارهٔ همین دستگاه باید باز «ورود از دستگاه تازه» بدهد
        distrust_device_keys(user, {s.device_key for s in sessions})

        try:
            AuditLog.objects.create(
                user=user,
                actor_username=user.username,
                actor_name=user.get_full_name() or user.username,
                module='system',
                action='UPDATE',
                severity='info',
                target_model='UserDeviceSession',
                target_object_id=str(target.id),
                target_repr=f"بستن نشست دستگاه {target.device_model} توسط خود کاربر",
                details={
                    'event': 'SELF_SESSION_END',
                    'session_ids': [s.id for s in sessions],
                    'device_model': target.device_model,
                    'ip': target.ip_address,
                },
                ip_address=request.META.get('REMOTE_ADDR')
            )
        except Exception as e:
            logger.warning(f"[EndMyDeviceSessionView] Failed to record audit log: {e}")

        # فرمان خروج فقط به کانال شخصی خود کاربر؛ هر تب با revoked_tab_id خودش را می‌شناسد
        for s in sessions:
            _send_fleet_event([f'user_{user.id}'], {
                'type': 'send_notification',
                'type_str': 'session_revoked',
                'message': '',
                'revoked_tab_id': s.tab_id,
                'session_id': s.id,
                'client_tab_id': s.tab_id,
                'broadcast_to_sender': True
            })

        return Response({'status': 'success', 'ended_sessions': len(sessions)}, status=status.HTTP_200_OK)


__all__ = [
    'DeviceHeartbeatView',
    'FleetSessionsListView',
    'RevokeDeviceSessionView',
    'MyDeviceSessionsView',
    'EndMyDeviceSessionView',
]
