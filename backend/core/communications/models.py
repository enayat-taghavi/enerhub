from django.db import models, transaction
from django.db.models.signals import post_delete
from django.dispatch import receiver
from django.conf import settings
from django.contrib.contenttypes.models import ContentType
from django.contrib.contenttypes.fields import GenericForeignKey
from django.utils import timezone
from common.sync_models import SyncModelMixin
from .reactions import ALLOWED_REACTION_EMOJIS


class ConversationType(models.TextChoices):
    DIRECT = 'direct', 'گفتگوی دو‌نفره'
    GROUP = 'group', 'گروه'
    ANNOUNCEMENT = 'announcement', 'اطلاعیه عمومی'


class Conversation(SyncModelMixin):
    title = models.CharField(max_length=255, null=True, blank=True, verbose_name="عنوان گفتگو")
    conv_type = models.CharField(
        max_length=25,
        choices=ConversationType.choices,
        default=ConversationType.DIRECT,
        verbose_name="نوع گفتگو"
    )
    warehouse_id = models.IntegerField(
        null=True,
        blank=True,
        db_index=True,
        db_column='warehouse_id',
        verbose_name="شناسهٔ انبار"
    )
    participants = models.ManyToManyField(
        settings.AUTH_USER_MODEL,
        related_name='chat_conversations',
        blank=True,
        verbose_name="اعضا"
    )
    is_active = models.BooleanField(default=True, verbose_name="فعال")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="تاریخ ایجاد")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="تاریخ بروزرسانی")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_conversations',
        verbose_name="ایجادکننده"
    )

    def __init__(self, *args, **kwargs):
        if 'warehouse' in kwargs:
            wh = kwargs.pop('warehouse')
            if 'warehouse_id' not in kwargs:
                kwargs['warehouse_id'] = getattr(wh, 'id', wh) if wh is not None else None
        super().__init__(*args, **kwargs)

    @property
    def warehouse(self):
        """سازگاری رو به عقب — خواندن انبار مرتبط بدون وابستگی به اپ انبار."""
        if not self.warehouse_id:
            return None
        from platform_core.registry import resolve_entity
        return resolve_entity('warehouse', self.warehouse_id)

    @warehouse.setter
    def warehouse(self, val):
        self.warehouse_id = getattr(val, 'id', val) if val is not None else None

    class Meta:
        ordering = ['-updated_at']
        base_manager_name = 'all_objects'
        verbose_name = "گفتگو / اتاق چت"
        verbose_name_plural = "گفتگوها / اتاق‌های چت"
        indexes = [
            models.Index(fields=['warehouse_id', 'conv_type', 'updated_at']),
        ]

    def __str__(self):
        return self.title or f"{self.get_conv_type_display()} ({self.id})"


class Message(SyncModelMixin):
    client_temp_id = models.CharField(
        max_length=100,
        null=True,
        blank=True,
        db_index=True,
        verbose_name="شناسه یکتایی کلاینت"
    )
    conversation = models.ForeignKey(
        Conversation,
        on_delete=models.CASCADE,
        related_name='messages',
        verbose_name="گفتگو"
    )
    sender = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='sent_chat_messages',
        verbose_name="فرستنده"
    )
    text = models.TextField(blank=True, null=True, verbose_name="متن پیام")
    reply_to = models.ForeignKey(
        'self',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='replies',
        verbose_name="پاسخ به"
    )
    forwarded_from_message = models.ForeignKey(
        'self',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='forwards',
        verbose_name="بازارسال از پیام"
    )
    forwarded_from_name = models.CharField(
        max_length=150,
        null=True,
        blank=True,
        verbose_name="نام فرستنده اصلی بازارسال"
    )
    is_system = models.BooleanField(default=False, verbose_name="پیام سیستمی")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True, verbose_name="تاریخ ارسال")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="تاریخ بروزرسانی")
    read_by = models.ManyToManyField(
        settings.AUTH_USER_MODEL,
        related_name='read_chat_messages',
        blank=True,
        verbose_name="خوانده‌شده توسط"
    )

    class Meta:
        ordering = ['created_at']
        base_manager_name = 'all_objects'
        verbose_name = "پیام گفتگو"
        verbose_name_plural = "پیام‌های گفتگو"
        indexes = [
            models.Index(fields=['conversation', 'created_at']),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=['conversation', 'sender', 'client_temp_id'],
                name='unique_message_client_temp_id',
                condition=models.Q(client_temp_id__isnull=False)
            )
        ]

    def __str__(self):
        return f"{self.sender}: {self.text[:30] if self.text else '[پیوست]'}"


