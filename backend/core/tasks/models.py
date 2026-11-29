"""
مدل‌های سیستم کارها و یادآوری‌ها (طرح کارها، بخش ۴.۲).
جدول‌های پیشین کار چت و یادآوری با db_table بازاستفاده شده‌اند.
"""
from django.conf import settings
from django.db import models
from django.utils import timezone


class TaskPriority(models.TextChoices):
    NORMAL = 'normal', 'عادی'
    URGENT = 'urgent', 'فوری'


ChatTaskPriority = TaskPriority


class TaskSource(models.TextChoices):
    MENU = 'menu', 'منو'
    CHAT = 'chat', 'چت'


class ReminderRecurrence(models.TextChoices):
    NONE = 'none', 'بدون تکرار'
    DAILY = 'daily', 'هر روز'
    WEEKLY = 'weekly', 'هر هفته'
    MONTHLY = 'monthly', 'هر ماه'


class TaskAssignmentState(models.TextChoices):
    OPEN = 'open', 'باز'
    IN_PROGRESS = 'in_progress', 'در حال انجام'
    RETURNED = 'returned', 'برگشت‌خورده'
    SUBMITTED = 'submitted', 'منتظر تأیید'
    INFO_REQUESTED = 'info_requested', 'منتظر پاسخ'
    APPROVED = 'approved', 'تأیید شد'
    DONE = 'done', 'انجام شد'
    DECLINED = 'declined', 'رد شد'
    CANCELLED = 'cancelled', 'لغو شد'


class TaskEventKind(models.TextChoices):
    CREATED = 'created', 'ساخت کار'
    STARTED = 'started', 'شروع'
    SUBMITTED = 'submitted', 'تحویل'
    APPROVED = 'approved', 'تأیید'
    RETURNED = 'returned', 'برگشت'
    ASKED = 'asked', 'پرسش'
    ANSWERED = 'answered', 'پاسخ'
    COMMENT = 'comment', 'یادداشت'
    DECLINED = 'declined', 'نمی‌توانم'
    CANCELLED = 'cancelled', 'لغو'
    DUE_CHANGED = 'due_changed', 'تغییر مهلت'


class TaskEventFileKind(models.TextChoices):
    VOICE = 'voice', 'صدا'
    FILE = 'file', 'فایل'


class Task(models.Model):
    """
    کار (منتقل‌شده از ChatTask با حفظ جدول communications_chattask).
    ردیف‌های موجود در source='chat' و needs_approval=False می‌مانند؛
    ردیف‌های تازه به صورت پیش‌فرض source='menu' و needs_approval=True هستند.
    """
    TITLE_MAX_LENGTH = 200
    DESCRIPTION_MAX_LENGTH = 4000
    SNAPSHOT_MAX_LENGTH = 1000

    company = models.ForeignKey(
        'companies.Company',
        on_delete=models.PROTECT,
        related_name='tasks',
        verbose_name="شرکت"
    )
    section = models.ForeignKey(
        'companies.ProjectSection',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='tasks',
        verbose_name="بخش"
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_tasks',
        verbose_name="سازنده"
    )
    title = models.CharField(max_length=200, verbose_name="عنوان")
    description = models.TextField(blank=True, default='', verbose_name="توضیح")
    priority = models.CharField(
        max_length=10,
        choices=TaskPriority.choices,
        default=TaskPriority.NORMAL,
        verbose_name="اولویت"
    )
    source_message = models.ForeignKey(
        'communications.Message',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='tasks',
        verbose_name="پیام منبع"
    )
    conversation_id = models.BigIntegerField(db_index=True, null=True, blank=True, verbose_name="شناسهٔ گفتگو")
    message_text = models.TextField(blank=True, default='', verbose_name="عکس متن پیام")
    sender_name = models.CharField(max_length=150, blank=True, default='', verbose_name="نام فرستنده")
    message_sent_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان پیام")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="زمان ساخت")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="آخرین تغییر")

    # فیلدهای جدید طرح کارها
    source = models.CharField(
        max_length=8,
        choices=TaskSource.choices,
        default=TaskSource.MENU,
        verbose_name="منبع"
    )
    needs_approval = models.BooleanField(default=True, verbose_name="نیاز به تأیید من")
    due_at = models.DateTimeField(null=True, blank=True, verbose_name="مهلت")
    is_closed = models.BooleanField(default=False, db_index=True, verbose_name="بسته شده")
    closed_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان بسته شدن")

    class Meta:
        db_table = 'communications_chattask'
        ordering = ['-created_at', '-pk']
        verbose_name = "کار"
        verbose_name_plural = "کارها"
        indexes = [
            models.Index(fields=['created_by', 'created_at'], name='chat_task_creator_idx'),
        ]

    def __str__(self):
        return self.title

    @property
    def attachments(self):
        """سازگاری با کدهای پیشین ChatTask"""
        return self.message_files


