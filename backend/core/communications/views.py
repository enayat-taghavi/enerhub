import os
import re
import uuid
import logging
import mimetypes
from datetime import datetime, timezone as dt_timezone
from urllib.parse import quote
from django.conf import settings
from django.http import FileResponse, Http404, HttpResponse
from django.db import IntegrityError, transaction
from django.db.models import (
    Q, Prefetch, Count, Subquery, OuterRef, Value, IntegerField, DateTimeField,
    F, Case, When, BooleanField, Exists
)
from django.db.models.functions import Coalesce
from django.utils import timezone
from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import viewsets, permissions, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.pagination import LimitOffsetPagination
from rest_framework.throttling import ScopedRateThrottle
from channels.layers import get_channel_layer

from accounts.models import AuditLog
from notifications.models import Notification
from .models import (
    Conversation, ConversationParticipant, Message,
    MessageAttachment, MessageReaction, GenericComment, ConversationType, ParticipantRole,
    PinnedMessage, MessageHidden
)
from .serializers import (
    ConversationSerializer, MessageSerializer, MessageReactorSerializer,
    MessageAttachmentSerializer, GenericCommentSerializer, UserShortSerializer,
    ChatUserPolicyWriteSerializer, ChatCompanyPolicyWriteSerializer,
    get_conversation_pinned_messages_data,
)
from .contact_scope import (
    can_contact, contact_queryset, ids_outside_scope, chat_allowed, display_contact_scope,
    OUT_OF_SCOPE_MESSAGE, MEMBERS_OUT_OF_SCOPE_MESSAGE, SCOPE_ALL,
)
from .permissions import (
    IsChatEnabled, IsConversationParticipantOrAdmin,
    IsMessageAuthor, IsCommentAuthor
)
from .reactions import ALLOWED_REACTION_EMOJI_SET, format_reactions_summary
from .access import (
    visible_conversations, can_read_conversation, can_post_to_conversation,
    can_modify_message, can_delete_message, can_access_comment_target, can_modify_comment,
    is_chat_group_manager, resolve_comment_content_type
)
from .broadcast import (
    broadcast_message_ws, broadcast_comment_ws,
    broadcast_message_updated_ws, broadcast_message_deleted_ws, broadcast_read_receipt_ws, broadcast_message_reaction_ws,
    broadcast_membership_ws, broadcast_pinned_messages_ws, broadcast_message_delivered_ws,
    broadcast_messages_hidden_ws
)
from .membership import (
    add_member, add_members, remove_member, leave_conversation, member_role, active_member_records,
    ensure_member_record, post_system_message, display_name, MAX_GROUP_MEMBERS_PER_REQUEST
)
from rest_framework import serializers as drf_serializers
from common.warehouse_scope import can_access_warehouse
from settings_core.services import get_setting, get_chat_max_upload_mb
from attachments.staged import take_staged_file
from .previews import (
    ALLOWED_EXTENSIONS, AUDIO_EXTENSIONS, validate_uploaded_file, schedule_attachment_preview,
    voice_duration_from_name,
)

logger = logging.getLogger(__name__)
User = get_user_model()


def record_audit_log(user, warehouse, module, action, severity, target_model, target_id, target_repr, before_state=None, after_state=None):
    """ثبت رویدادهای ممیزی و امنیتی چت و نظرات در مدل مرکزی AuditLog"""
    try:
        actor_name = f"{getattr(user, 'first_name', '')} {getattr(user, 'last_name', '')}".strip() if user else 'سیستم'
        actor_username = getattr(user, 'username', '') if user else 'system'
        wh_id = getattr(warehouse, 'id', warehouse) if warehouse is not None else None
        AuditLog.objects.create(
            user=user if getattr(user, 'is_authenticated', False) else None,
            actor_username=actor_username,
            actor_name=actor_name,
            warehouse_id=wh_id,
            module=module,
            action=action,
            severity=severity,
            target_model=target_model,
            target_object_id=str(target_id) if target_id else '',
            target_repr=str(target_repr)[:255] if target_repr else '',
            before_state=before_state,
            after_state=after_state
        )
    except Exception as e:
        logger.warning(f"[AuditLog] Failed to record audit log: {e}")

class _UserIdsSerializer(drf_serializers.Serializer):
    """بدنهٔ افزودن عضو: {"user_ids": [..]} — اعداد مثبت، حداکثر MAX_GROUP_MEMBERS_PER_REQUEST"""
    user_ids = drf_serializers.ListField(
        child=drf_serializers.IntegerField(min_value=1), allow_empty=False,
        max_length=MAX_GROUP_MEMBERS_PER_REQUEST
    )


SAFE_INLINE_ATTACHMENT_EXTENSIONS = ('.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf')


class ChatAttachmentDownloadView(APIView):
    """
    دانلود محافظت‌شدهٔ پیوست چت (تصمیم ۷): در هر درخواست عضویت فعلی در گفتگو سنجیده می‌شود،
    پس عضو حذف‌شده دیگر فایل را نمی‌بیند. «نبودن» و «دسترسی نداشتن» یک پاسخ ۴۰۳ یکسان دارند.
    ?thumb=1 بندانگشتی را می‌دهد؛ ?download=1 همیشه به صورت attachment.
    """
    permission_classes = [permissions.IsAuthenticated, IsChatEnabled]

    def get(self, request, pk):
        att = MessageAttachment.objects.select_related('message__conversation').filter(
            pk=pk, message__is_deleted=False, message__conversation__is_deleted=False
        ).first()
        if att is None or not can_read_conversation(request.user, att.message.conversation):
            return Response({'detail': 'پیوست یافت نشد یا اجازهٔ دیدن آن را ندارید.'}, status=status.HTTP_403_FORBIDDEN)
        return chat_file_response(request, att)


def chat_file_response(request, att):
    """
    پاسخ فایل یا بندانگشتی (?thumb=1) یک پیوست چت یا پیوست کار چت که دسترسی‌اش پیش‌تر سنجیده شده است؛
    ?download=1 همیشه به صورت attachment.
    """
    want_thumb = request.query_params.get('thumb') == '1'
    field = att.thumbnail if want_thumb else att.file
    if not field or not field.name:
        raise Http404
    name = att.file_name or os.path.basename(field.name)
    if want_thumb:
        name = os.path.basename(field.name)
    # نوع محتوا از پسوند فایل ذخیره‌شده (نه از هدر ارسالی کلاینت)
    stored_ext = os.path.splitext(field.name)[1].lower()
    content_type = (ALLOWED_EXTENSIONS.get(stored_ext) or mimetypes.guess_type(field.name)[0]
                    or 'application/octet-stream')
    if getattr(settings, 'MEDIA_ACCEL_REDIRECT', False):
        response = HttpResponse(content_type=content_type)
        response['X-Accel-Redirect'] = f'/internal_media/{quote(field.name)}'
    else:
        try:
            response = FileResponse(field.open('rb'), content_type=content_type)
        except FileNotFoundError:
            raise Http404
    inline = request.query_params.get('download') != '1' and stored_ext in SAFE_INLINE_ATTACHMENT_EXTENSIONS
    disposition = 'inline' if inline else 'attachment'
    response['Content-Disposition'] = (
        f"{disposition}; filename=\"file{stored_ext}\"; filename*=UTF-8''{quote(name.encode('utf-8'))}")
    response['X-Content-Type-Options'] = 'nosniff'
    response['Cache-Control'] = 'private, no-store'
    return response


class MessagePagination(LimitOffsetPagination):
    default_limit = 30
    max_limit = 100


# اکشن‌های جزئی که شیء را مستقیم (نه از فهرست قابل مشاهده) می‌گیرند؛ دسترسی با object permission سنجیده می‌شود
DETAIL_CONVERSATION_ACTIONS = (
    'retrieve', 'update', 'partial_update', 'destroy', 'members', 'member_detail', 'leave', 'mute',
    'read_status', 'pin'
)