class PreviewStatus(models.TextChoices):
    PENDING = 'pending', 'در انتظار'
    READY = 'ready', 'آماده'
    NONE = 'none', 'بی‌پیش‌نمایش'
    FAILED = 'failed', 'ناموفق'


class MessageAttachment(SyncModelMixin):
    message = models.ForeignKey(
        Message,
        on_delete=models.CASCADE,
        related_name='attachments',
        verbose_name="پیام"
    )
    file = models.FileField(upload_to='chat_attachments/%Y/%m/', verbose_name="فایل ضمیمه")
    file_name = models.CharField(max_length=255, verbose_name="نام فایل")
    file_size = models.PositiveIntegerField(default=0, verbose_name="حجم بایت")
    content_type = models.CharField(max_length=100, default='application/octet-stream', verbose_name="نوع فایل")
    thumbnail = models.ImageField(upload_to='chat_attachments/thumbs/%Y/%m/', null=True, blank=True, verbose_name="بندانگشتی")
    width = models.PositiveIntegerField(null=True, blank=True, verbose_name="عرض (پیکسل)")
    height = models.PositiveIntegerField(null=True, blank=True, verbose_name="ارتفاع (پیکسل)")
    page_count = models.PositiveIntegerField(null=True, blank=True, verbose_name="تعداد صفحه")
    duration = models.PositiveIntegerField(null=True, blank=True, verbose_name="مدت (ثانیه)")
    preview_status = models.CharField(
        max_length=10, choices=PreviewStatus.choices, default=PreviewStatus.PENDING, verbose_name="وضعیت پیش‌نمایش"
    )
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="تاریخ ثبت")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="تاریخ بروزرسانی")

    class Meta:
        base_manager_name = 'all_objects'
        verbose_name = "پیوست پیام"
        verbose_name_plural = "پیوست‌های پیام"

    def __str__(self):
        return self.file_name

    def delete(self, *args, **kwargs):
        safe_delete_attachment_files(self)
        return super().delete(*args, **kwargs)


def chat_file_in_use(name, exclude_attachment_pk=None) -> bool:
    """
    شمارش ارجاع فایل چت (یک جا برای همهٔ مسیرهای حذف): نام فایل هنوز در پیوست پیام دیگری (مثلاً بازارسال) یا
    پیوست کار چت (چ۶، ChatTaskAttachment) به‌عنوان فایل یا بندانگشتی آمده است؟ تا وقتی آمده، فایل روی دیسک می‌ماند.
    """
    if not name:
        return False
    others = MessageAttachment.all_objects.all()
    if exclude_attachment_pk is not None:
        others = others.exclude(pk=exclude_attachment_pk)
    if others.filter(models.Q(file=name) | models.Q(thumbnail=name)).exists():
        return True
    return ChatTaskAttachment.objects.filter(models.Q(file=name) | models.Q(thumbnail=name)).exists()


def _delete_stored_file(field, name, label, exclude_attachment_pk=None):
    """
    حذف فایل فیزیکی فقط پس از commit و با بررسی دوبارهٔ شمارش ارجاع (چ۸): اگر تراکنش برگردد، فایل
    می‌ماند؛ اگر در همین فاصله کار چتی یا پیوست دیگری به فایل اشاره کرده باشد، فایل می‌ماند.
    """
    storage = field.storage

    def _run():
        if chat_file_in_use(name, exclude_attachment_pk=exclude_attachment_pk):
            return
        try:
            storage.delete(name)
        except Exception as exc:
            import logging
            logging.getLogger(__name__).warning("[%s] %s delete failed: %s", label, name, exc)

    transaction.on_commit(_run)


def safe_delete_attachment_files(attachment):
    """
    حذف ایمن فایل فیزیکی و بندانگشتی پیوست با شمارش ارجاع (chat_file_in_use): اگر پیوست پیام دیگری (مثلاً
    بازارسال) یا کار چتی به همان فایل یا بندانگشتی اشاره کند، فایل فیزیکی روی دیسک حفظ می‌شود.
    """
    if not attachment:
        return
    file_name = attachment.file.name if attachment.file else None
    thumb_name = attachment.thumbnail.name if attachment.thumbnail else None
    if file_name and not chat_file_in_use(file_name, exclude_attachment_pk=attachment.pk):
        _delete_stored_file(attachment.file, file_name, 'safe_delete_attachment_files', attachment.pk)
    if thumb_name and not chat_file_in_use(thumb_name, exclude_attachment_pk=attachment.pk):
        _delete_stored_file(attachment.thumbnail, thumb_name, 'safe_delete_attachment_files', attachment.pk)


