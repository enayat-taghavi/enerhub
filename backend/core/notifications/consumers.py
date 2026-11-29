import json
import logging
import time
from urllib.parse import parse_qs
from channels.generic.websocket import AsyncWebsocketConsumer
from channels.db import database_sync_to_async
from platform_core.registry import normalize_ws_app_scope
# چرخهٔ احراز هویت مشترک سوکت‌ها (توکن در پیام اول)؛ همان که چت و کامنت دارند
from communications.consumers import WsAuthLifecycleMixin

logger = logging.getLogger(__name__)

# کانالی که فقط مدیران کل سامانه عضوش هستند (companies/realtime.py)
SUPERUSER_GROUP = 'superuser_notifications'
# گام ۹: فاصلهٔ کمینهٔ بررسی نشست و دامنهٔ شرکت‌ها روی ping (مثل چت)، و کد بستن نشست نامعتبر
WS_ACTIVE_CHECK_INTERVAL_SECONDS = 60
WS_CLOSE_AUTH = 4003
# رویدادهایی که دامنهٔ شرکت‌های همین اتصال را دوباره حساب می‌کنند (اگر به همین کاربر مربوط باشند)
ACCESS_REFRESH_EVENTS = ('permissions_updated', 'sync_changed')
# اتصال ناشناس (بی‌توکن، کلاینت قدیمی) فقط این نوع رویدادها را می‌گیرد؛ هیچ رویداد دارای دادهٔ سند یا انبار
ANONYMOUS_EVENT_TYPES = ('system_broadcast',)