class ConversationViewSet(viewsets.ModelViewSet):
    serializer_class = ConversationSerializer
    permission_classes = [permissions.IsAuthenticated, IsChatEnabled, IsConversationParticipantOrAdmin]
    pagination_class = LimitOffsetPagination

    def get_queryset(self):
        # «حذف برای من» (چ۳): پیام سنجاق‌شده‌ای که همین کاربر پنهان کرده در نوار سنجاق نمی‌آید
        pinned_msg_prefetch = Prefetch(
            'pinned_messages',
            queryset=PinnedMessage.objects.filter(message__is_deleted=False).filter(
                ~Exists(MessageHidden.objects.filter(message_id=OuterRef('message_id'), user=self.request.user))
            ).select_related('message__sender').prefetch_related('message__attachments').order_by('pinned_at', 'id'),
            to_attr='prefetched_pinned_messages'
        )

        participants_prefetch = Prefetch(
            'participants',
            queryset=User.objects.select_related('chat_presence')
        )

        if self.action in DETAIL_CONVERSATION_ACTIONS:
            return Conversation.objects.all().select_related('created_by').prefetch_related(participants_prefetch, pinned_msg_prefetch)

        user = self.request.user
        wh_id = self.request.query_params.get('warehouse_id')

        # «حذف برای من» (چ۲): پیام پنهانِ همین کاربر در آخرین پیام و شمار نخوانده نمی‌آید
        latest_msg_id_sq = Subquery(
            Message.objects.filter(
                conversation_id=OuterRef('conversation_id')
            ).filter(
                ~Exists(MessageHidden.objects.filter(message_id=OuterRef('pk'), user=user))
            ).order_by('-created_at', '-id').values('id')[:1]
        )
        last_msg_prefetch = Prefetch(
            'messages',
            queryset=Message.objects.filter(
                id=latest_msg_id_sq
            ).select_related('sender').prefetch_related('attachments').order_by('-created_at', '-id'),
            to_attr='prefetched_messages'
        )

        # محاسبه بهینه تعداد پیام‌های نخوانده با استفاده از ConversationParticipant بدون اتکا به جدول حجیم ManyToMany
        # توجه: ارجاع باید به conversation_id پیام بیرونی باشد، نه pk (چون pk به شناسه خود Message ارجاع می‌دهد)
        participant_last_read_subquery = Subquery(
            ConversationParticipant.objects.filter(
                conversation_id=OuterRef('conversation_id'),
                user=user
            ).values('last_read_message_id')[:1]
        )
        # عضوی که بعداً اضافه شده: نخوانده‌ها از زمان پیوستن شمرده می‌شوند، نه کل تاریخچه (E4)
        participant_joined_subquery = Subquery(
            ConversationParticipant.objects.filter(
                conversation_id=OuterRef('conversation_id'),
                user=user
            ).values('joined_at')[:1],
            output_field=DateTimeField()
        )
        # خوانندهٔ ضمنی اطلاعیه (بدون ردیف عضویت): مبنا زمان عضویت کاربر در سامانه، نه کل تاریخچه (E4)
        baseline = getattr(user, 'date_joined', None) or datetime(1970, 1, 1, tzinfo=dt_timezone.utc)

        unread_count_subquery = Subquery(
            Message.objects.filter(
                conversation=OuterRef('pk')
            ).exclude(
                sender=user
            ).filter(
                ~Exists(MessageHidden.objects.filter(message_id=OuterRef('pk'), user=user)),
                Q(id__gt=Coalesce(participant_last_read_subquery, Value(0))),
                Q(created_at__gte=Coalesce(participant_joined_subquery, Value(baseline, output_field=DateTimeField())))
            ).values('conversation').annotate(cnt=Count('id')).values('cnt')[:1],
            output_field=IntegerField()
        )
        my_role_subquery = Subquery(
            ConversationParticipant.objects.filter(
                conversation_id=OuterRef('pk'), user=user, left_at__isnull=True
            ).values('role')[:1]
        )
        participant_pinned_at_subquery = Subquery(
            ConversationParticipant.objects.filter(
                conversation_id=OuterRef('pk'), user=user, left_at__isnull=True
            ).values('pinned_at')[:1],
            output_field=DateTimeField()
        )

        qs = visible_conversations(user).select_related(
            'created_by'
        ).prefetch_related(
            participants_prefetch,
            last_msg_prefetch,
            pinned_msg_prefetch
        ).annotate(
            annotated_unread_count=Coalesce(unread_count_subquery, Value(0)),
            annotated_my_role=my_role_subquery,
            annotated_pinned_at=participant_pinned_at_subquery,
            annotated_is_pinned=Case(
                When(annotated_pinned_at__isnull=False, then=Value(True)),
                default=Value(False),
                output_field=BooleanField()
            ),
            annotated_is_muted=Coalesce(Subquery(
                ConversationParticipant.objects.filter(
                    conversation_id=OuterRef('pk'), user=user, left_at__isnull=True
                ).values('is_muted')[:1]
            ), Value(False))
        )

        if wh_id:
            try:
                wh_id_int = int(wh_id)
                qs = qs.filter(Q(warehouse_id=wh_id_int) | Q(warehouse_id__isnull=True))
            except ValueError:
                pass

        # فیلتر کردن چت‌های دو‌نفره خالی که هیچ پیامی در آن‌ها ارسال نشده است
        qs = qs.exclude(conv_type=ConversationType.DIRECT, messages__isnull=True)

        return qs.order_by('-annotated_is_pinned', F('annotated_pinned_at').desc(nulls_last=True), '-updated_at')

    def list(self, request, *args, **kwargs):
        response = super().list(request, *args, **kwargs)
        user = request.user
        if user and user.is_authenticated:
            self._sync_delivered_for_user(user)
        return response

    def _sync_delivered_for_user(self, user):
        latest_msg_subquery = Subquery(
            Message.objects.filter(conversation_id=OuterRef('conversation_id')).order_by('-id').values('id')[:1]
        )
        needs_delivery = list(
            ConversationParticipant.objects.filter(
                user=user, left_at__isnull=True
            ).annotate(
                latest_msg_id=latest_msg_subquery
            ).filter(
                latest_msg_id__isnull=False
            ).filter(
                Q(last_delivered_message__isnull=True) | Q(last_delivered_message_id__lt=F('latest_msg_id'))
            )
        )
        if not needs_delivery:
            return

        updates = []
        broadcasts = []
        for part in needs_delivery:
            part.last_delivered_message_id = part.latest_msg_id
            updates.append(part)
            broadcasts.append((part.conversation_id, user.id, part.latest_msg_id))

        ConversationParticipant.objects.bulk_update(updates, ['last_delivered_message'])

        def _do_broadcasts(b_list=broadcasts):
            conv_ids = [b[0] for b in b_list]
            participants_by_conv = {}
            for c_id, u_id in ConversationParticipant.objects.filter(
                conversation_id__in=conv_ids, left_at__isnull=True
            ).values_list('conversation_id', 'user_id'):
                participants_by_conv.setdefault(c_id, set()).add(u_id)

            channel_layer = get_channel_layer()
            if channel_layer:
                from .broadcast import _send_to_user_rooms
                for c_id, usr_id, mid in b_list:
                    recipients = participants_by_conv.get(c_id, set()) | {usr_id}
                    payload = {
                        "conversation_id": str(c_id),
                        "user_id": usr_id,
                        "last_delivered_message_id": str(mid),
                    }
                    _send_to_user_rooms(channel_layer, sorted(recipients), "chat.message_delivered", payload)

        transaction.on_commit(_do_broadcasts)

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        conv_type = serializer.validated_data.get('conv_type', ConversationType.DIRECT)
        if conv_type == ConversationType.DIRECT:
            return self._create_direct(serializer)

        self.perform_create(serializer)
        headers = self.get_success_headers(serializer.data)
        return Response(serializer.data, status=status.HTTP_201_CREATED, headers=headers)

    def _create_direct(self, serializer):
        """
        گفتگوی دو‌نفره (E13): مخاطب فعال و غیر از خود کاربر الزامی است؛ گفتگوی قبلی (حتی بدون پیام) برگردانده می‌شود.
        قفل ردیف دو کاربر به ترتیب شناسه، بررسی و ساخت را در برابر درخواست هم‌زمان (هر دو طرف) یکتا می‌کند.
        """
        user = self.request.user
        target_id = serializer.validated_data.get('target_user_id')
        if not target_id or target_id == user.id:
            raise ValidationError({'target_user_id': 'مخاطب گفتگوی دو‌نفره الزامی است'})
        with transaction.atomic():
            locked = list(
                User.objects.select_for_update().filter(id__in=sorted({user.id, target_id})).order_by('id')
            )
            target_user = next((u for u in locked if u.id == target_id and u.is_active), None)
            if target_user is None:
                raise ValidationError({'target_user_id': 'کاربر مخاطب یافت نشد یا غیرفعال است'})
            existing = Conversation.objects.filter(
                conv_type=ConversationType.DIRECT, participants=user
            ).filter(participants=target_user).order_by('created_at', 'id').first()
            if existing:
                return Response(self.get_serializer(existing).data, status=status.HTTP_200_OK)
            # گفتگوی تازه فقط با کسی در حوزهٔ مخاطبان؛ گفتگوی موجود بالا همیشه برگردانده می‌شود (ت۶)
            if not can_contact(user, target_user):
                raise PermissionDenied(OUT_OF_SCOPE_MESSAGE)
            conv = serializer.save(created_by=user, conv_type=ConversationType.DIRECT, warehouse_id=None)
            add_member(conv, user)
            add_member(conv, target_user)
        out = self.get_serializer(conv)
        return Response(out.data, status=status.HTTP_201_CREATED, headers=self.get_success_headers(out.data))

    def perform_create(self, serializer):
        user = self.request.user
        conv_type = serializer.validated_data.get('conv_type', ConversationType.DIRECT)

        # ساخت گروه یا کانال اطلاعیه تنها توسط مدیران گروه چت (سوپرکاربر، is_staff، قابلیت chat_group_manager)
        if conv_type in [ConversationType.ANNOUNCEMENT, ConversationType.GROUP]:
            if not is_chat_group_manager(user):
                raise PermissionDenied('شما مجاز به ایجاد گروه یا کانال اطلاعیه نیستید')

        if conv_type == ConversationType.GROUP:
            self._create_group(serializer)
            return

        if conv_type == ConversationType.ANNOUNCEMENT:
            warehouse_id = serializer.validated_data.get('warehouse_id')
            if warehouse_id and not can_access_warehouse(user, warehouse_id):
                raise PermissionDenied('شما مجاز به ایجاد گفتگو برای این انبار نیستید')

        # فقط اطلاعیه به اینجا می‌رسد؛ دو‌نفره در _create_direct و گروه در _create_group ساخته می‌شود
        conv = serializer.save(created_by=user)
        add_member(conv, user, role=ParticipantRole.OWNER)

    @staticmethod
    def _resolve_member_users(raw_ids):
        """شناسه‌های اعضا: عدد، یکتا، حداکثر MAX_GROUP_MEMBERS_PER_REQUEST، کاربر موجود و فعال (تصمیم ۳)"""
        ids = list(dict.fromkeys(int(i) for i in (raw_ids or [])))
        if len(ids) > MAX_GROUP_MEMBERS_PER_REQUEST:
            raise ValidationError({'user_ids': f'حداکثر {MAX_GROUP_MEMBERS_PER_REQUEST} عضو در هر درخواست مجاز است'})
        users = list(User.objects.filter(id__in=ids, is_active=True))
        found = {u.id for u in users}
        missing = [i for i in ids if i not in found]
        if missing:
            raise ValidationError({'user_ids': 'برخی کاربران یافت نشدند یا غیرفعال هستند', 'invalid_ids': missing})
        return users

    @staticmethod
    def _ensure_members_in_scope(actor, users, already_member_ids=()):
        """
        اعضای تازه باید در حوزهٔ مخاطبان سازنده یا افزاینده باشند؛ مدیر کل استثناست (ت۶).
        یکی بیرون باشد ← ۴۰۰ و هیچ عضوی اضافه نمی‌شود.
        """
        skip = set(already_member_ids)
        outside = ids_outside_scope(actor, [u.id for u in users if u.id not in skip])
        if outside:
            raise ValidationError({'user_ids': MEMBERS_OUT_OF_SCOPE_MESSAGE, 'out_of_scope_ids': outside})

    def _create_group(self, serializer):
        user = self.request.user
        members = self._resolve_member_users(serializer.validated_data.get('member_ids'))
        self._ensure_members_in_scope(user, members)
        with transaction.atomic():
            # گروه به انبار وابسته نیست؛ عضویت فقط با فهرست اعضا تعیین می‌شود (U1)
            conv = serializer.save(created_by=user, warehouse_id=None)
            add_members(conv, [user], role=ParticipantRole.OWNER)
            add_members(conv, [m for m in members if m.id != user.id])
            post_system_message(conv, user, f"{display_name(user)} گروه «{conv.title}» را ساخت")
        transaction.on_commit(lambda: broadcast_membership_ws(conv))

    def perform_update(self, serializer):
        instance = serializer.instance
        old_title = instance.title
        with transaction.atomic():
            conv = serializer.save()
            if conv.conv_type == ConversationType.GROUP and conv.title != old_title:
                post_system_message(
                    conv, self.request.user,
                    f"{display_name(self.request.user)} نام گروه را به «{conv.title}» تغییر داد"
                )
        if conv.conv_type == ConversationType.GROUP:
            transaction.on_commit(lambda: broadcast_membership_ws(conv))

    # ─── عملیات عضویت گروه (U1) ───

    def _get_group(self, request):
        conv = self.get_object()
        if conv.conv_type != ConversationType.GROUP:
            raise ValidationError({'detail': 'این عملیات فقط برای گروه‌ها مجاز است'})
        return conv

    @staticmethod
    def _member_payload(rec):
        u = rec.user
        return {
            'id': u.id,
            'username': u.username,
            'first_name': u.first_name,
            'last_name': u.last_name,
            'full_name': display_name(u),
            'role': rec.role,
            'joined_at': rec.joined_at.isoformat() if rec.joined_at else None,
        }

    @action(detail=True, methods=['get', 'post'], url_path='members')
    def members(self, request, pk=None):
        conv = self._get_group(request)
        if request.method == 'GET':
            recs = active_member_records(conv).select_related('user').order_by('joined_at', 'id')
            return Response([self._member_payload(r) for r in recs])

        actor_role = member_role(conv, request.user)
        if actor_role not in (ParticipantRole.OWNER, ParticipantRole.ADMIN):
            raise PermissionDenied('فقط مالک یا مدیر گروه می‌تواند عضو اضافه کند')
        ids_ser = _UserIdsSerializer(data=request.data)
        ids_ser.is_valid(raise_exception=True)
        users = self._resolve_member_users(ids_ser.validated_data['user_ids'])
        current_ids = set(active_member_records(conv).values_list('user_id', flat=True))
        self._ensure_members_in_scope(request.user, users, already_member_ids=current_ids)
        with transaction.atomic():
            Conversation.objects.select_for_update().filter(pk=conv.pk).first()
            added = add_members(conv, users)
            if added:
                names = '، '.join(display_name(u) for u in added)
                post_system_message(conv, request.user, f"{display_name(request.user)}، {names} را اضافه کرد")
        if added:
            transaction.on_commit(lambda: broadcast_membership_ws(conv))
        recs = active_member_records(conv).select_related('user').filter(user__in=added)
        return Response({'added': [self._member_payload(r) for r in recs]}, status=status.HTTP_200_OK)

    @action(detail=True, methods=['delete', 'patch'], url_path=r'members/(?P<user_id>\d+)')
    def member_detail(self, request, pk=None, user_id=None):
        conv = self._get_group(request)
        actor_role = member_role(conv, request.user)
        target_id = int(user_id)
        if target_id == request.user.id:
            raise ValidationError({'detail': 'برای خروج از گروه از گزینهٔ «ترک گروه» استفاده کنید'})
        target_rec = active_member_records(conv).select_related('user').filter(user_id=target_id).first()

        if request.method == 'PATCH':
            # تغییر نقش فقط توسط مالک: member ⇄ admin
            if actor_role != ParticipantRole.OWNER:
                raise PermissionDenied('فقط مالک گروه می‌تواند نقش اعضا را تغییر دهد')
            if target_rec is None:
                raise ValidationError({'detail': 'این کاربر عضو گروه نیست'})
            new_role = request.data.get('role')
            if new_role not in (ParticipantRole.ADMIN, ParticipantRole.MEMBER):
                raise ValidationError({'role': 'نقش باید admin یا member باشد'})
            if target_rec.role != new_role:
                target_rec.role = new_role
                target_rec.save(update_fields=['role', 'updated_at'])
                transaction.on_commit(lambda: broadcast_membership_ws(conv))
            return Response(self._member_payload(target_rec))

        if actor_role not in (ParticipantRole.OWNER, ParticipantRole.ADMIN):
            raise PermissionDenied('فقط مالک یا مدیر گروه می‌تواند عضو حذف کند')
        if target_rec is None:
            raise ValidationError({'detail': 'این کاربر عضو گروه نیست'})
        # مدیر گروه نمی‌تواند مالک یا مدیر دیگری را حذف کند
        if actor_role == ParticipantRole.ADMIN and target_rec.role in (ParticipantRole.OWNER, ParticipantRole.ADMIN):
            raise PermissionDenied('مدیر گروه نمی‌تواند مالک یا مدیر دیگر را حذف کند')
        target_user = target_rec.user
        with transaction.atomic():
            remove_member(conv, target_user)
            post_system_message(
                conv, request.user, f"{display_name(request.user)}، {display_name(target_user)} را حذف کرد"
            )
        transaction.on_commit(lambda: broadcast_membership_ws(conv, removed_user_ids=[target_user.id]))
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=['post'], url_path='leave')
    def leave(self, request, pk=None):
        conv = self._get_group(request)
        user = request.user
        with transaction.atomic():
            Conversation.objects.select_for_update().filter(pk=conv.pk).first()
            # پیام سیستمی پیش از خروج ثبت می‌شود تا اعضای باقی‌مانده آن را بگیرند
            post_system_message(conv, user, f"{display_name(user)} گروه را ترک کرد")
            new_owner = leave_conversation(conv, user)
        transaction.on_commit(lambda: broadcast_membership_ws(conv, removed_user_ids=[user.id]))
        return Response({
            'status': 'left',
            'conversation_id': str(conv.id),
            'new_owner_id': new_owner.id if new_owner else None,
        })

    @action(detail=True, methods=['post'], url_path='mute')
    def mute(self, request, pk=None):
        conv = self.get_object()
        if not conv.participants.filter(id=request.user.id).exists():
            raise ValidationError({'detail': 'فقط اعضای گفتگو می‌توانند آن را بی‌صدا کنند'})
        muted = request.data.get('muted')
        if isinstance(muted, str):
            muted = muted.strip().lower() in ('1', 'true', 'yes')
        elif not isinstance(muted, bool):
            raise ValidationError({'muted': 'مقدار muted باید true یا false باشد'})
        rec, _ = ensure_member_record(conv, request.user)
        if rec.is_muted != muted:
            rec.is_muted = muted
            rec.save(update_fields=['is_muted', 'updated_at'])
        return Response({'conversation_id': str(conv.id), 'muted': muted})

    @action(detail=True, methods=['post'], url_path='pin')
    def pin(self, request, pk=None):
        conv = self.get_object()
        user = request.user

        part = ConversationParticipant.objects.filter(
            conversation=conv, user=user, left_at__isnull=True
        ).first()
        if not part:
            raise PermissionDenied('شما عضو فعال این گفتگو نیستید')

        with transaction.atomic():
            locked_parts = list(ConversationParticipant.objects.select_for_update().filter(
                user=user, left_at__isnull=True
            ))
            part_to_update = next((p for p in locked_parts if p.conversation_id == conv.id), None)
            if not part_to_update:
                raise PermissionDenied('شما عضو فعال این گفتگو نیستید')

            want_pin = request.data.get('pinned')
            if want_pin is None:
                want_pin = part_to_update.pinned_at is None
            else:
                want_pin = bool(want_pin)

            if want_pin:
                pinned_count = sum(1 for p in locked_parts if p.pinned_at is not None and p.conversation_id != conv.id)
                if pinned_count >= 5:
                    return Response({'detail': 'حداکثر ۵ گفتگو را می‌توانید سنجاق کنید'}, status=status.HTTP_400_BAD_REQUEST)
                part_to_update.pinned_at = timezone.now()
                part_to_update.save(update_fields=['pinned_at', 'updated_at'])
            else:
                part_to_update.pinned_at = None
                part_to_update.save(update_fields=['pinned_at', 'updated_at'])

        return Response({
            'id': str(conv.id),
            'is_pinned': part_to_update.pinned_at is not None,
            'pinned_at': part_to_update.pinned_at.isoformat() if part_to_update.pinned_at else None
        }, status=status.HTTP_200_OK)

    def perform_destroy(self, instance):
        record_audit_log(
            user=self.request.user,
            warehouse=instance.warehouse,
            module='system',
            action='DELETE',
            severity='warning',
            target_model='Conversation',
            target_id=instance.id,
            target_repr=f"حذف گفتگوی {instance}",
            before_state={'id': str(instance.id), 'title': instance.title, 'conv_type': instance.conv_type}
        )
        instance.soft_delete()

    @action(detail=True, methods=['post'], url_path='mark-read')
    def mark_as_read(self, request, pk=None):
        conversation = self.get_object()
        user = request.user

        if not can_read_conversation(user, conversation):
            raise PermissionDenied('دسترسی غیرمجاز به این گفتگو')

        until_msg_id = request.data.get('until_message_id')

        with transaction.atomic():
            if until_msg_id:
                try:
                    ref_msg = conversation.messages.filter(id=int(until_msg_id)).first()
                except (ValueError, TypeError):
                    ref_msg = None
            else:
                ref_msg = conversation.messages.order_by('-id').first()

            now = timezone.now()
            rec, _created = ConversationParticipant.all_objects.select_for_update().get_or_create(
                conversation=conversation, user=user
            )
            current = rec.last_read_message
            # نشانگر خواندن فقط جلو می‌رود (E11)
            advanced = ref_msg is not None and (current is None or ref_msg.id > current.id)
            if advanced:
                rec.last_read_message = ref_msg
            rec.last_read_at = now
            cur_del = rec.last_delivered_message_id or 0
            update_fields = ['last_read_message', 'last_read_at', 'updated_at']
            if ref_msg and ref_msg.id > cur_del:
                rec.last_delivered_message = ref_msg
                update_fields.append('last_delivered_message')
            rec.save(update_fields=update_fields)
            effective = rec.last_read_message

            # Dual-write جهت سازگاری عقبروی به صورت Bulk Create در یک کوئری سریع دیتابیسی
            if advanced:
                unread_qs = conversation.messages.exclude(sender=user).exclude(read_by=user).filter(
                    Q(created_at__lt=ref_msg.created_at) |
                    Q(created_at=ref_msg.created_at, id__lte=ref_msg.id)
                )
                unread_msg_ids = list(unread_qs.values_list('id', flat=True))
                if unread_msg_ids:
                    through_model = Message.read_by.through
                    fk_to_message = [f for f in through_model._meta.fields if f.related_model == Message][0].name
                    fk_to_user = [f for f in through_model._meta.fields if f.related_model == User][0].name
                    entries = [through_model(**{fk_to_message: Message(id=mid), fk_to_user: user}) for mid in unread_msg_ids]
                    through_model.objects.bulk_create(entries, ignore_conflicts=True)

        # ارسال رویداد وب‌سوکت دو‌تیک خوانده‌شدن به اعضا و دستگاه‌های دیگر خود خواننده (E11، E26)
        if advanced:
            broadcast_read_receipt_ws(conversation, user, effective)

        return Response({
            'status': 'marked_read',
            'conversation_id': str(conversation.id),
            'last_read_message_id': str(effective.id) if effective else None,
        })

    @action(detail=True, methods=['get'], url_path='read_status')
    def read_status(self, request, pk=None):
        """
        وضعیت خواندن اعضا (U8): برای هر عضو فعال، آخرین پیام خوانده‌شده؛ کلاینت «خوانده‌شده توسط» را
        با مقایسهٔ شناسهٔ پیام می‌سازد. دو‌نفره و گروه فقط برای اعضا؛ اطلاعیه فقط برای کسی که حق ارسال دارد:
        سوپرکاربر فهرست خوانندگان را می‌بیند، بقیه فقط تعداد (نشت نام کاربران شرکت‌های دیگر نه).
        """
        conversation = self.get_object()
        user = request.user
        if not can_read_conversation(user, conversation):
            raise PermissionDenied('دسترسی غیرمجاز به این گفتگو')
        if conversation.conv_type == ConversationType.ANNOUNCEMENT:
            if not can_post_to_conversation(user, conversation):
                raise PermissionDenied('فقط مدیران کانال اطلاعیه وضعیت خواندن را می‌بینند')
            records = ConversationParticipant.objects.filter(
                conversation=conversation, left_at__isnull=True, last_read_message__isnull=False,
                user__is_active=True
            )
            if not user.is_superuser:
                # خوانندگان اطلاعیه ممکن است از شرکت‌های دیگر باشند: غیرسوپرکاربر فقط تعداد را می‌بیند
                return Response({
                    'conversation_id': str(conversation.id),
                    'read_count': records.count(),
                    'members': [],
                })
        else:
            records = active_member_records(conversation)
        records = list(records.select_related('user').order_by('user_id'))
        return Response({
            'conversation_id': str(conversation.id),
            'read_count': sum(1 for r in records if r.last_read_message_id),
            'members': [
                {
                    'user_id': r.user_id,
                    'name': display_name(r.user),
                    'last_read_message_id': str(r.last_read_message_id) if r.last_read_message_id else None,
                    'last_read_at': r.last_read_at.isoformat() if r.last_read_at else None,
                }
                for r in records
            ],
        })