@receiver(post_delete, sender=MessageAttachment)
def on_message_attachment_post_delete(sender, instance, **kwargs):
    """
    هوک پس از حذف پیوست؛ در صورت حذف مستقیم از کوئری‌ست یا حذف آبشاری از Message.delete،
    تنها در صورتی فایل فیزیکی را از دیسک پاک می‌کند که هیچ پیوست یا کار چتی دیگری به آن اشاره نداشته باشد.
    """
    file_name = instance.file.name if instance.file else None
    thumb_name = instance.thumbnail.name if instance.thumbnail else None
    if file_name and not chat_file_in_use(file_name):
        _delete_stored_file(instance.file, file_name, 'attachment post_delete')
    if thumb_name and not chat_file_in_use(thumb_name):
        _delete_stored_file(instance.thumbnail, thumb_name, 'attachment post_delete')


class MessageReaction(models.Model):
    message = models.ForeignKey(
        Message,
        on_delete=models.CASCADE,
        related_name='reactions',
        verbose_name="پیام"
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='message_reactions',
        verbose_name="کاربر"
    )
    emoji = models.CharField(
        max_length=16,
        choices=ALLOWED_REACTION_EMOJIS,
        verbose_name="ایموجی واکنش"
    )
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="زمان ثبت")

    class Meta:
        verbose_name = "واکنش به پیام"
        verbose_name_plural = "واکنش‌های پیام"
        indexes = [
            models.Index(fields=['message', 'emoji']),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=['message', 'user'],
                name='unique_message_user_reaction'
            )
        ]

    def __str__(self):
        return f"{self.user}: {self.emoji} on Message #{self.message_id}"


class MessageHidden(models.Model):
    """«حذف برای من»: پیام فقط برای همین کاربر پنهان می‌شود؛ پیام و فایل‌هایش دست‌نخورده می‌مانند (چ۲)"""
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='hidden_chat_messages',
        verbose_name="کاربر"
    )
    message = models.ForeignKey(
        Message,
        on_delete=models.CASCADE,
        related_name='hidden_for',
        verbose_name="پیام"
    )
    hidden_at = models.DateTimeField(auto_now_add=True, verbose_name="زمان پنهان‌سازی")

    class Meta:
        verbose_name = "پیام پنهان‌شده برای کاربر"
        verbose_name_plural = "پیام‌های پنهان‌شده برای کاربر"
        constraints = [
            models.UniqueConstraint(
                fields=['user', 'message'],
                name='unique_message_hidden_user'
            )
        ]

    def __str__(self):
        return f"{self.user} hid Message #{self.message_id}"


class ChatReminder(models.Model):
    """
    یادآوری پیام برای خود کاربر (چ۴). عکس متن و نام فرستنده نگه داشته می‌شود تا با حذف پیام، یادآوری
    بی‌معنی نشود. ارسال فقط یک بار: زمان‌بند ردیف رسیده را با قفل برمی‌دارد و sent_at را در همان تراکنش می‌زند.
    """
    MAX_OPEN_PER_USER = 100
    NOTE_MAX_LENGTH = 500
    SNAPSHOT_MAX_LENGTH = 1000

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='chat_reminders',
        verbose_name="کاربر"
    )
    message = models.ForeignKey(
        Message,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='reminders',
        verbose_name="پیام"
    )
    conversation_id = models.BigIntegerField(db_index=True, verbose_name="شناسهٔ گفتگو")
    message_text = models.TextField(blank=True, default='', verbose_name="عکس متن پیام")
    sender_name = models.CharField(max_length=150, blank=True, default='', verbose_name="نام فرستنده")
    remind_at = models.DateTimeField(verbose_name="زمان یادآوری")
    note = models.CharField(max_length=500, blank=True, default='', verbose_name="یادداشت")
    sent_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان ارسال")
    cancelled_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان لغو")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="زمان ساخت")

    class Meta:
        ordering = ['remind_at', 'pk']
        verbose_name = "یادآوری پیام"
        verbose_name_plural = "یادآوری‌های پیام"
        indexes = [
            models.Index(fields=['remind_at'], name='chat_reminder_due_idx',
                         condition=models.Q(sent_at__isnull=True, cancelled_at__isnull=True)),
            models.Index(fields=['user', 'sent_at', 'cancelled_at'], name='chat_reminder_user_open_idx'),
        ]

    @property
    def is_open(self):
        return self.sent_at is None and self.cancelled_at is None

    def __str__(self):
        return f"Reminder #{self.pk} for {self.user_id} at {self.remind_at}"