class NotificationConsumer(WsAuthLifecycleMixin, AsyncWebsocketConsumer):
    """
    سوکت اعلان‌ها. برنامه با JWT وارد می‌شود و کوکی نشست جنگو ندارد، پس کاربر با پیام اول
    `{type: 'authenticate', token}` شناخته می‌شود و فقط پس از آن عضو کانال شرکت‌ها، کانال شخصی و کانال
    مدیران کل می‌شود. اتصال بی‌توکن (کلاینت قدیمی) باز می‌ماند ولی فقط رویداد سراسریِ بی‌شرکت می‌گیرد.
    """

    async def connect(self):
        self._init_auth_state()
        self.group_name = 'global_notifications'
        self.app_group_name = None
        self.client_tab_id = None
        self.allowed_company_ids = []
        self._last_active_check = time.monotonic()

        # استخراج پارامتر قلمرو فعال (app) و شناسه تب (tab_id) از Query String
        try:
            query_string = self.scope.get('query_string', b'').decode('utf-8')
            params = parse_qs(query_string)
            app_param = params.get('app', [None])[0]
            normalized_app = normalize_ws_app_scope(app_param)
            if normalized_app:
                self.app_group_name = f'app_{normalized_app}'
            self.client_tab_id = params.get('tab_id', [None])[0]
        except Exception:
            self.app_group_name = None
            self.client_tab_id = None

        try:
            # ۱. عضویت در کانال عمومی سامانه
            await self.channel_layer.group_add(
                self.group_name,
                self.channel_name
            )
            # ۲. عضویت در کانال تفکیک‌شده قلمرو فعال (Domain Isolation)
            if self.app_group_name:
                await self.channel_layer.group_add(
                    self.app_group_name,
                    self.channel_name
                )
            # ۳. کاربر نشست جنگو (مثلاً پنل ادمین در همین مرورگر)؛ کاربر برنامه با پیام authenticate می‌آید
            scope_user = self.scope.get('user')
            if scope_user is not None and getattr(scope_user, 'is_authenticated', False):
                await self._join_user_groups(scope_user)

            await self.accept()
        except Exception as e:
            logger.error(f"[NotificationConsumer] Connection error: {e}")
            await self.close()

    async def _join_user_groups(self, user):
        """عضویت در کانال شرکت‌های مجاز، کانال شخصی و (برای مدیر کل) کانال مدیران کل."""
        self.user = user
        self._last_active_check = time.monotonic()
        # ۱. کانال‌های تفکیک‌شده شرکتی (Tenant Isolation)
        self.allowed_company_ids = await self.get_user_allowed_companies(user)
        for cid in self.allowed_company_ids:
            await self.channel_layer.group_add(f'company_{cid}_notifications', self.channel_name)
        # ۲. کانال اختصاصی کاربر (User Private Channel)
        self.user_group_name = f'user_{user.id}'
        await self.channel_layer.group_add(self.user_group_name, self.channel_name)
        # ۳. کانال مدیران کل سامانه: رویداد شرکت تازه‌ساخته که هنوز کسی عضو کانال شرکتی‌اش نیست
        if getattr(user, 'is_superuser', False):
            self.superuser_group_name = SUPERUSER_GROUP
            await self.channel_layer.group_add(SUPERUSER_GROUP, self.channel_name)

    async def _leave_user_groups(self):
        """خروج از همهٔ کانال‌های وابسته به کاربر (شخصی، مدیران کل، شرکت‌ها)."""
        groups = [getattr(self, 'user_group_name', None), getattr(self, 'superuser_group_name', None)]
        groups += [f'company_{cid}_notifications' for cid in getattr(self, 'allowed_company_ids', None) or []]
        self.user_group_name = None
        self.superuser_group_name = None
        self.allowed_company_ids = []
        for group in groups:
            if not group:
                continue
            try:
                await self.channel_layer.group_discard(group, self.channel_name)
            except Exception:
                pass

    async def _setup_authenticated_session(self, user, send_ack=True):
        """
        پس از پذیرش توکن (WsAuthLifecycleMixin): کانال‌های کاربر پیشین (نشست جنگو) کنار می‌رود
        و کانال‌های همین کاربر می‌آید، تا دو هویت روی یک اتصال جمع نشود.
        """
        await self._leave_user_groups()
        await self._join_user_groups(user)
        self.is_authenticated = True
        if send_ack:
            await self.send(text_data=json.dumps({'type': 'authenticated', 'user_id': user.id}))

    async def disconnect(self, close_code):
        try:
            await self.channel_layer.group_discard(
                self.group_name,
                self.channel_name
            )
            if self.app_group_name:
                await self.channel_layer.group_discard(
                    self.app_group_name,
                    self.channel_name
                )
            await self._leave_user_groups()
        except Exception as e:
            logger.warning(f"[NotificationConsumer] Disconnect discard error: {e}")

    async def receive(self, text_data=None, bytes_data=None):
        """
        پاسخ‌گویی به بسته‌های Heartbeat Ping و درخواست‌های سوئیچ قلمرو کلاینت
        """
        if not text_data:
            return
        try:
            payload = json.loads(text_data)
            msg_type = payload.get('type')
            if msg_type == 'authenticate':
                await self._handle_authenticate(payload)
            elif msg_type == 'ping':
                # گام ۹: هر ۶۰ ثانیه کاربر هنوز فعال است و دامنهٔ شرکت‌ها تازه است (رویداد دسترسی گم‌شده هم جبران می‌شود)
                if not await self._session_still_valid():
                    return
                await self.send(text_data=json.dumps({
                    'type': 'pong',
                    'timestamp': payload.get('timestamp')
                }))
            elif msg_type == 'switch_app':
                new_app = payload.get('app')
                if payload.get('tab_id'):
                    self.client_tab_id = payload.get('tab_id')
                normalized_app = normalize_ws_app_scope(new_app)
                if normalized_app:
                    new_group = f'app_{normalized_app}'
                    if self.app_group_name != new_group:
                        if self.app_group_name:
                            await self.channel_layer.group_discard(
                                self.app_group_name,
                                self.channel_name
                            )
                        self.app_group_name = new_group
                        await self.channel_layer.group_add(
                                self.app_group_name,
                                self.channel_name
                            )
                        await self.send(text_data=json.dumps({
                            'type': 'app_switched',
                            'active_app': normalized_app,
                            'tab_id': self.client_tab_id
                        }))

                    # به‌روزرسانی بلادرنگ فیلد app_scope در نشست کلاینت و برودکست به ناوگان
                    if self.client_tab_id:
                        await self.update_tab_session_app_scope(self.client_tab_id, normalized_app)
                        await self.channel_layer.group_send(
                            'global_notifications',
                            {
                                'type': 'send_notification',
                                'type_str': 'fleet_update',
                                'message': '',
                                'client_tab_id': self.client_tab_id,
                                'broadcast_to_sender': False
                            }
                        )

            elif msg_type == 'logout':
                target_tab = payload.get('tab_id') or self.client_tab_id
                if target_tab:
                    await self.remove_tab_session_on_logout(target_tab)
                    await self.channel_layer.group_send(
                        'global_notifications',
                        {
                            'type': 'send_notification',
                            'type_str': 'fleet_update',
                            'message': '',
                            'client_tab_id': target_tab,
                            'broadcast_to_sender': False
                        }
                    )
                await self.send(text_data=json.dumps({
                    'type': 'logout_acknowledged',
                    'tab_id': target_tab
                }))
        except Exception as e:
            logger.warning(f"[NotificationConsumer] Receive error: {e}")

    def _scope_user(self):
        """کاربر این اتصال: کاربر توکن (یا نشست جنگو) که در _join_user_groups نشسته؛ وگرنه کاربر scope."""
        user = getattr(self, 'user', None) or self.scope.get('user')
        return user if user is not None and getattr(user, 'is_authenticated', False) else None

    def _company_allowed(self, company_id):
        allowed = getattr(self, 'allowed_company_ids', None) or []
        try:
            return int(company_id) in {int(c) for c in allowed}
        except (TypeError, ValueError):
            return company_id in allowed

    async def _session_still_valid(self):
        """
        توکن منقضی اتصال را می‌بندد (کلاینت با توکن تازه دوباره وصل می‌شود). روی ping، حداکثر هر ۶۰ ثانیه:
        کاربر غیرفعال‌شده بیرون می‌رود و دامنهٔ شرکت‌ها دوباره حساب می‌شود.
        """
        token_exp = getattr(self, 'token_exp', None)
        if token_exp is not None and time.time() >= token_exp:
            await self.close(code=WS_CLOSE_AUTH)
            return False
        user = self._scope_user()
        if user is None:
            return True
        now = time.monotonic()
        if now - self._last_active_check < WS_ACTIVE_CHECK_INTERVAL_SECONDS:
            return True
        self._last_active_check = now
        if not await self.user_is_active(user.id):
            await self.close(code=WS_CLOSE_AUTH)
            return False
        # مدیر کلی که این سمت را از دست داده: اتصال بسته می‌شود تا با دسترسی تازه دوباره وصل شود
        if getattr(user, 'is_superuser', False) and not await self.user_is_superuser(user.id):
            await self.close(code=WS_CLOSE_AUTH)
            return False
        await self.refresh_company_groups()
        return True

    async def refresh_company_groups(self):
        """گام ۹: دامنهٔ شرکت‌های اتصال را دوباره حساب می‌کند؛ کانال شرکت تازه افزوده و کانال شرکت رفته برداشته می‌شود."""
        user = self._scope_user()
        if user is None:
            return
        fresh = await self.get_user_allowed_companies(user)
        old = set(getattr(self, 'allowed_company_ids', []) or [])
        new = set(fresh)
        # اول برداشتن، تا رویداد شرکت رفته در فاصلهٔ کار نرسد؛ فهرست پیش از افزودن عوض می‌شود
        self.allowed_company_ids = list(fresh)
        for cid in old - new:
            try:
                await self.channel_layer.group_discard(f'company_{cid}_notifications', self.channel_name)
            except Exception:
                pass
        for cid in new - old:
            await self.channel_layer.group_add(f'company_{cid}_notifications', self.channel_name)

    def _event_targets_me(self, event):
        user = self._scope_user()
        if user is None or event.get('type_str') not in ACCESS_REFRESH_EVENTS:
            return False
        if event.get('type_str') == 'sync_changed' and not event.get('access'):
            return False
        return event.get('user_id') is not None and int(event.get('user_id')) == int(user.id)

    @database_sync_to_async
    def user_is_active(self, user_id):
        from django.contrib.auth import get_user_model
        return get_user_model().objects.filter(id=user_id, is_active=True).exists()

    @database_sync_to_async
    def user_is_superuser(self, user_id):
        from django.contrib.auth import get_user_model
        return get_user_model().objects.filter(id=user_id, is_active=True, is_superuser=True).exists()

    @database_sync_to_async
    def get_user_allowed_companies(self, user):
        try:
            if not user or not user.is_authenticated:
                return []
            if getattr(user, 'is_superuser', False):
                from companies.models import Company
                return list(Company.objects.filter(is_active=True).values_list('id', flat=True))
            from companies.access import get_user_allowed_companies
            # همان قاعدهٔ بک‌اند: دسترسی کامل صریح، یا دسترسی مشتق ماژول‌ها (انتساب فعال به بخش پروژه‌های شرکت)
            return list(get_user_allowed_companies(user).values_list('id', flat=True))
        except Exception as e:
            logger.error(f"[NotificationConsumer] Error getting allowed companies: {e}")
            return []

    @database_sync_to_async
    def update_tab_session_app_scope(self, tab_id, app_scope):
        try:
            from accounts.models import UserDeviceSession
            from django.utils import timezone
            UserDeviceSession.objects.filter(tab_id=tab_id).update(
                app_scope=app_scope,
                last_heartbeat=timezone.now()
            )
        except Exception as e:
            logger.debug(f"[NotificationConsumer] Error updating tab app scope: {e}")

    @database_sync_to_async
    def remove_tab_session_on_logout(self, tab_id):
        try:
            from accounts.models import UserDeviceSession
            UserDeviceSession.objects.filter(tab_id=tab_id).delete()
        except Exception as e:
            logger.debug(f"[NotificationConsumer] Error removing tab session on logout: {e}")

    # Receive message from room group
    async def send_notification(self, event):
        try:
            # فیلتر اکوی خود تب (Tab Echo Suppression) برای تب ارسال‌کننده رویداد
            sender_tab = event.get('client_tab_id') or event.get('sender_tab_id')
            if sender_tab and self.client_tab_id and sender_tab == self.client_tab_id and not event.get('broadcast_to_sender', False) and event.get('type_str') != 'system_broadcast':
                return

            # ایزولاسیون قلمرو پیام: جلوگیری از ارسال رویدادهای غیرمرتبط به کلاینت
            event_app = event.get('app_module') or event.get('target_app')
            if event_app and self.app_group_name:
                normalized_event_app = normalize_ws_app_scope(event_app) or event_app
                expected_group = f'app_{normalized_event_app}'
                if expected_group != self.app_group_name and event.get('type_str') != 'system_broadcast':
                    return

            # گام ۹: تغییر دسترسی همین کاربر: دامنهٔ شرکت‌های اتصال پیش از فیلتر شرکت تازه می‌شود
            if self._event_targets_me(event):
                await self.refresh_company_groups()
            # گام ۱۳: بررسی فعال بودن و دامنهٔ شرکت‌ها هر ۶۰ ثانیه هنگام رسیدن رویداد هم انجام می‌شود،
            # تا کلاینتی که ping نمی‌فرستد پس از غیرفعال شدن یا کاهش دسترسی رویداد نگیرد
            if not await self._session_still_valid():
                return

            # ایزولاسیون قلمرو شرکت: جلوگیری از نشت داده‌های شرکت‌های دیگر به کلاینت
            # اتصال ناشناس (بی‌توکن) فقط رویدادهای فهرست مجاز را می‌گیرد و هیچ رویداد دارای شرکت،
            # حتی اگر از کانال عمومی آمده باشد
            event_company_id = event.get('company_id')
            user = self._scope_user()
            if user is None and event.get('type_str') not in ANONYMOUS_EVENT_TYPES:
                return
            if event_company_id is not None and not (user is not None and getattr(user, 'is_superuser', False)):
                if user is None or not self._company_allowed(event_company_id):
                    return

            message = event.get('message', '')
            type_str = event.get('type_str', 'info')

            out_data = {
                'message': message,
                'type': type_str,
                'event': type_str,
                'type_str': type_str,  # صفحه‌هایی که همین نام را می‌خوانند (ساختار سازمانی، طرف‌حساب)
            }
            for k in (
                'warehouse_id', 'company_id', 'task_id', 'task', 'log', 'log_id',
                'login_log', 'stats', 'date_shamsi', 'year_month', 'attendance_data',
                'sender_id', 'client_tab_id', 'app_module', 'session_id', 'revoked_tab_id',
                'fleet_data', 'personnel_id', 'vehicle_id', 'action', 'full_name',
                'driver_name', 'plate_number', 'entity_type', 'approval_status',
                'notification_id', 'title', 'target_model', 'target_id', 'created_at', 'notification_type',
                'user_id', 'reason',  # permissions_updated (طرح ۲.۲)
                # رویداد کار گردش کار (ت۱۶ طرح ۲.۳)؛ task_id، company_id و notification_type از پیش هستند
                'workflow_event', 'instance_id', 'workflow_key', 'entity_kind', 'entity_id', 'step_key',
                'section_id', 'actor_id', 'to_superusers',
                'url',  # آدرس اعلان (طرح ۲.۴، ص۵)
                'doc_type', 'doc_id', 'status',  # رویداد عمومی «سند تغییر کرد» (ص۶ طرح ۲.۵)
                'docs',  # چند سندِ یک تراکنش در یک پیام (طرح تغییر زنده)؛ فقط شناسه، کار و وضعیت
                'task_ids',  # چند کار انبار در یک پیام (طرح تغییر زنده، گام ۳)
                'seq', 'access',  # sync_changed (گام ۹ طرح آفلاین‌محور)
                # جزئیات ردیف (دلیل رد، عنوان شغل، تاریخ‌ها و…) عمداً فرستاده نمی‌شود: همهٔ اعضای کانال شرکت
                # رویداد را می‌گیرند، نه فقط دارندگان مجوز همان بخش؛ صفحه جزئیات را با API دامنه‌دار دوباره می‌خواند
            ):
                if k in event:
                    out_data[k] = event[k]

            # Send message to WebSocket
            await self.send(text_data=json.dumps(out_data))
        except Exception as e:
            logger.error(f"[NotificationConsumer] Error sending notification: {e}")