class MessageViewSet(viewsets.ModelViewSet):
    serializer_class = MessageSerializer
    permission_classes = [permissions.IsAuthenticated, IsChatEnabled, IsMessageAuthor]
    pagination_class = MessagePagination
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'chat_message'

    def get_permissions(self):
        if self.action in ['react', 'reactions', 'forward', 'pin', 'bulk_delete', 'hide']:
            return [permissions.IsAuthenticated(), IsChatEnabled()]
        return super().get_permissions()

    def get_throttles(self):
        if self.action == 'upload_attachment':
            self.throttle_scope = 'chat_upload'
        else:
            self.throttle_scope = 'chat_message'
        return super().get_throttles()

    def get_queryset(self):
        if self.action in ['retrieve', 'update', 'partial_update', 'destroy']:
            return Message.objects.all().select_related('sender', 'conversation', 'reply_to__sender').prefetch_related(
                'attachments',
                'reply_to__attachments',
                Prefetch('reactions', queryset=MessageReaction.objects.only('id', 'message_id', 'user_id', 'emoji'))
            ).annotate(
                annotated_is_pinned=Exists(PinnedMessage.objects.filter(message=OuterRef('pk')))
            )

        conv_id = self.request.query_params.get('conversation_id')
        if not conv_id:
            return Message.objects.none()

        try:
            conversation = Conversation.objects.get(id=conv_id)
        except (Conversation.DoesNotExist, ValueError):
            return Message.objects.none()

        # بررسی دسترسی خواندن گفتگو
        if not can_read_conversation(self.request.user, conversation):
            return Message.objects.none()

        is_delivered_subquery = Exists(
            ConversationParticipant.objects.filter(
                conversation_id=OuterRef('conversation_id'),
                left_at__isnull=True,
                is_deleted=False
            ).exclude(
                user_id=OuterRef('sender_id')
            ).filter(
                Q(last_delivered_message_id__gte=OuterRef('pk')) |
                Q(last_read_message_id__gte=OuterRef('pk'))
            )
        )

        qs = Message.objects.filter(
            conversation=conversation
        ).filter(
            ~Exists(MessageHidden.objects.filter(message_id=OuterRef('pk'), user=self.request.user))
        ).select_related('sender', 'reply_to__sender').prefetch_related('attachments', 'reply_to__attachments', Prefetch('reactions', queryset=MessageReaction.objects.only('id', 'message_id', 'user_id', 'emoji'))).annotate(
            annotated_read_by_count=Count('read_by', distinct=True),
            annotated_is_pinned=Exists(PinnedMessage.objects.filter(message=OuterRef('pk'))),
            annotated_is_delivered=is_delivered_subquery
        )

        since_id = self.request.query_params.get('since_id')
        if since_id:
            try:
                ref_msg = Message.objects.get(id=since_id, conversation=conversation)
                qs = qs.filter(
                    Q(created_at__gt=ref_msg.created_at) |
                    Q(created_at=ref_msg.created_at, id__gt=ref_msg.id)
                )
            except (Message.DoesNotExist, ValueError):
                pass

        # مکان‌نمای پیام‌های قدیمی‌تر (E21): پیام‌های در انتظار/ناموفق کلاینت جابه‌جایی نمی‌سازند؛ offset برای سازگاری می‌ماند
        before_id = self.request.query_params.get('before_id')
        if before_id:
            try:
                ref_msg = Message.all_objects.get(id=before_id, conversation=conversation)
            except (Message.DoesNotExist, ValueError, DjangoValidationError):
                return Message.objects.none()
            qs = qs.filter(
                Q(created_at__lt=ref_msg.created_at) |
                Q(created_at=ref_msg.created_at, id__lt=ref_msg.id)
            )

        return qs.order_by('-created_at', '-id')

    def _existing_for_temp_id(self, request, conv_id, client_temp_id):
        """
        پیام قبلی همین فرستنده با همان client_temp_id (ارسال دوبارهٔ صندوق خروجی).
        پیام موجود ⇒ 200 با همان پیام (بدون ساخت تکراری)؛ پیام حذف‌شده ⇒ 409 تا کلاینت آن را
        «ناموفق» با دلیل نشان دهد و هر بار دوباره نفرستد (قید یکتایی شامل ردیف حذف‌شده هم هست).
        """
        try:
            existing = Message.all_objects.filter(
                conversation_id=conv_id,
                sender=request.user,
                client_temp_id=client_temp_id
            ).first()
        except (ValueError, TypeError, DjangoValidationError):
            return None
        if existing is None:
            return None
        if existing.is_deleted:
            return Response({'detail': 'این پیام پیش‌تر حذف شده است.'}, status=status.HTTP_409_CONFLICT)
        return Response(self.get_serializer(existing).data, status=status.HTTP_200_OK)

    def create(self, request, *args, **kwargs):
        client_temp_id = request.data.get('client_temp_id')
        conv_id = request.data.get('conversation')
        if client_temp_id and conv_id:
            found = self._existing_for_temp_id(request, conv_id, client_temp_id)
            if found is not None:
                return found
            try:
                with transaction.atomic():
                    return super().create(request, *args, **kwargs)
            except IntegrityError:
                # دو درخواست هم‌زمان با یک client_temp_id: دومی همان پیام اولی را می‌گیرد، نه خطای 500
                found = self._existing_for_temp_id(request, conv_id, client_temp_id)
                if found is not None:
                    return found
                raise
        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        user = self.request.user
        conv_id = self.request.data.get('conversation')
        if not conv_id:
            raise ValidationError({'conversation': 'شناسه گفتگو الزامی است'})

        try:
            conversation = Conversation.objects.get(id=conv_id)
        except (Conversation.DoesNotExist, ValueError):
            raise ValidationError({'conversation': 'گفتگوی مورد نظر یافت نشد'})

        if not can_post_to_conversation(user, conversation):
            raise PermissionDenied('شما مجاز به ارسال پیام در این گفتگو نیستید')

        msg = serializer.save(sender=user, conversation=conversation, is_system=False)
        conversation.save(update_fields=['updated_at'])
        
        # خروج برودکست از چرخه مسدودکننده Request و اجرای امن پس از Commit تراکنش
        req = self.request
        transaction.on_commit(lambda: broadcast_message_ws(msg, req))

    def perform_update(self, serializer):
        instance = self.get_object()
        before_state = {'text': instance.text}
        msg = serializer.save()
        after_state = {'text': msg.text}
        record_audit_log(
            user=self.request.user,
            warehouse=msg.conversation.warehouse if msg.conversation else None,
            module='docs',
            action='UPDATE',
            severity='info',
            target_model='Message',
            target_id=msg.id,
            target_repr=f"ویرایش پیام #{msg.id}",
            before_state=before_state,
            after_state=after_state
        )
        broadcast_message_updated_ws(msg, self.request)

    def perform_destroy(self, instance):
        # قفل پیام مثل حذف گروهی (چ۸): ساخت هم‌زمان کار چت از همین پیام پیوست‌هایش را پیش از حذف فایل ثبت کند
        with transaction.atomic():
            locked = Message.objects.select_for_update().filter(pk=instance.pk).first()
            if locked is None:
                raise NotFound('پیام یافت نشد')
            self._destroy_locked(locked)

    def _destroy_locked(self, instance):
        record_audit_log(
            user=self.request.user,
            warehouse=instance.conversation.warehouse if instance.conversation else None,
            module='docs',
            action='DELETE',
            severity='warning',
            target_model='Message',
            target_id=instance.id,
            target_repr=f"حذف پیام #{instance.id} توسط {self.request.user}",
            before_state={'id': str(instance.id), 'text': instance.text}
        )
        for att in instance.attachments.all():
            att.delete()
        was_pinned = PinnedMessage.objects.filter(message=instance).exists()
        if was_pinned:
            PinnedMessage.objects.filter(message=instance).delete()
        MessageReaction.objects.filter(message=instance).delete()
        instance.soft_delete()
        # خبر زندهٔ حذف به همهٔ خوانندگان و دستگاه‌های خود حذف‌کننده (E12)
        conversation, message_id = instance.conversation, instance.id
        transaction.on_commit(lambda: broadcast_message_deleted_ws(conversation, message_id))
        if was_pinned:
            transaction.on_commit(lambda: broadcast_pinned_messages_ws(conversation, message_id, event="chat.message_unpinned"))

    def destroy(self, request, *args, **kwargs):
        # کاربر بیرون از گفتگو وجود پیام را نمی‌فهمد: 404، نه 403 (چ۲)
        lookup = kwargs.get(self.lookup_url_kwarg or self.lookup_field)
        try:
            msg = Message.objects.select_related('conversation').filter(pk=lookup).first()
        except (ValueError, TypeError, DjangoValidationError):
            msg = None
        if msg is None or not can_read_conversation(request.user, msg.conversation):
            raise NotFound('پیام یافت نشد')
        return super().destroy(request, *args, **kwargs)

    @action(detail=False, methods=['post'], url_path='bulk-delete')
    def bulk_delete(self, request):
        user = request.user
        raw_ids = request.data.get('message_ids')
        if not isinstance(raw_ids, list) or len(raw_ids) == 0:
            return Response({'error': 'شناسه پیام‌ها باید یک آرایه غیرخالی باشد'}, status=status.HTTP_400_BAD_REQUEST)
        if len(raw_ids) > 20:
            return Response({'error': 'حداکثر ۲۰ پیام مجاز است'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            message_ids = [int(mid) for mid in raw_ids]
        except (ValueError, TypeError):
            return Response({'error': 'شناسه پیام نامعتبر است'}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            messages = list(
                Message.objects.select_for_update().filter(
                    id__in=message_ids, is_deleted=False, is_system=False
                ).select_related('conversation', 'sender').prefetch_related('attachments')
            )

            # نبودن پیام و نخواندنی بودن گفتگو یک پاسخ دارند تا وجود پیام فاش نشود (چ۲)
            if len(messages) != len(set(message_ids)):
                return Response({'error': 'برخی از پیام‌های درخواستی یافت نشدند یا قبلاً حذف شده‌اند'}, status=status.HTTP_404_NOT_FOUND)

            for msg in messages:
                if not can_read_conversation(user, msg.conversation):
                    return Response({'error': 'برخی از پیام‌های درخواستی یافت نشدند یا قبلاً حذف شده‌اند'}, status=status.HTTP_404_NOT_FOUND)
            for msg in messages:
                if not can_delete_message(user, msg):
                    return Response({'error': f'مجوز حذف پیام #{msg.id} را ندارید'}, status=status.HTTP_403_FORBIDDEN)

            deleted_info = []
            for msg in messages:
                record_audit_log(
                    user=user,
                    warehouse=msg.conversation.warehouse if msg.conversation else None,
                    module='docs',
                    action='DELETE',
                    severity='warning',
                    target_model='Message',
                    target_id=msg.id,
                    target_repr=f"حذف گروهی پیام #{msg.id} توسط {user}",
                    before_state={'id': str(msg.id), 'text': msg.text}
                )

                # حذف پیوست‌ها با ایمنی شمارش ارجاع (Phase 5 refcount)
                for att in msg.attachments.all():
                    att.delete()

                # حذف سنجاق‌ها و واکنش‌ها
                was_pinned = PinnedMessage.objects.filter(message=msg).exists()
                if was_pinned:
                    PinnedMessage.objects.filter(message=msg).delete()
                MessageReaction.objects.filter(message=msg).delete()

                # soft delete پیام و خالی کردن متن
                msg.text = ''
                msg.is_deleted = True
                msg.save(update_fields=['is_deleted', 'text', 'updated_at'])

                deleted_info.append((msg.conversation, msg.id, was_pinned))

        # برودکست‌ها پس از Commit امن تراکنش
        for conv, mid, was_pin in deleted_info:
            transaction.on_commit(lambda c=conv, m_id=mid: broadcast_message_deleted_ws(c, m_id))
            if was_pin:
                transaction.on_commit(lambda c=conv, m_id=mid: broadcast_pinned_messages_ws(c, m_id, event="chat.message_unpinned"))

        return Response({'status': 'deleted', 'count': len(messages)}, status=status.HTTP_200_OK)

    @action(detail=False, methods=['post'], url_path='hide')
    def hide(self, request):
        """
        «حذف برای من» (چ۲) برای ۱ تا ۲۰ پیام: هر خوانندهٔ گفتگو، هر پیامی را.
        پیام، پیوست و فایلش دست‌نخورده می‌مانند؛ فقط ردیف MessageHidden ساخته می‌شود (تکرار بی‌اثر است).
        """
        user = request.user
        raw_ids = request.data.get('message_ids')
        if not isinstance(raw_ids, list) or len(raw_ids) == 0:
            return Response({'error': 'شناسه پیام‌ها باید یک آرایه غیرخالی باشد'}, status=status.HTTP_400_BAD_REQUEST)
        if len(raw_ids) > 20:
            return Response({'error': 'حداکثر ۲۰ پیام مجاز است'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            message_ids = sorted({int(mid) for mid in raw_ids})
        except (ValueError, TypeError):
            return Response({'error': 'شناسه پیام نامعتبر است'}, status=status.HTTP_400_BAD_REQUEST)

        messages = list(Message.objects.filter(id__in=message_ids).select_related('conversation'))
        readable = {}
        for msg in messages:
            conv = msg.conversation
            if conv.pk not in readable:
                readable[conv.pk] = can_read_conversation(user, conv)
        if len(messages) != len(message_ids) or not all(readable.values()):
            return Response({'error': 'برخی از پیام‌های درخواستی یافت نشدند یا قبلاً حذف شده‌اند'}, status=status.HTTP_404_NOT_FOUND)

        MessageHidden.objects.bulk_create(
            [MessageHidden(user=user, message=msg) for msg in messages],
            ignore_conflicts=True
        )
        by_conv = {}
        for msg in messages:
            by_conv.setdefault(msg.conversation_id, []).append(msg.id)
        for conv_id, ids in by_conv.items():
            transaction.on_commit(lambda c=conv_id, m=ids: broadcast_messages_hidden_ws(c, user.id, m))
        return Response({'status': 'hidden', 'count': len(messages)}, status=status.HTTP_200_OK)

    @action(detail=False, methods=['post'], url_path='upload')
    def upload_attachment(self, request):
        # گام ۱۱ طرح آفلاین‌محور: فایل بزرگ چت از انبار موقت (`file_upload_id`) هم پذیرفته می‌شود
        upload_id = request.data.get('file_upload_id')
        if upload_id not in (None, ''):
            if request.FILES.get('file'):
                return Response({'error': 'فقط یکی از فایل یا شناسهٔ بارگذاری را بفرستید.'},
                                status=status.HTTP_400_BAD_REQUEST)
            return self._upload_staged_attachment(request, upload_id)

        file_obj = request.FILES.get('file')
        if not file_obj:
            return Response({'error': 'فایلی ارسال نشده است'}, status=status.HTTP_400_BAD_REQUEST)

        error, detected_type = self._check_chat_file(file_obj)
        if error is not None:
            return error

        msg, error = self._attachment_target(request)
        if error is not None:
            return error

        attachment = self._create_attachment(msg, file_obj, detected_type)
        return self._attachment_created(request, msg, attachment)

    def _check_chat_file(self, file_obj):
        """خروجی: (پاسخ خطا یا None، نوع تشخیص‌داده‌شده)."""
        # اعتبارسنجی حجم فایل (سقف از تنظیم chat_max_upload_mb، پیش‌فرض ۱۰۰ مگابایت)
        max_mb = get_chat_max_upload_mb()
        if file_obj.size > max_mb * 1024 * 1024:
            return Response(
                {'error': f'حجم فایل نباید بیش از {max_mb} مگابایت باشد'},
                status=status.HTTP_400_BAD_REQUEST,
            ), None

        # اعتبارسنجی ساختار و نوع فایل
        is_valid, err_msg, detected_type = validate_uploaded_file(file_obj)
        if not is_valid:
            return Response({'error': err_msg}, status=status.HTTP_400_BAD_REQUEST), None
        return None, detected_type

    def _attachment_target(self, request):
        """پیام مقصد پیوست با همان قاعده‌های دسترسی؛ خروجی: (پیام، پاسخ خطا یا None)."""
        msg_id = request.data.get('message_id')
        if not msg_id:
            return None, Response({'error': 'شناسه پیام الزامی است'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            msg = Message.objects.get(id=msg_id)
        except (Message.DoesNotExist, ValueError):
            return None, Response({'error': 'پیام یافت نشد'}, status=status.HTTP_404_NOT_FOUND)

        # تنها فرستنده پیام یا سوپریوزر مجاز به افزودن پیوست است
        if not can_modify_message(request.user, msg):
            raise PermissionDenied('شما مجاز به الصاق فایل به پیام دیگران نیستید')

        # بررسی فعال بودن قابلیت اشتراک فایل در تنظیمات
        wh_id = msg.conversation.warehouse_id if msg.conversation else None
        if not get_setting('chat_file_sharing', warehouse_id=wh_id):
            raise PermissionDenied('قابلیت ارسال فایل در این انبار غیرفعال است')
        return msg, None

    def _create_attachment(self, msg, file_obj, detected_type):
        # تولید نام یکتای UUID برای فایل روی دیسک
        original_name = file_obj.name
        ext = os.path.splitext(original_name)[1].lower()
        file_obj.name = f"{uuid.uuid4().hex}{ext}"

        # ساخت رکورد پیوست
        return MessageAttachment.objects.create(
            message=msg,
            file=file_obj,
            file_name=original_name,
            file_size=file_obj.size,
            content_type=detected_type,
            duration=voice_duration_from_name(original_name) if ext in AUDIO_EXTENSIONS else None,
        )

    def _upload_staged_attachment(self, request, upload_id):
        """
        فایل کامل انبار موقت (مالک = همین کاربر، در شرکت فعال همین درخواست) در همان تراکنش ساخت پیوست برداشته
        می‌شود؛ هر خطا تراکنش را برمی‌گرداند و بارگذاری برای ارسال دوباره آزاد می‌ماند. ارسال دوباره پس از پاسخ
        گم‌شده را لایهٔ مشترک کلید یکتایی (Idempotency-Key) با همان پاسخ قبلی جواب می‌دهد.
        """
        msg, error = self._attachment_target(request)
        if error is not None:
            return error
        with transaction.atomic():
            file_obj = take_staged_file(request, upload_id, field='file')
            error, detected_type = self._check_chat_file(file_obj)
            if error is not None:
                transaction.set_rollback(True)
                return error
            attachment = self._create_attachment(msg, file_obj, detected_type)
        return self._attachment_created(request, msg, attachment)

    def _attachment_created(self, request, msg, attachment):
        broadcast_message_updated_ws(msg, request)
        # پیش‌نمایش (بندانگشتی، ابعاد، تعداد صفحه) پس از commit؛ شکست آن فایل اصلی را دست نمی‌زند
        schedule_attachment_preview(attachment.pk)
        return Response(MessageAttachmentSerializer(attachment, context={'request': request}).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='react')
    def react(self, request, pk=None):
        try:
            msg_id = int(pk)
        except (ValueError, TypeError):
            return Response({'error': 'شناسه پیام نامعتبر است'}, status=status.HTTP_404_NOT_FOUND)

        emoji = request.data.get('emoji') if isinstance(request.data, dict) else None
        if not emoji or emoji not in ALLOWED_REACTION_EMOJI_SET:
            return Response(
                {'error': 'ایموجی واکنش نامعتبر است'},
                status=status.HTTP_400_BAD_REQUEST
            )

        msg = Message.objects.filter(id=msg_id, is_deleted=False).select_related('conversation').first()
        if not msg:
            return Response({'error': 'پیام یافت نشد'}, status=status.HTTP_404_NOT_FOUND)

        conv = msg.conversation
        user = request.user

        # امنیت و تفکیک دسترسی (Tenant Scope & Active Membership):
        if conv.conv_type in (ConversationType.DIRECT, ConversationType.GROUP):
            is_active_member = ConversationParticipant.objects.filter(
                conversation=conv, user=user, left_at__isnull=True
            ).exists()
            if not is_active_member:
                raise PermissionDenied('تنها اعضای فعال گفتگو مجاز به ثبت واکنش هستند')
        elif conv.conv_type == ConversationType.ANNOUNCEMENT:
            if not can_read_conversation(user, conv):
                raise PermissionDenied('دسترسی غیرمجاز به این گفتگو')

        with transaction.atomic():
            existing_reaction = MessageReaction.objects.select_for_update().filter(
                message=msg, user=user
            ).first()

            if existing_reaction:
                if existing_reaction.emoji == emoji:
                    existing_reaction.delete()
                else:
                    existing_reaction.emoji = emoji
                    existing_reaction.created_at = timezone.now()
                    existing_reaction.save(update_fields=['emoji', 'created_at'])
            else:
                MessageReaction.objects.create(
                    message=msg,
                    user=user,
                    emoji=emoji
                )

        reactions_list = list(MessageReaction.objects.filter(message=msg).order_by('id'))
        reactions_summary = format_reactions_summary(reactions_list, current_user_id=user.id)

        transaction.on_commit(lambda: broadcast_message_reaction_ws(msg))

        return Response({
            'message_id': msg.id,
            'conversation_id': msg.conversation_id,
            'reactions': reactions_summary,
        }, status=status.HTTP_200_OK)

    @action(detail=True, methods=['get'], url_path='reactions')
    def reactions(self, request, pk=None):
        try:
            msg_id = int(pk)
        except (ValueError, TypeError):
            return Response({'error': 'شناسه پیام نامعتبر است'}, status=status.HTTP_404_NOT_FOUND)

        msg = Message.objects.filter(id=msg_id, is_deleted=False).select_related('conversation').first()
        if not msg:
            return Response({'error': 'پیام یافت نشد'}, status=status.HTTP_404_NOT_FOUND)

        conv = msg.conversation
        user = request.user

        if conv.conv_type in (ConversationType.DIRECT, ConversationType.GROUP):
            is_active_member = ConversationParticipant.objects.filter(
                conversation=conv, user=user, left_at__isnull=True
            ).exists()
            if not is_active_member:
                raise PermissionDenied('دسترسی غیرمجاز به این گفتگو')
        elif conv.conv_type == ConversationType.ANNOUNCEMENT:
            if not can_read_conversation(user, conv):
                raise PermissionDenied('دسترسی غیرمجاز به این گفتگو')

        reactions_qs = MessageReaction.objects.filter(
            message=msg
        ).select_related('user').order_by('-created_at', 'id')

        serializer = MessageReactorSerializer(reactions_qs, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='pin')
    def pin(self, request, pk=None):
        try:
            msg_id = int(pk)
        except (ValueError, TypeError):
            return Response({'error': 'شناسه پیام نامعتبر است'}, status=status.HTTP_404_NOT_FOUND)

        msg = Message.objects.filter(id=msg_id, is_deleted=False).select_related('conversation').first()
        if not msg:
            return Response({'error': 'پیام یافت نشد'}, status=status.HTTP_404_NOT_FOUND)

        if msg.is_system:
            return Response({'error': 'پیام‌های سیستمی قابل سنجاق کردن نیستند'}, status=status.HTTP_400_BAD_REQUEST)

        conv = msg.conversation
        user = request.user

        # بررسی دسترسی سنجاق پیام بر اساس Row 8 از Decision Table:
        # 1. Direct chat: Either active participant (both users)
        # 2. Group chat: ONLY group owner or admin (participant.role in ('owner', 'admin') with left_at__isnull=True). Regular member gets 403!
        # 3. Announcement: ONLY the sender (message.sender_id == request.user.id or can_post_to_conversation)
        if conv.conv_type == ConversationType.DIRECT:
            is_active_member = ConversationParticipant.objects.filter(
                conversation=conv, user=user, left_at__isnull=True
            ).exists()
            if not is_active_member:
                raise PermissionDenied('تنها اعضای فعال گفتگو مجاز به سنجاق کردن پیام هستند')
        elif conv.conv_type == ConversationType.GROUP:
            part = ConversationParticipant.objects.filter(
                conversation=conv, user=user, left_at__isnull=True
            ).first()
            if not part or part.role not in (ParticipantRole.OWNER, ParticipantRole.ADMIN):
                raise PermissionDenied('تنها مدیران یا مالک گروه مجاز به سنجاق کردن پیام هستند')
        elif conv.conv_type == ConversationType.ANNOUNCEMENT:
            if msg.sender_id != user.id and not can_post_to_conversation(user, conv):
                raise PermissionDenied('تنها فرستنده پیام یا مدیر کانال مجاز به سنجاق کردن پیام است')
        else:
            raise PermissionDenied('نوع گفتگو نامعتبر است')

        with transaction.atomic():
            locked_conv = Conversation.objects.select_for_update().get(id=conv.id)
            existing_pin = PinnedMessage.objects.select_for_update().filter(
                conversation=locked_conv, message=msg
            ).first()

            want_pin = request.data.get('pinned')
            if want_pin is None:
                want_pin = existing_pin is None
            else:
                want_pin = bool(want_pin)

            if want_pin:
                if not existing_pin:
                    pinned_count = PinnedMessage.objects.select_for_update().filter(
                        conversation=locked_conv, message__is_deleted=False
                    ).count()
                    if pinned_count >= 5:
                        return Response({'detail': 'حداکثر ۵ پیام در هر گفتگو قابل سنجاق کردن است'}, status=status.HTTP_400_BAD_REQUEST)
                    existing_pin = PinnedMessage.objects.create(
                        conversation=locked_conv,
                        message=msg,
                        pinned_by=user
                    )
                event_name = "chat.message_pinned"
            else:
                if existing_pin:
                    existing_pin.delete()
                    existing_pin = None
                event_name = "chat.message_unpinned"

        transaction.on_commit(lambda: broadcast_pinned_messages_ws(conv, msg.id, event=event_name))

        pinned_messages_data = get_conversation_pinned_messages_data(conv, user=request.user)
        return Response({
            'message_id': str(msg.id),
            'conversation_id': str(conv.id),
            'is_pinned': existing_pin is not None,
            'pinned_messages': pinned_messages_data,
        }, status=status.HTTP_200_OK)

    @action(detail=False, methods=['post'], url_path='forward')
    def forward(self, request):
        """
        بازارسال چند پیامی به چند مقصد (فاز ۵).
        ورودی: {"message_ids": [...], "conversation_ids": [...]}
        محدودیت: ۱ تا ۲۰ پیام، ۱ تا ۵ گفتگوی مقصد.
        """
        user = request.user
        if not chat_allowed(user):
            raise PermissionDenied('دسترسی شما به پیام‌رسان بسته شده است')

        data = request.data if isinstance(request.data, dict) else {}
        message_ids = data.get('message_ids')
        conversation_ids = data.get('conversation_ids')

        if not isinstance(message_ids, list) or not isinstance(conversation_ids, list):
            return Response({'error': 'قالب داده‌های ارسالی نامعتبر است'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            clean_message_ids = []
            for mid in message_ids:
                imid = int(mid)
                if imid not in clean_message_ids:
                    clean_message_ids.append(imid)

            clean_conv_ids = []
            for cid in conversation_ids:
                icid = int(cid)
                if icid not in clean_conv_ids:
                    clean_conv_ids.append(icid)
        except (ValueError, TypeError):
            return Response({'error': 'شناسه‌های ارسالی نامعتبر هستند'}, status=status.HTTP_400_BAD_REQUEST)

        if not clean_message_ids or len(clean_message_ids) > 20:
            return Response({'error': 'تعداد پیام‌ها برای بازارسال باید بین ۱ تا ۲۰ باشد'}, status=status.HTTP_400_BAD_REQUEST)

        if not clean_conv_ids or len(clean_conv_ids) > 5:
            return Response({'error': 'تعداد مقصدهای بازارسال باید بین ۱ تا ۵ باشد'}, status=status.HTTP_400_BAD_REQUEST)

        # اعتبارسنجی پیام‌های مبدأ
        src_messages_qs = Message.objects.filter(
            id__in=clean_message_ids,
            is_deleted=False,
            is_system=False
        ).select_related('sender', 'conversation', 'forwarded_from_message').prefetch_related('attachments')

        src_messages_by_id = {m.id: m for m in src_messages_qs}
        if len(src_messages_by_id) != len(clean_message_ids):
            return Response({'error': 'برخی از پیام‌های درخواستی یافت نشدند'}, status=status.HTTP_404_NOT_FOUND)

        for mid in clean_message_ids:
            msg = src_messages_by_id[mid]
            if not can_read_conversation(user, msg.conversation):
                return Response({'error': 'شما دسترسی مشاهده پیام‌های مبدأ را ندارید'}, status=status.HTTP_403_FORBIDDEN)

        # اعتبارسنجی گفتگوهای مقصد
        target_convs = list(Conversation.objects.filter(id__in=clean_conv_ids, is_deleted=False))
        target_convs_by_id = {c.id: c for c in target_convs}
        if len(target_convs_by_id) != len(clean_conv_ids):
            return Response({'error': 'برخی از گفتگوهای مقصد یافت نشدند'}, status=status.HTTP_404_NOT_FOUND)

        for cid in clean_conv_ids:
            conv = target_convs_by_id[cid]
            if conv.conv_type in (ConversationType.DIRECT, ConversationType.GROUP):
                is_active = ConversationParticipant.objects.filter(
                    conversation=conv, user=user, left_at__isnull=True
                ).exists()
                if not is_active:
                    raise PermissionDenied(f'شما عضو فعال گفتگوی مقصد #{conv.id} نیستید')
            if not can_post_to_conversation(user, conv):
                raise PermissionDenied(f'شما مجاز به ارسال پیام در گفتگوی مقصد #{conv.id} نیستید')

        # مرتب‌سازی زمانی پیام‌های مبدأ (ترتیب ارسال حفظ شود)
        ordered_src_messages = [src_messages_by_id[mid] for mid in clean_message_ids]
        ordered_src_messages.sort(key=lambda m: (m.created_at, m.id))

        created_messages = []
        with transaction.atomic():
            for cid in clean_conv_ids:
                conv = Conversation.objects.select_for_update().filter(id=cid).first()
                if not conv:
                    continue
                for src in ordered_src_messages:
                    orig_name = src.forwarded_from_name or display_name(src.sender)
                    orig_msg = src.forwarded_from_message if src.forwarded_from_message_id else src

                    new_msg = Message.objects.create(
                        conversation=conv,
                        sender=user,
                        text=src.text or '',
                        forwarded_from_message=orig_msg,
                        forwarded_from_name=orig_name,
                        is_system=False
                    )

                    for att in src.attachments.all():
                        MessageAttachment.objects.create(
                            message=new_msg,
                            file=att.file.name,
                            file_name=att.file_name,
                            file_size=att.file_size,
                            content_type=att.content_type,
                            thumbnail=att.thumbnail.name if att.thumbnail else None,
                            width=att.width,
                            height=att.height,
                            page_count=att.page_count,
                            duration=att.duration,
                            preview_status=att.preview_status,
                        )

                    created_messages.append(new_msg)
                conv.save(update_fields=['updated_at'])

        for m in created_messages:
            transaction.on_commit(lambda msg=m: broadcast_message_ws(msg))

        return Response({
            'status': 'forwarded',
            'count': len(created_messages),
            'conversation_ids': clean_conv_ids,
        }, status=status.HTTP_201_CREATED)


class GenericCommentViewSet(viewsets.ModelViewSet):
    serializer_class = GenericCommentSerializer
    permission_classes = [permissions.IsAuthenticated, IsCommentAuthor]
    pagination_class = LimitOffsetPagination
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'chat_comments'

    def get_queryset(self):
        if self.action in ['retrieve', 'update', 'partial_update', 'destroy']:
            return GenericComment.objects.all().select_related('author')

        model_name = self.request.query_params.get('model_name')
        object_id = self.request.query_params.get('object_id')

        # ارسال model_name و object_id برای دریافت کامنت‌ها اجباری است
        if not model_name or not object_id:
            raise ValidationError({'detail': 'پارامترهای model_name و object_id الزامی هستند'})

        # فقط مدل‌های فهرست مجاز و با حل بی‌ابهام (app_label.model یا نام یکتای مدل) — E6
        ct = resolve_comment_content_type(model_name)
        if not ct:
            raise ValidationError({'model_name': 'نوع موجودیت نامعتبر است'})

        # بررسی دسترسی کاربر به شیء هدف
        if not can_access_comment_target(self.request.user, ct, str(object_id)):
            return GenericComment.objects.none()

        return GenericComment.objects.filter(
            content_type=ct,
            object_id=str(object_id)
        ).select_related('author').prefetch_related('mentioned_users').order_by('created_at')

    def create(self, request, *args, **kwargs):
        client_temp_id = request.data.get('client_temp_id')
        content_type_str = request.data.get('content_type_str', '')
        object_id = request.data.get('object_id')
        if client_temp_id and content_type_str and object_id and '.' in str(content_type_str):
            # همان فهرست مجاز و همان بررسی دسترسی مسیر عادی، پیش از برگرداندن نظر موجود
            ct = resolve_comment_content_type(str(content_type_str))
            if ct and can_access_comment_target(request.user, ct, str(object_id)):
                existing = GenericComment.objects.filter(
                    content_type=ct,
                    object_id=str(object_id),
                    author=request.user,
                    client_temp_id=client_temp_id
                ).first()
                if existing:
                    serializer = self.get_serializer(existing)
                    return Response(serializer.data, status=status.HTTP_200_OK)
        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        user = self.request.user
        ct = serializer.validated_data.get('content_type')
        object_id = serializer.validated_data.get('object_id')

        if not can_access_comment_target(user, ct, object_id):
            raise PermissionDenied('شما به موجودیت هدف این کامنت دسترسی ندارید')

        # استخراج انبار مرتبط در صورت وجود (بدون وابستگی مستقیم به اپ انبار)
        wh = None
        model_cls = ct.model_class()
        if model_cls:
            target = model_cls.objects.filter(id=object_id).first()
            if target:
                if hasattr(target, 'warehouse') and target.warehouse:
                    wh = target.warehouse
                elif hasattr(target, 'warehouse_id') and target.warehouse_id:
                    from platform_core.registry import resolve_entity
                    wh = resolve_entity('warehouse', target.warehouse_id)

        comment = serializer.save(author=user, warehouse_id=getattr(wh, 'id', wh) if wh else None)

        # مدیریت منشن‌ها با استخراج توکن‌های استاندارد @[id:username] و @username
        mentioned_ids = set()
        req_ids = self.request.data.get('mentioned_user_ids', [])
        if isinstance(req_ids, list):
            for i in req_ids:
                try:
                    mentioned_ids.add(int(i))
                except (ValueError, TypeError):
                    pass

        # استخراج توکن استاندارد @[id:username] یا @[id]
        text = comment.text or ''
        for match in re.finditer(r'@\[(\d+)(?::[^\]]*)?\]', text):
            try:
                mentioned_ids.add(int(match.group(1)))
            except (ValueError, TypeError):
                pass

        # استخراج نام‌های کاربری @username
        for match in re.finditer(r'@([a-zA-Z0-9_\.]+)', text):
            uname = match.group(1)
            found_u = User.objects.filter(username=uname, is_active=True).first()
            if found_u:
                mentioned_ids.add(found_u.id)

        if mentioned_ids:
            users = User.objects.filter(id__in=mentioned_ids, is_active=True)
            valid_users = [u for u in users if can_access_comment_target(u, ct, object_id)]
            comment.mentioned_users.set(valid_users)

            # ثبت ممیزی و اعلان پایدار برای کاربران منشن‌شده
            author_display = f"{user.first_name or ''} {user.last_name or ''}".strip() or user.username
            for u in valid_users:
                if u.id != user.id:
                    record_audit_log(
                        user=user,
                        warehouse=wh,
                        module='docs',
                        action='MENTION',
                        severity='info',
                        target_model=ct.model,
                        target_id=object_id,
                        target_repr=f"منشن کاربر {u.username} در نظر #{comment.id} توسط {user.username}"
                    )
                    Notification.objects.create(
                        recipient=u,
                        title=f"منشن جدید از طرف {author_display}",
                        message=f"{author_display} شما را در نظرات {ct.model} #{object_id} منشن کرد: {comment.text[:120]}",
                        notification_type='mention',
                        target_model=ct.model,
                        target_id=str(object_id),
                        is_read=False
                    )

        broadcast_comment_ws(comment, self.request)

    def perform_update(self, serializer):
        instance = self.get_object()
        before_state = {'text': instance.text}
        comment = serializer.save()
        after_state = {'text': comment.text}
        record_audit_log(
            user=self.request.user,
            warehouse=comment.warehouse,
            module='docs',
            action='UPDATE',
            severity='info',
            target_model='GenericComment',
            target_id=comment.id,
            target_repr=f"ویرایش نظر #{comment.id}",
            before_state=before_state,
            after_state=after_state
        )

    def perform_destroy(self, instance):
        record_audit_log(
            user=self.request.user,
            warehouse=instance.warehouse,
            module='docs',
            action='DELETE',
            severity='warning',
            target_model='GenericComment',
            target_id=instance.id,
            target_repr=f"حذف نظر #{instance.id}",
            before_state={'id': str(instance.id), 'text': instance.text}
        )
        instance.soft_delete()


class ChatContactsListView(APIView):
    """
    فهرست مخاطبین مجاز جهت گفتگوی سازمانی: کاربران فعال درون حوزهٔ مخاطبان کاربر جاری
    (طرح دسترسی به چت، ت۳ تا ت۵؛ جایگزین تصمیم قبلی «همهٔ کاربران»)، بدون خود کاربر و کاربران بسته‌شده
    """
    permission_classes = [permissions.IsAuthenticated, IsChatEnabled]

    def get(self, request):
        qs = contact_queryset(request.user).order_by('first_name', 'last_name', 'username')
        data = UserShortSerializer(qs, many=True).data
        return Response(data)


class ChatCapabilitiesView(APIView):
    """
    قابلیت‌های چت کاربر جاری برای ظاهر (مثلاً نمایش دکمهٔ «گروه جدید»).
    کاربر بسته‌شده هم پاسخ می‌گیرد (chat_allowed=false) تا ظاهر دکمهٔ چت را پنهان کند.
    contact_scope: حوزهٔ خود کاربر اگر تعیین شده باشد، وگرنه گسترده‌ترین پیش‌فرضِ شرکت‌های عضو
    (contact_scope_source: user / company / superuser).
    """
    permission_classes = [permissions.IsAuthenticated, IsChatEnabled]
    allow_chat_blocked = True

    def get(self, request):
        allowed = chat_allowed(request.user)
        scope, source = display_contact_scope(request.user)
        return Response({
            'can_create_group': allowed and is_chat_group_manager(request.user),
            'chat_allowed': allowed,
            'contact_scope': scope,
            'contact_scope_source': source,
        })


# ─── API سیاست‌های چت (طرح دسترسی به چت، ت۸) ───

MSG_POLICY_SELF = 'تغییر دسترسی پیام‌رسانِ خودتان مجاز نیست'
MSG_POLICY_FORBIDDEN = 'شما اجازهٔ تغییر سیاست پیام‌رسان این کاربر را ندارید'
MSG_POLICY_SUPERUSER_BLOCK = 'دسترسی مدیر کل به پیام‌رسان را نمی‌توان بست'
MSG_POLICY_ALL_ONLY_SUPERUSER = 'فقط مدیر کل می‌تواند حوزهٔ «همهٔ شرکت‌ها» را تعیین کند'
MSG_COMPANY_POLICY_FORBIDDEN = 'شما اجازهٔ تغییر حوزهٔ مخاطبان چت این شرکت را ندارید'


def _user_policy_payload(target, policy):
    return {
        'user_id': target.id,
        'chat_allowed': True if policy is None else policy.chat_allowed,
        'contact_scope': '' if policy is None else (policy.contact_scope or ''),
        'updated_by': None if policy is None else policy.updated_by_id,
        'updated_at': None if policy is None or not policy.updated_at else policy.updated_at.isoformat(),
    }


def _company_policy_payload(company, policy):
    from .contact_scope import DEFAULT_COMPANY_SCOPE
    return {
        'company_id': company.id,
        'contact_scope': DEFAULT_COMPANY_SCOPE if policy is None else policy.contact_scope,
        'updated_by': None if policy is None else policy.updated_by_id,
        'updated_at': None if policy is None or not policy.updated_at else policy.updated_at.isoformat(),
    }


class ChatUserPolicyView(APIView):
    """
    GET/PUT /api/communications/policies/users/<user_id>/
    مدیر کل، یا دارندهٔ حق ویرایش کاربر (perm_usr_edit، همان صفحهٔ کاربران) که بر هدف تسلط دارد
    (actor_controls_user). هیچ‌کس سیاست خودش را تغییر نمی‌دهد؛ خواندنِ سیاست خود آزاد است.
    """
    permission_classes = [permissions.IsAuthenticated]

    @staticmethod
    def _can_manage(actor, target):
        from accounts.permission_admin import member_company_ids
        from accounts.scope import actor_controls_user, user_company_ids
        if actor.is_superuser:
            return True
        if not (actor.has_perm('accounts.perm_usr_edit') and actor_controls_user(actor, target)):
            return False
        # کاربر بی‌شرکت زیر تسلط هیچ مدیر شرکتی نیست (مجموعهٔ تهی زیرمجموعهٔ همه است)؛ دست‌کم یک شرکت مشترک لازم است
        return bool(user_company_ids(target) & member_company_ids(actor))

    def _get_target(self, user_id):
        target = User.objects.filter(pk=user_id).first()
        if target is None:
            raise Http404
        return target

    def get(self, request, user_id):
        target = self._get_target(user_id)
        if target.pk != request.user.pk and not self._can_manage(request.user, target):
            raise PermissionDenied(MSG_POLICY_FORBIDDEN)
        from .models import ChatUserPolicy
        return Response(_user_policy_payload(target, ChatUserPolicy.objects.filter(user=target).first()))

    def put(self, request, user_id):
        from accounts.audit_utils import log_audit_event
        from .models import ChatUserPolicy
        actor = request.user
        target = self._get_target(user_id)
        if target.pk == actor.pk:
            raise PermissionDenied(MSG_POLICY_SELF)
        if not self._can_manage(actor, target):
            raise PermissionDenied(MSG_POLICY_FORBIDDEN)
        ser = ChatUserPolicyWriteSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        data = ser.validated_data
        if data.get('chat_allowed') is False and target.is_superuser:
            raise ValidationError({'chat_allowed': MSG_POLICY_SUPERUSER_BLOCK})
        if data.get('contact_scope') == SCOPE_ALL and not actor.is_superuser:
            raise PermissionDenied(MSG_POLICY_ALL_ONLY_SUPERUSER)

        with transaction.atomic():
            policy = ChatUserPolicy.objects.select_for_update().filter(user=target).first()
            before = _user_policy_payload(target, policy)
            new_allowed = data.get('chat_allowed', before['chat_allowed'])
            new_scope = data.get('contact_scope', before['contact_scope'])
            changed = (new_allowed, new_scope) != (before['chat_allowed'], before['contact_scope'])
            if changed:
                if policy is None:
                    policy = ChatUserPolicy(user=target)
                policy.chat_allowed = new_allowed
                policy.contact_scope = new_scope
                policy.updated_by = actor
                policy.save()
                after = _user_policy_payload(target, policy)
                log_audit_event(
                    module='users', action='UPDATE', target_model='ChatUserPolicy',
                    target_object_id=str(target.id),
                    target_repr=f"سیاست پیام‌رسان کاربر {target.username}",
                    severity='warning' if before['chat_allowed'] != new_allowed else 'info',
                    user=actor,
                    before_state={'chat_allowed': before['chat_allowed'], 'contact_scope': before['contact_scope']},
                    after_state={'chat_allowed': after['chat_allowed'], 'contact_scope': after['contact_scope']},
                )
        return Response(_user_policy_payload(target, policy))


class ChatCompanyPolicyView(APIView):
    """
    GET/PUT /api/communications/policies/companies/<company_id>/
    مدیر کل، یا نویسندهٔ ساختار سازمانیِ همان شرکت (has_structure_write_permission + ensure_scoped_write).
    حوزهٔ `all` فقط با مدیر کل.
    """
    permission_classes = [permissions.IsAuthenticated]

    @staticmethod
    def _ensure_can_manage(actor, company):
        if actor.is_superuser:
            return
        from companies.access import ensure_scoped_write
        from companies.permissions import has_structure_write_permission
        if not has_structure_write_permission(actor):
            raise PermissionDenied(MSG_COMPANY_POLICY_FORBIDDEN)
        ensure_scoped_write(actor, company.id, MSG_COMPANY_POLICY_FORBIDDEN)

    def _get_company(self, company_id):
        from companies.models import Company
        company = Company.objects.filter(pk=company_id).first()
        if company is None:
            raise Http404
        return company

    def get(self, request, company_id):
        from .models import ChatCompanyPolicy
        company = self._get_company(company_id)
        self._ensure_can_manage(request.user, company)
        return Response(_company_policy_payload(company, ChatCompanyPolicy.objects.filter(company=company).first()))

    def put(self, request, company_id):
        from accounts.audit_utils import log_audit_event
        from .models import ChatCompanyPolicy
        actor = request.user
        company = self._get_company(company_id)
        self._ensure_can_manage(actor, company)
        ser = ChatCompanyPolicyWriteSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        new_scope = ser.validated_data['contact_scope']
        if new_scope == SCOPE_ALL and not actor.is_superuser:
            raise PermissionDenied(MSG_POLICY_ALL_ONLY_SUPERUSER)

        with transaction.atomic():
            policy = ChatCompanyPolicy.objects.select_for_update().filter(company=company).first()
            before = _company_policy_payload(company, policy)
            if new_scope != before['contact_scope']:
                if policy is None:
                    policy = ChatCompanyPolicy(company=company)
                policy.contact_scope = new_scope
                policy.updated_by = actor
                policy.save()
                log_audit_event(
                    module='settings', action='UPDATE', target_model='ChatCompanyPolicy',
                    target_object_id=str(company.id),
                    target_repr=f"حوزهٔ مخاطبان چت شرکت {company.name}"[:255],
                    user=actor, company_id=company.id,
                    before_state={'contact_scope': before['contact_scope']},
                    after_state={'contact_scope': new_scope},
                )
        return Response(_company_policy_payload(company, policy))


def _reminder_payload(reminder):
    return {
        'id': reminder.pk,
        'message_id': reminder.message_id,
        'conversation_id': reminder.conversation_id,
        'message_text': reminder.message_text,
        'sender_name': reminder.sender_name,
        'remind_at': reminder.remind_at.isoformat(),
        'note': reminder.note,
        'sent_at': reminder.sent_at.isoformat() if reminder.sent_at else None,
        'cancelled_at': reminder.cancelled_at.isoformat() if reminder.cancelled_at else None,
        'created_at': reminder.created_at.isoformat() if reminder.created_at else None,
    }


def _parse_remind_at(raw):
    from django.utils.dateparse import parse_datetime
    from .reminders import ReminderError
    if raw in (None, ''):
        return None
    try:
        value = parse_datetime(raw) if isinstance(raw, str) else None
    except ValueError:
        value = None
    if value is None:
        raise ReminderError('زمان یادآوری نامعتبر است')
    return value


class ChatReminderViewSet(viewsets.ViewSet):
    """
    یادآوری‌های پیام خود کاربر (چ۴): فهرست باز، ساخت، تعویق/یادداشت (PATCH) و لغو (POST cancel/).
    هر ردیف فقط برای صاحبش پیدا می‌شود (ردیف دیگران ← 404). فقط آنلاین؛ صف آفلاین ندارد (تصمیم ۴).
    """
    permission_classes = [permissions.IsAuthenticated, IsChatEnabled]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'chat_message'

    @staticmethod
    def _error(exc):
        return Response({'error': str(exc)}, status=exc.status)

    @staticmethod
    def _pk(pk):
        from .reminders import ReminderError
        try:
            return int(pk)
        except (TypeError, ValueError):
            raise ReminderError('یادآوری یافت نشد', status=404)

    def list(self, request):
        from .reminders import open_reminders
        qs = open_reminders(request.user)
        conv_id = request.query_params.get('conversation_id')
        if conv_id:
            try:
                qs = qs.filter(conversation_id=int(conv_id))
            except (TypeError, ValueError):
                return Response({'error': 'شناسه گفتگو نامعتبر است'}, status=status.HTTP_400_BAD_REQUEST)
        return Response([_reminder_payload(r) for r in qs.order_by('remind_at', 'pk')])

    def create(self, request):
        from .reminders import ReminderError, create_reminder
        try:
            reminder = create_reminder(
                request.user, request.data.get('message_id'), _parse_remind_at(request.data.get('remind_at')),
                request.data.get('note', ''),
            )
        except ReminderError as exc:
            return self._error(exc)
        return Response(_reminder_payload(reminder), status=status.HTTP_201_CREATED)

    def partial_update(self, request, pk=None):
        from .reminders import ReminderError, reschedule_reminder
        data = request.data
        try:
            if 'remind_at' not in data and 'note' not in data:
                raise ReminderError('زمان یا یادداشت تازه لازم است')
            remind_at = None
            if 'remind_at' in data:
                remind_at = _parse_remind_at(data.get('remind_at'))
                if remind_at is None:
                    raise ReminderError('زمان یادآوری لازم است')
            note = (data.get('note') or '') if 'note' in data else None
            reminder = reschedule_reminder(request.user, self._pk(pk), remind_at=remind_at, note=note)
        except ReminderError as exc:
            return self._error(exc)
        return Response(_reminder_payload(reminder))

    @action(detail=True, methods=['post'], url_path='cancel')
    def cancel(self, request, pk=None):
        from .reminders import ReminderError, cancel_reminder
        try:
            reminder = cancel_reminder(request.user, self._pk(pk))
        except ReminderError as exc:
            return self._error(exc)
        return Response(_reminder_payload(reminder))


# ─── کار از پیام (چ۶) ─────────────────────────────────────────────────────────

def _chat_task_payload(user, task, branches):
    """کار چت برای کسی که آن را می‌بیند؛ پاسخ یا دلیل هر شاخه فقط برای سازنده و گیرندهٔ همان شاخه."""
    from workflow.serializers import _dt, _shamsi_dt
    from workflow.substitutes import person
    from .chat_tasks import display_status
    is_creator = task.created_by_id == user.pk
    rows = []
    for b in branches:
        own = is_creator or b.target_user_id == user.pk
        rows.append({
            'task_id': b.pk,
            'revision': b.revision,
            'target': person(b.target_user),
            'is_mine': b.target_user_id == user.pk,
            'is_open': b.is_open,
            'outcome': b.outcome,
            'started_at': _dt(b.started_at),
            'due_at': _dt(b.due_at),
            'due_at_shamsi': _shamsi_dt(b.due_at),
            'closed_at': _dt(b.closed_at),
            'reply': b.reply if own else '',
        })
    conversation = Conversation.objects.filter(pk=task.conversation_id).first()
    return {
        'id': task.pk,
        'title': task.title,
        'description': task.description,
        'priority': task.priority,
        'status': display_status(branches),
        'company_id': task.company_id,
        'section_id': task.section_id,
        'created_by': person(task.created_by),
        'is_creator': is_creator,
        'conversation_id': task.conversation_id,
        'message_id': task.source_message_id,
        'message_text': task.message_text,
        'sender_name': task.sender_name,
        'message_sent_at': _dt(task.message_sent_at),
        # گیرنده‌ای که عضو گفتگو نیست فقط عکس متن و پیوست‌ها را می‌بیند
        'can_open_message': bool(task.source_message_id and conversation is not None
                                 and can_read_conversation(user, conversation)),
        'attachments': [{
            'id': a.pk, 'file_name': a.file_name, 'file_size': a.file_size, 'content_type': a.content_type,
            'has_thumbnail': bool(a.thumbnail),
            'download_url': f'/api/communications/chat-tasks/{task.pk}/attachments/{a.pk}/download/',
        } for a in task.attachments.all()],
        'branches': rows,
        'created_at': _dt(task.created_at),
    }


def _chat_task_response(user, tasks, status_code=status.HTTP_200_OK, many=True):
    from .chat_tasks import _branches
    branches = _branches([t.pk for t in tasks])
    data = [_chat_task_payload(user, t, branches.get(t.pk, [])) for t in tasks]
    return Response(data if many else data[0], status=status_code)


class ChatTaskViewSet(viewsets.ViewSet):
    """
    کار از پیام (چ۶): ساخت (POST)، فهرست کارهای دیدنی (?role=created|received، ?conversation_id)، جزئیات،
    اقدام (POST action/) و دانلود پیوست. کار نادیدنی ← 404. فقط آنلاین؛ صف آفلاین ندارد (تصمیم ۴).
    """
    permission_classes = [permissions.IsAuthenticated, IsChatEnabled]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'chat_message'

    @staticmethod
    def _error(exc):
        return Response({'error': str(exc), 'code': exc.code}, status=exc.status)

    @staticmethod
    def _workflow_error(exc):
        return Response({'error': exc.message_fa, 'code': exc.code}, status=exc.status)

    @staticmethod
    def _due_at(raw):
        from workflow.views import _parse_due_at
        return _parse_due_at(raw)

    def list(self, request):
        from .chat_tasks import chat_tasks_for
        role = request.query_params.get('role') or None
        if role not in (None, 'created', 'received'):
            return Response({'error': 'نقش نامعتبر است'}, status=status.HTTP_400_BAD_REQUEST)
        conv_id = request.query_params.get('conversation_id') or None
        if conv_id is not None:
            try:
                conv_id = int(conv_id)
            except (TypeError, ValueError):
                return Response({'error': 'شناسه گفتگو نامعتبر است'}, status=status.HTTP_400_BAD_REQUEST)
        return _chat_task_response(request.user, chat_tasks_for(request.user, role=role, conversation_id=conv_id))

    def retrieve(self, request, pk=None):
        from .chat_tasks import ChatTaskError, visible_chat_task
        try:
            task = visible_chat_task(request.user, pk)
        except ChatTaskError as exc:
            return self._error(exc)
        return _chat_task_response(request.user, [task], many=False)

    def create(self, request):
        from workflow.errors import WorkflowError
        from .chat_tasks import ChatTaskError, create_chat_task
        data = request.data
        if not hasattr(data, 'get'):
            return Response({'error': 'بدنهٔ درخواست نامعتبر است'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            task = create_chat_task(
                request.user, data.get('message_id'), company_id=data.get('company_id'),
                targets=data.get('targets'), title=data.get('title') or '', description=data.get('description') or '',
                priority=data.get('priority') or '', section_id=data.get('section_id'),
                due_at=self._due_at(data.get('due_at')),
            )
        except ChatTaskError as exc:
            return self._error(exc)
        except WorkflowError as exc:
            return self._workflow_error(exc)
        return _chat_task_response(request.user, [task], status_code=status.HTTP_201_CREATED, many=False)

    @action(detail=True, methods=['post'], url_path='action')
    def act(self, request, pk=None):
        from workflow.errors import WorkflowError
        from .chat_tasks import ChatTaskError, act_on_chat_task, visible_chat_task
        data = request.data
        if not hasattr(data, 'get'):
            return Response({'error': 'بدنهٔ درخواست نامعتبر است'}, status=status.HTTP_400_BAD_REQUEST)
        revision = data.get('revision')
        try:
            task = visible_chat_task(request.user, pk)
            act_on_chat_task(
                request.user, task, str(data.get('action') or ''), branch_id=data.get('task_id'),
                reason=data.get('reason') if data.get('reason') is not None else '',
                due_at=self._due_at(data.get('due_at')),
                revision=revision if isinstance(revision, int) else None,
            )
        except ChatTaskError as exc:
            return self._error(exc)
        except WorkflowError as exc:
            return self._workflow_error(exc)
        return _chat_task_response(request.user, [task], many=False)

    @action(detail=True, methods=['get'], url_path=r'attachments/(?P<att_id>\d+)/download')
    def download(self, request, pk=None, att_id=None):
        from .chat_tasks import ChatTaskError, visible_chat_task
        try:
            task = visible_chat_task(request.user, pk)
        except ChatTaskError as exc:
            return self._error(exc)
        att = task.attachments.filter(pk=att_id).first()
        if att is None:
            raise NotFound('پیوست یافت نشد')
        return chat_file_response(request, att)