class ChatTaskPriority(models.TextChoices):
    NORMAL = 'normal', 'عادی'
    URGENT = 'urgent', 'فوری'


class ChatTask(models.Model):
    """
    کار ساخته‌شده از پیام چت (چ۶). خود کار و گیرنده‌ها در موتور گردش (communications.chat_task، فقط ارجاع، هر
    گیرنده یک شاخه)؛ این ردیف عنوان، اولویت و عکس پیام منبع را نگه می‌دارد تا با حذف پیام، کار نشکند.
    وضعیت نمایشی از کارهای موتور ساخته می‌شود (ذخیره نمی‌شود).
    """
    TITLE_MAX_LENGTH = 200
    DESCRIPTION_MAX_LENGTH = 4000
    SNAPSHOT_MAX_LENGTH = 1000

    company = models.ForeignKey('companies.Company', on_delete=models.PROTECT, related_name='chat_tasks',
                                verbose_name="شرکت")
    section = models.ForeignKey('companies.ProjectSection', on_delete=models.SET_NULL, null=True, blank=True,
                                related_name='chat_tasks', verbose_name="بخش")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name='created_chat_tasks', verbose_name="سازنده")
    title = models.CharField(max_length=200, verbose_name="عنوان")
    description = models.TextField(blank=True, default='', verbose_name="توضیح")
    priority = models.CharField(max_length=10, choices=ChatTaskPriority.choices, default=ChatTaskPriority.NORMAL,
                                verbose_name="اولویت")
    source_message = models.ForeignKey(Message, on_delete=models.SET_NULL, null=True, blank=True,
                                       related_name='chat_tasks', verbose_name="پیام منبع")
    conversation_id = models.BigIntegerField(db_index=True, verbose_name="شناسهٔ گفتگو")
    message_text = models.TextField(blank=True, default='', verbose_name="عکس متن پیام")
    sender_name = models.CharField(max_length=150, blank=True, default='', verbose_name="نام فرستنده")
    message_sent_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان پیام")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="زمان ساخت")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="آخرین تغییر")

    class Meta:
        ordering = ['-created_at', '-pk']
        verbose_name = "کار چت"
        verbose_name_plural = "کارهای چت"
        indexes = [
            models.Index(fields=['created_by', 'created_at'], name='chat_task_creator_idx'),
        ]

    def __str__(self):
        return self.title


class ChatTaskAttachment(models.Model):
    """
    پیوست کار چت (چ۶): همان فایل پیام را ارجاع می‌دهد، بی کپی روی دیسک، و در chat_file_in_use شمرده می‌شود؛
    پس حذف پیام یا پیوستش فایلی را که کاری هنوز دارد پاک نمی‌کند. حذف این ردیف هم هرگز فایلی پاک نمی‌کند.
    """
    chat_task = models.ForeignKey(ChatTask, on_delete=models.CASCADE, related_name='attachments',
                                  verbose_name="کار چت")
    source_attachment = models.ForeignKey(MessageAttachment, on_delete=models.SET_NULL, null=True, blank=True,
                                          related_name='+', verbose_name="پیوست پیام منبع")
    file = models.FileField(upload_to='chat_attachments/%Y/%m/', verbose_name="فایل")
    file_name = models.CharField(max_length=255, verbose_name="نام فایل")
    file_size = models.PositiveIntegerField(default=0, verbose_name="حجم بایت")
    content_type = models.CharField(max_length=100, default='application/octet-stream', verbose_name="نوع فایل")
    thumbnail = models.ImageField(upload_to='chat_attachments/thumbs/%Y/%m/', null=True, blank=True,
                                  verbose_name="بندانگشتی")

    class Meta:
        ordering = ['pk']
        verbose_name = "پیوست کار چت"
        verbose_name_plural = "پیوست‌های کار چت"
        indexes = [
            models.Index(fields=['file'], name='chat_task_att_file_idx'),
        ]

    def __str__(self):
        return self.file_name


class ParticipantRole(models.TextChoices):
    OWNER = 'owner', 'مالک'
    ADMIN = 'admin', 'مدیر گروه'
    MEMBER = 'member', 'عضو'