ChatTask = Task


class TaskMessageFile(models.Model):
    """
    پیوست پیام منبع کار (منتقل‌شده از ChatTaskAttachment با حفظ جدول communications_chattaskattachment).
    """
    task = models.ForeignKey(
        Task,
        on_delete=models.CASCADE,
        db_column='chat_task_id',
        related_name='message_files',
        verbose_name="کار"
    )
    source_attachment = models.ForeignKey(
        'communications.MessageAttachment',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='+',
        verbose_name="پیوست پیام منبع"
    )
    file = models.FileField(upload_to='chat_attachments/%Y/%m/', verbose_name="فایل")
    file_name = models.CharField(max_length=255, verbose_name="نام فایل")
    file_size = models.PositiveIntegerField(default=0, verbose_name="حجم بایت")
    content_type = models.CharField(max_length=100, default='application/octet-stream', verbose_name="نوع فایل")
    thumbnail = models.ImageField(
        upload_to='chat_attachments/thumbs/%Y/%m/',
        null=True,
        blank=True,
        verbose_name="بندانگشتی"
    )

    class Meta:
        db_table = 'communications_chattaskattachment'
        ordering = ['pk']
        verbose_name = "پیوست کار چت"
        verbose_name_plural = "پیوست‌های کار چت"
        indexes = [
            models.Index(fields=['file'], name='chat_task_att_file_idx'),
        ]

    def __str__(self):
        return self.file_name


ChatTaskAttachment = TaskMessageFile


class Reminder(models.Model):
    """
    یادآوری (منتقل‌شده از ChatReminder با حفظ جدول communications_chatreminder).
    """
    MAX_OPEN_PER_USER = 100
    NOTE_MAX_LENGTH = 500
    SNAPSHOT_MAX_LENGTH = 1000

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='task_reminders',
        verbose_name="کاربر"
    )
    message = models.ForeignKey(
        'communications.Message',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='reminders',
        verbose_name="پیام"
    )
    conversation_id = models.BigIntegerField(db_index=True, null=True, blank=True, verbose_name="شناسهٔ گفتگو")
    message_text = models.TextField(blank=True, default='', verbose_name="عکس متن پیام")
    sender_name = models.CharField(max_length=150, blank=True, default='', verbose_name="نام فرستنده")
    remind_at = models.DateTimeField(verbose_name="زمان یادآوری")
    note = models.CharField(max_length=500, blank=True, default='', verbose_name="یادداشت")
    sent_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان ارسال")
    cancelled_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان لغو")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="زمان ساخت")

    # فیلدهای جدید طرح کارها
    title = models.CharField(max_length=200, blank=True, default='', verbose_name="عنوان")
    task = models.ForeignKey(
        Task,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='reminders',
        verbose_name="کار"
    )
    recurrence = models.CharField(
        max_length=8,
        choices=ReminderRecurrence.choices,
        default=ReminderRecurrence.NONE,
        verbose_name="تکرار"
    )
    recurrence_until = models.DateField(null=True, blank=True, verbose_name="پایان تکرار")
    previous = models.ForeignKey(
        'self',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='+',
        verbose_name="یادآوری قبلی"
    )

    class Meta:
        db_table = 'communications_chatreminder'
        ordering = ['remind_at', 'pk']
        verbose_name = "یادآوری پیام"
        verbose_name_plural = "یادآوری‌های پیام"
        indexes = [
            models.Index(
                fields=['remind_at'],
                name='chat_reminder_due_idx',
                condition=models.Q(sent_at__isnull=True, cancelled_at__isnull=True)
            ),
            models.Index(
                fields=['user', 'sent_at', 'cancelled_at'],
                name='chat_reminder_user_open_idx'
            ),
        ]

    @property
    def is_open(self):
        return self.sent_at is None and self.cancelled_at is None

    def __str__(self):
        return f"Reminder #{self.pk} for {self.user_id} at {self.remind_at}"


ChatReminder = Reminder


