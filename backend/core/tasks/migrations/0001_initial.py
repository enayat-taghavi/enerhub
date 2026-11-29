import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    initial = True

    dependencies = [
        ('communications', '0009_chat_task'),
        ('companies', '0002_project_bank_short_name'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.SeparateDatabaseAndState(
            database_operations=[],
            state_operations=[
                migrations.CreateModel(
                    name='Task',
                    fields=[
                        ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                        ('title', models.CharField(max_length=200, verbose_name='عنوان')),
                        ('description', models.TextField(blank=True, default='', verbose_name='توضیح')),
                        ('priority', models.CharField(choices=[('normal', 'عادی'), ('urgent', 'فوری')], default='normal', max_length=10, verbose_name='اولویت')),
                        ('conversation_id', models.BigIntegerField(db_index=True, verbose_name='شناسهٔ گفتگو')),
                        ('message_text', models.TextField(blank=True, default='', verbose_name='عکس متن پیام')),
                        ('sender_name', models.CharField(blank=True, default='', max_length=150, verbose_name='نام فرستنده')),
                        ('message_sent_at', models.DateTimeField(blank=True, null=True, verbose_name='زمان پیام')),
                        ('created_at', models.DateTimeField(auto_now_add=True, verbose_name='زمان ساخت')),
                        ('updated_at', models.DateTimeField(auto_now=True, verbose_name='آخرین تغییر')),
                        ('company', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='tasks', to='companies.company', verbose_name='شرکت')),
                        ('created_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='created_tasks', to=settings.AUTH_USER_MODEL, verbose_name='سازنده')),
                        ('section', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='tasks', to='companies.projectsection', verbose_name='بخش')),
                        ('source_message', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='tasks', to='communications.message', verbose_name='پیام منبع')),
                    ],
                    options={
                        'verbose_name': 'کار',
                        'verbose_name_plural': 'کارها',
                        'ordering': ['-created_at', '-pk'],
                        'db_table': 'communications_chattask',
                    },
                ),
                migrations.CreateModel(
                    name='TaskMessageFile',
                    fields=[
                        ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                        ('file', models.FileField(upload_to='chat_attachments/%Y/%m/', verbose_name='فایل')),
                        ('file_name', models.CharField(max_length=255, verbose_name='نام فایل')),
                        ('file_size', models.PositiveIntegerField(default=0, verbose_name='حجم بایت')),
                        ('content_type', models.CharField(default='application/octet-stream', max_length=100, verbose_name='نوع فایل')),
                        ('thumbnail', models.ImageField(blank=True, null=True, upload_to='chat_attachments/thumbs/%Y/%m/', verbose_name='بندانگشتی')),
                        ('task', models.ForeignKey(db_column='chat_task_id', on_delete=django.db.models.deletion.CASCADE, related_name='message_files', to='tasks.task', verbose_name='کار')),
                        ('source_attachment', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to='communications.messageattachment', verbose_name='پیوست پیام منبع')),
                    ],
                    options={
                        'verbose_name': 'پیوست کار چت',
                        'verbose_name_plural': 'پیوست\u200cهای کار چت',
                        'ordering': ['pk'],
                        'db_table': 'communications_chattaskattachment',
                    },
                ),
                migrations.CreateModel(
                    name='Reminder',
                    fields=[
                        ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                        ('conversation_id', models.BigIntegerField(db_index=True, verbose_name='شناسهٔ گفتگو')),
                        ('message_text', models.TextField(blank=True, default='', verbose_name='عکس متن پیام')),
                        ('sender_name', models.CharField(blank=True, default='', max_length=150, verbose_name='نام فرستنده')),
                        ('remind_at', models.DateTimeField(verbose_name='زمان یادآوری')),
                        ('note', models.CharField(blank=True, default='', max_length=500, verbose_name='یادداشت')),
                        ('sent_at', models.DateTimeField(blank=True, null=True, verbose_name='زمان ارسال')),
                        ('cancelled_at', models.DateTimeField(blank=True, null=True, verbose_name='زمان لغو')),
                        ('created_at', models.DateTimeField(auto_now_add=True, verbose_name='زمان ساخت')),
                        ('message', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='reminders', to='communications.message', verbose_name='پیام')),
                        ('user', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='task_reminders', to=settings.AUTH_USER_MODEL, verbose_name='کاربر')),
                    ],
                    options={
                        'verbose_name': 'یادآوری پیام',
                        'verbose_name_plural': 'یادآوری\u200cهای پیام',
                        'ordering': ['remind_at', 'pk'],
                        'db_table': 'communications_chatreminder',
                        'indexes': [
                            models.Index(condition=models.Q(('cancelled_at__isnull', True), ('sent_at__isnull', True)), fields=['remind_at'], name='chat_reminder_due_idx'),
                            models.Index(fields=['user', 'sent_at', 'cancelled_at'], name='chat_reminder_user_open_idx'),
                        ],
                    },
                ),
                migrations.AddIndex(
                    model_name='task',
                    index=models.Index(fields=['created_by', 'created_at'], name='chat_task_creator_idx'),
                ),
                migrations.AddIndex(
                    model_name='taskmessagefile',
                    index=models.Index(fields=['file'], name='chat_task_att_file_idx'),
                ),
            ],
        ),
    ]