class ConversationParticipant(SyncModelMixin):
    """مدل اعضای گفتگو و رهگیری آخرین پیام خوانده‌شده بدون تحمیل بار به دیتابیس"""
    conversation = models.ForeignKey(
        Conversation,
        on_delete=models.CASCADE,
        related_name='participant_memberships',
        verbose_name="گفتگو"
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='conversation_participations',
        verbose_name="کاربر"
    )
    last_read_message = models.ForeignKey(
        Message,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='read_by_participants',
        verbose_name="آخرین پیام خوانده‌شده"
    )
    last_delivered_message = models.ForeignKey(
        Message,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='+',
        verbose_name="آخرین پیام تحویل‌شده"
    )
    last_read_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان آخرین خواندن")
    is_muted = models.BooleanField(default=False, verbose_name="بی‌صدا")
    # نقش در گروه؛ عضو حذف‌شده یا خارج‌شده پاک نمی‌شود، فقط left_at می‌گیرد (U1)
    role = models.CharField(
        max_length=10,
        choices=ParticipantRole.choices,
        default=ParticipantRole.MEMBER,
        verbose_name="نقش"
    )
    joined_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان پیوستن")
    left_at = models.DateTimeField(null=True, blank=True, db_index=True, verbose_name="زمان خروج")
    pinned_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان سنجاق گفتگو")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="تاریخ عضویت")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="تاریخ بروزرسانی")

    class Meta:
        base_manager_name = 'all_objects'
        verbose_name = "عضو گفتگو"
        verbose_name_plural = "اعضای گفتگو"
        constraints = [
            models.UniqueConstraint(
                fields=['conversation', 'user'],
                name='unique_conversation_participant'
            )
        ]

    def __str__(self):
        return f"{self.user} in {self.conversation}"


class PinnedMessage(models.Model):
    conversation = models.ForeignKey(
        Conversation,
        on_delete=models.CASCADE,
        related_name='pinned_messages',
        verbose_name="گفتگو"
    )
    message = models.ForeignKey(
        Message,
        on_delete=models.CASCADE,
        related_name='pin_records',
        verbose_name="پیام"
    )
    pinned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='pinned_chat_messages',
        verbose_name="سنجاق‌کننده"
    )
    pinned_at = models.DateTimeField(auto_now_add=True, verbose_name="زمان سنجاق پیام")

    class Meta:
        ordering = ['pinned_at', 'id']
        verbose_name = "پیام سنجاق‌شده"
        verbose_name_plural = "پیام‌های سنجاق‌شده"
        constraints = [
            models.UniqueConstraint(
                fields=['conversation', 'message'],
                name='unique_conversation_pinned_message'
            )
        ]

    def __str__(self):
        return f"Pinned msg #{self.message_id} in conv #{self.conversation_id}"


class GenericComment(SyncModelMixin):
    """مدل چندریختی برای کامنت و یادداشت روی کالاها، تسک‌های شمارش، اسناد و حواله‌ها"""
    client_temp_id = models.CharField(
        max_length=100,
        null=True,
        blank=True,
        db_index=True,
        verbose_name="شناسه یکتایی کلاینت"
    )
    
    # ارتباط چندریختی
    content_type = models.ForeignKey(
        ContentType,
        on_delete=models.CASCADE,
        verbose_name="نوع موجودیت"
    )
    object_id = models.CharField(max_length=100, verbose_name="شناسه موجودیت")
    target_object = GenericForeignKey('content_type', 'object_id')
    
    warehouse_id = models.IntegerField(
        null=True,
        blank=True,
        db_index=True,
        db_column='warehouse_id',
        verbose_name="شناسهٔ انبار"
    )
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='authored_comments',
        verbose_name="نویسنده"
    )
    parent = models.ForeignKey(
        'self',
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='replies',
        verbose_name="پاسخ به نظر"
    )
    text = models.TextField(verbose_name="متن نظر")
    mentioned_users = models.ManyToManyField(
        settings.AUTH_USER_MODEL,
        related_name='comment_mentions',
        blank=True,
        verbose_name="کاربران منشن‌شده"
    )
    attachment = models.FileField(upload_to='comment_attachments/%Y/%m/', null=True, blank=True, verbose_name="پیوست")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True, verbose_name="تاریخ ثبت")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="تاریخ بروزرسانی")

    def __init__(self, *args, **kwargs):
        if 'warehouse' in kwargs:
            wh = kwargs.pop('warehouse')
            if 'warehouse_id' not in kwargs:
                kwargs['warehouse_id'] = getattr(wh, 'id', wh) if wh is not None else None
        super().__init__(*args, **kwargs)

    @property
    def warehouse(self):
        """سازگاری رو به عقب — خواندن انبار مرتبط بدون وابستگی به اپ انبار."""
        if not self.warehouse_id:
            return None
        from platform_core.registry import resolve_entity
        return resolve_entity('warehouse', self.warehouse_id)

    @warehouse.setter
    def warehouse(self, val):
        self.warehouse_id = getattr(val, 'id', val) if val is not None else None

    class Meta:
        ordering = ['created_at']
        base_manager_name = 'all_objects'
        verbose_name = "یادداشت و نظر تعاملی"
        verbose_name_plural = "یادداشت‌ها و نظرات تعاملی"
        indexes = [
            models.Index(fields=['content_type', 'object_id', 'created_at']),
            models.Index(fields=['warehouse_id', 'created_at']),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=['content_type', 'object_id', 'author', 'client_temp_id'],
                name='unique_generic_comment_client_temp_id',
                condition=models.Q(client_temp_id__isnull=False)
            )
        ]

    def __str__(self):
        return f"{self.author} on {self.content_type.model} #{self.object_id}: {self.text[:30]}"


