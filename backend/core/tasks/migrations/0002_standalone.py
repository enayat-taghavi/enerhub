import django.db.models.deletion
import django.utils.timezone
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('tasks', '0001_initial'),
        ('communications', '0010_move_task_models'),
        ('attachments', '0002_staged_upload'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name='reminder',
            name='previous',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to='tasks.reminder', verbose_name='یادآوری قبلی'),
        ),
        migrations.AddField(
            model_name='reminder',
            name='recurrence',
            field=models.CharField(choices=[('none', 'بدون تکرار'), ('daily', 'هر روز'), ('weekly', 'هر هفته'), ('monthly', 'هر ماه')], default='none', max_length=8, verbose_name='تکرار'),
        ),
        migrations.AddField(
            model_name='reminder',
            name='recurrence_until',
            field=models.DateField(blank=True, null=True, verbose_name='پایان تکرار'),
        ),
        migrations.AddField(
            model_name='reminder',
            name='task',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='reminders', to='tasks.task', verbose_name='کار'),
        ),
        migrations.AddField(
            model_name='reminder',
            name='title',
            field=models.CharField(blank=True, default='', max_length=200, verbose_name='عنوان'),
        ),
        migrations.AddField(
            model_name='task',
            name='closed_at',
            field=models.DateTimeField(blank=True, null=True, verbose_name='زمان بسته شدن'),
        ),
        migrations.AddField(
            model_name='task',
            name='due_at',
            field=models.DateTimeField(blank=True, null=True, verbose_name='مهلت'),
        ),
        migrations.AddField(
            model_name='task',
            name='is_closed',
            field=models.BooleanField(db_index=True, default=False, verbose_name='بسته شده'),
        ),
        # گام اول: افزودن با مقدار پیش‌فرض ردیف‌های موجود
        migrations.AddField(
            model_name='task',
            name='needs_approval',
            field=models.BooleanField(default=False, verbose_name='نیاز به تأیید من'),
        ),
        migrations.AddField(
            model_name='task',
            name='source',
            field=models.CharField(choices=[('menu', 'منو'), ('chat', 'چت')], default='chat', max_length=8, verbose_name='منبع'),
        ),
        # گام دوم: تغییر پیش‌فرض به مقادیر ردیف‌های آینده
        migrations.AlterField(
            model_name='task',
            name='needs_approval',
            field=models.BooleanField(default=True, verbose_name='نیاز به تأیید من'),
        ),
        migrations.AlterField(
            model_name='task',
            name='source',
            field=models.CharField(choices=[('menu', 'منو'), ('chat', 'چت')], default='menu', max_length=8, verbose_name='منبع'),
        ),
        migrations.AlterField(
            model_name='reminder',
            name='conversation_id',
            field=models.BigIntegerField(blank=True, db_index=True, null=True, verbose_name='شناسهٔ گفتگو'),
        ),
        migrations.AlterField(
            model_name='task',
            name='conversation_id',
            field=models.BigIntegerField(blank=True, db_index=True, null=True, verbose_name='شناسهٔ گفتگو'),
        ),
        migrations.CreateModel(
            name='TaskAssignment',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('state', models.CharField(choices=[('open', 'باز'), ('in_progress', 'در حال انجام'), ('returned', 'برگشت\u200cخورده'), ('submitted', 'منتظر تأیید'), ('info_requested', 'منتظر پاسخ'), ('approved', 'تأیید شد'), ('done', 'انجام شد'), ('declined', 'رد شد'), ('cancelled', 'لغو شد')], default='open', max_length=16, verbose_name='وضعیت')),
                ('holder', models.CharField(blank=True, default='', max_length=10, verbose_name='دارنده')),
                ('round', models.PositiveSmallIntegerField(default=1, verbose_name='دور')),
                ('revision', models.PositiveIntegerField(default=0, verbose_name='شمارهٔ ویرایش')),
                ('current_wf_task_id', models.BigIntegerField(blank=True, db_index=True, null=True, verbose_name='کار جاری موتور')),
                ('root_wf_task_id', models.BigIntegerField(blank=True, null=True, verbose_name='کار ریشه موتور')),
                ('due_at', models.DateTimeField(blank=True, null=True, verbose_name='مهلت')),
                ('started_at', models.DateTimeField(blank=True, null=True, verbose_name='زمان شروع')),
                ('submitted_at', models.DateTimeField(blank=True, null=True, verbose_name='زمان تحویل')),
                ('closed_at', models.DateTimeField(blank=True, null=True, verbose_name='زمان بسته شدن')),
                ('created_at', models.DateTimeField(default=django.utils.timezone.now, verbose_name='زمان ساخت')),
                ('updated_at', models.DateTimeField(auto_now=True, verbose_name='آخرین تغییر')),
                ('assignee', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='task_assignments', to=settings.AUTH_USER_MODEL, verbose_name='مسئول انجام')),
                ('task', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='assignments', to='tasks.task', verbose_name='کار')),
            ],
            options={
                'verbose_name': 'تخصیص کار',
                'verbose_name_plural': 'تخصیص\u200cهای کار',
                'db_table': 'tasks_taskassignment',
            },
        ),
        migrations.CreateModel(
            name='TaskEvent',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('kind', models.CharField(choices=[('created', 'ساخت کار'), ('started', 'شروع'), ('submitted', 'تحویل'), ('approved', 'تأیید'), ('returned', 'برگشت'), ('asked', 'پرسش'), ('answered', 'پاسخ'), ('comment', 'یادداشت'), ('declined', 'نمی\u200cتوانم'), ('cancelled', 'لغو'), ('due_changed', 'تغییر مهلت')], max_length=16, verbose_name='نوع رویداد')),
                ('text', models.TextField(blank=True, default='', verbose_name='متن')),
                ('round', models.PositiveSmallIntegerField(default=1, verbose_name='دور')),
                ('wf_task_id', models.BigIntegerField(blank=True, null=True, verbose_name='شناسه کار موتور')),
                ('created_at', models.DateTimeField(default=django.utils.timezone.now, verbose_name='زمان رویداد')),
                ('actor', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to=settings.AUTH_USER_MODEL, verbose_name='اقدام\u200cکننده')),
                ('assignment', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE, related_name='events', to='tasks.taskassignment', verbose_name='تخصیص')),
                ('on_behalf_of', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to=settings.AUTH_USER_MODEL, verbose_name='به جانشینی از')),
                ('task', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='events', to='tasks.task', verbose_name='کار')),
            ],
            options={
                'verbose_name': 'رویداد کار',
                'verbose_name_plural': 'رویدادهای کار',
                'db_table': 'tasks_taskevent',
                'ordering': ('created_at', 'pk'),
            },
        ),
        migrations.CreateModel(
            name='TaskEventFile',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('kind', models.CharField(choices=[('voice', 'صدا'), ('file', 'فایل')], max_length=8, verbose_name='نوع فایل')),
                ('duration_seconds', models.PositiveIntegerField(blank=True, null=True, verbose_name='مدت به ثانیه')),
                ('order', models.PositiveSmallIntegerField(default=0, verbose_name='ترتیب')),
                ('attachment', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='+', to='attachments.attachment', verbose_name='پیوست')),
                ('event', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='files', to='tasks.taskevent', verbose_name='رویداد')),
            ],
            options={
                'verbose_name': 'فایل رویداد کار',
                'verbose_name_plural': 'فایل\u200cهای رویداد کار',
                'db_table': 'tasks_taskeventfile',
                'ordering': ('order', 'pk'),
            },
        ),
        migrations.CreateModel(
            name='TaskUserPolicy',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('tasks_allowed', models.BooleanField(default=True, verbose_name='دسترسی به کارها')),
                ('updated_at', models.DateTimeField(auto_now=True, verbose_name='آخرین تغییر')),
                ('updated_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to=settings.AUTH_USER_MODEL, verbose_name='تغییردهنده')),
                ('user', models.OneToOneField(on_delete=django.db.models.deletion.CASCADE, related_name='task_policy', to=settings.AUTH_USER_MODEL, verbose_name='کاربر')),
            ],
            options={
                'verbose_name': 'سیاست دسترسی کاربر به کارها',
                'verbose_name_plural': 'سیاست\u200cهای دسترسی کاربران به کارها',
                'db_table': 'tasks_taskuserpolicy',
            },
        ),
        migrations.AddIndex(
            model_name='taskassignment',
            index=models.Index(fields=['assignee', 'state'], name='task_assignment_assignee_idx'),
        ),
        migrations.AddConstraint(
            model_name='taskassignment',
            constraint=models.UniqueConstraint(fields=('task', 'assignee'), name='task_assignment_unique'),
        ),
        migrations.AddIndex(
            model_name='taskevent',
            index=models.Index(fields=['task', 'created_at'], name='task_event_task_idx'),
        ),
    ]