class TaskAssignment(models.Model):
    """
    تخصیص کار (یک ردیف برای هر مسئول انجام - نخ گفتگوی کار).
    """
    task = models.ForeignKey(
        Task,
        on_delete=models.CASCADE,
        related_name='assignments',
        verbose_name="کار"
    )
    assignee = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name='task_assignments',
        verbose_name="مسئول انجام"
    )
    state = models.CharField(
        max_length=16,
        choices=TaskAssignmentState.choices,
        default=TaskAssignmentState.OPEN,
        verbose_name="وضعیت"
    )
    holder = models.CharField(max_length=10, blank=True, default='', verbose_name="دارنده")
    round = models.PositiveSmallIntegerField(default=1, verbose_name="دور")
    revision = models.PositiveIntegerField(default=0, verbose_name="شمارهٔ ویرایش")
    current_wf_task_id = models.BigIntegerField(null=True, blank=True, db_index=True, verbose_name="کار جاری موتور")
    root_wf_task_id = models.BigIntegerField(null=True, blank=True, verbose_name="کار ریشه موتور")
    due_at = models.DateTimeField(null=True, blank=True, verbose_name="مهلت")
    started_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان شروع")
    submitted_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان تحویل")
    closed_at = models.DateTimeField(null=True, blank=True, verbose_name="زمان بسته شدن")
    created_at = models.DateTimeField(default=timezone.now, verbose_name="زمان ساخت")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="آخرین تغییر")

    class Meta:
        db_table = 'tasks_taskassignment'
        constraints = [
            models.UniqueConstraint(fields=['task', 'assignee'], name='task_assignment_unique'),
        ]
        indexes = [
            models.Index(fields=['assignee', 'state'], name='task_assignment_assignee_idx'),
        ]
        verbose_name = "تخصیص کار"
        verbose_name_plural = "تخصیص‌های کار"

    def __str__(self):
        return f"Assignment #{self.pk} (Task #{self.task_id} -> {self.assignee_id}: {self.state})"


class TaskEvent(models.Model):
    """
    رویداد کار (خط زمانی کار).
    """
    task = models.ForeignKey(
        Task,
        on_delete=models.CASCADE,
        related_name='events',
        verbose_name="کار"
    )
    assignment = models.ForeignKey(
        TaskAssignment,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='events',
        verbose_name="تخصیص"
    )
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='+',
        verbose_name="اقدام‌کننده"
    )
    on_behalf_of = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='+',
        verbose_name="به جانشینی از"
    )
    kind = models.CharField(
        max_length=16,
        choices=TaskEventKind.choices,
        verbose_name="نوع رویداد"
    )
    text = models.TextField(blank=True, default='', verbose_name="متن")
    round = models.PositiveSmallIntegerField(default=1, verbose_name="دور")
    wf_task_id = models.BigIntegerField(null=True, blank=True, verbose_name="شناسه کار موتور")
    created_at = models.DateTimeField(default=timezone.now, verbose_name="زمان رویداد")

    class Meta:
        db_table = 'tasks_taskevent'
        ordering = ('created_at', 'pk')
        indexes = [
            models.Index(fields=['task', 'created_at'], name='task_event_task_idx'),
        ]
        verbose_name = "رویداد کار"
        verbose_name_plural = "رویدادهای کار"

    def __str__(self):
        return f"Event #{self.pk} ({self.kind} on Task #{self.task_id})"


class TaskEventFile(models.Model):
    """
    فایل‌های متصل به رویداد کار (صدا یا سند).
    """
    event = models.ForeignKey(
        TaskEvent,
        on_delete=models.CASCADE,
        related_name='files',
        verbose_name="رویداد"
    )
    attachment = models.ForeignKey(
        'attachments.Attachment',
        on_delete=models.PROTECT,
        related_name='+',
        verbose_name="پیوست"
    )
    kind = models.CharField(
        max_length=8,
        choices=TaskEventFileKind.choices,
        verbose_name="نوع فایل"
    )
    duration_seconds = models.PositiveIntegerField(null=True, blank=True, verbose_name="مدت به ثانیه")
    order = models.PositiveSmallIntegerField(default=0, verbose_name="ترتیب")

    class Meta:
        db_table = 'tasks_taskeventfile'
        ordering = ('order', 'pk')
        verbose_name = "فایل رویداد کار"
        verbose_name_plural = "فایل‌های رویداد کار"

    def __str__(self):
        return f"EventFile #{self.pk} ({self.kind} for Event #{self.event_id})"


class TaskUserPolicy(models.Model):
    """
    سیاست دسترسی کاربر به کارها (یک ردیف به ازای کاربر). نبودن ردیف یعنی مجاز است.
    """
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='task_policy',
        verbose_name="کاربر"
    )
    tasks_allowed = models.BooleanField(default=True, verbose_name="دسترسی به کارها")
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='+',
        verbose_name="تغییردهنده"
    )
    updated_at = models.DateTimeField(auto_now=True, verbose_name="آخرین تغییر")

    class Meta:
        db_table = 'tasks_taskuserpolicy'
        verbose_name = "سیاست دسترسی کاربر به کارها"
        verbose_name_plural = "سیاست‌های دسترسی کاربران به کارها"

    def __str__(self):
        return f"TaskPolicy for {self.user_id}: allowed={self.tasks_allowed}"