class ChatContactScope(models.TextChoices):
    SECTION = 'section', 'فقط بخش'
    PROJECT = 'project', 'فقط پروژه'
    COMPANY = 'company', 'فقط شرکت'
    ALL = 'all', 'همهٔ شرکت‌ها'


class ChatUserPolicy(models.Model):
    """
    سیاست چت هر کاربر (طرح دسترسی به چت، ت۱ و ت۹): نبودن ردیف یعنی پیش‌فرض
    (دسترسی باز و «پیروی از شرکت»). contact_scope خالی یعنی «پیروی از شرکت».
    """
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='chat_policy',
        verbose_name="کاربر"
    )
    chat_allowed = models.BooleanField(default=True, verbose_name="دسترسی به پیام‌رسان")
    contact_scope = models.CharField(
        max_length=20,
        choices=ChatContactScope.choices,
        blank=True,
        default='',
        verbose_name="حوزهٔ مخاطبان"
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='+',
        verbose_name="آخرین تغییردهنده"
    )
    updated_at = models.DateTimeField(auto_now=True, verbose_name="تاریخ بروزرسانی")

    class Meta:
        verbose_name = "سیاست چت کاربر"
        verbose_name_plural = "سیاست‌های چت کاربران"

    def __str__(self):
        return f"{self.user_id}: allowed={self.chat_allowed} scope={self.contact_scope or '-'}"


class ChatCompanyPolicy(models.Model):
    """پیش‌فرض حوزهٔ مخاطبان چت هر شرکت (ت۳)؛ نبودن ردیف یعنی «company»."""
    company = models.OneToOneField(
        'companies.Company',
        on_delete=models.CASCADE,
        related_name='chat_policy',
        verbose_name="شرکت"
    )
    contact_scope = models.CharField(
        max_length=20,
        choices=ChatContactScope.choices,
        default=ChatContactScope.COMPANY,
        verbose_name="حوزهٔ پیش‌فرض مخاطبان"
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='+',
        verbose_name="آخرین تغییردهنده"
    )
    updated_at = models.DateTimeField(auto_now=True, verbose_name="تاریخ بروزرسانی")

    class Meta:
        verbose_name = "سیاست چت شرکت"
        verbose_name_plural = "سیاست‌های چت شرکت‌ها"

    def __str__(self):
        return f"{self.company_id}: scope={self.contact_scope}"


class ChatPresence(models.Model):
    """
    وضعیت حضور و آخرین زمان مشاهده کاربر در چت (فاز ۷).
    کلید اصلی شناسه کاربر است و جدول auth_user تغییر نمی‌کند.
    """
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='chat_presence',
        primary_key=True,
        verbose_name="کاربر"
    )
    last_seen_at = models.DateTimeField(
        default=timezone.now,
        db_index=True,
        verbose_name="آخرین زمان مشاهده"
    )

    class Meta:
        verbose_name = "وضعیت حضور در چت"
        verbose_name_plural = "وضعیت‌های حضور در چت"

    def __str__(self):
        return f"{self.user_id}: {self.last_seen_at}"

