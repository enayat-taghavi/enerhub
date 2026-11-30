import django.db.models.deletion
import django.db.models.manager
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    initial = True

    dependencies = [
        ('companies', '0002_project_bank_short_name'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='CompanyDocumentType',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('title', models.CharField(max_length=100, verbose_name='عنوان نوع')),
                ('title_key', models.CharField(editable=False, max_length=100, verbose_name='نام یکسان\u200cشده')),
                ('level_scope', models.CharField(choices=[('company', 'شرکت'), ('project', 'پروژه و بخش'), ('all', 'همه')], default='all', max_length=10, verbose_name='سطح')),
                ('has_expiry', models.BooleanField(default=False, verbose_name='تاریخ انقضا دارد')),
                ('is_active', models.BooleanField(default=True, verbose_name='فعال')),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('company', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='document_types', to='companies.company', verbose_name='شرکت')),
                ('created_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to=settings.AUTH_USER_MODEL, verbose_name='سازنده')),
            ],
            options={
                'verbose_name': 'نوع مدرک شرکت',
                'verbose_name_plural': 'نوع\u200cهای مدرک شرکت',
                'ordering': ['title'],
            },
        ),
        migrations.CreateModel(
            name='CompanyDocument',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('document_type', models.CharField(choices=[('statute', 'اساسنامه شرکت'), ('establishment_gazette', 'روزنامه رسمی تأسیس'), ('changes_gazette', 'روزنامه رسمی آخرین تغییرات هیئت\u200cمدیره'), ('auditors_gazette', 'روزنامه رسمی تمدید بازرسان'), ('capital_gazette', 'روزنامه رسمی تغییرات سرمایه و آدرس'), ('vat_certificate', 'گواهی ثبت\u200cنام ارزش افزوده'), ('tax_clearance', 'مفاصاحساب مالیاتی / بیمه\u200cای'), ('commercial_card', 'کارت بازرگانی'), ('contractor_qualification', 'گواهی رتبه\u200cبندی / صلاحیت پیمانکاری (ساجار)'), ('labor_safety_certificate', 'گواهی صلاحیت ایمنی پیمانکاران (اداره کار)'), ('operating_license', 'پروانه بهره\u200cبرداری / جواز فعالیت'), ('lease_contract', 'سند مالکیت / اجاره\u200cنامه رسمی'), ('master_agreement', 'قرارداد مادر یا تفاهم\u200cنامه'), ('progress_statement', 'صورت وضعیت'), ('project_contract', 'قرارداد پروژه'), ('permit', 'مجوز'), ('drawing', 'نقشه'), ('minutes', 'صورت\u200cجلسه'), ('other', 'سایر مدارک و اسناد رسمی'), ('custom', 'نوع تعریف\u200cشدهٔ شرکت')], default='other', max_length=50, verbose_name='نوع مدرک')),
                ('doc_number', models.CharField(blank=True, default='', max_length=50, verbose_name='شماره')),
                ('title', models.CharField(max_length=200, verbose_name='عنوان مدرک')),
                ('file', models.FileField(upload_to='company_documents/', verbose_name='فایل ضمیمه')),
                ('file_size', models.BigIntegerField(default=0, verbose_name='اندازه فایل به بایت')),
                ('issue_date', models.DateField(blank=True, null=True, verbose_name='تاریخ صدور')),
                ('expiry_date', models.DateField(blank=True, null=True, verbose_name='تاریخ انقضا')),
                ('is_confidential', models.BooleanField(default=False, verbose_name='سند محرمانه (صرفاً مدیران ارشد)')),
                ('version', models.IntegerField(default=1, verbose_name='شماره ویرایش / نسخه')),
                ('is_superseded', models.BooleanField(default=False, verbose_name='سند منسوخ / جایگزین شده با نسخه جدید')),
                ('description', models.TextField(blank=True, null=True, verbose_name='توضیحات و نکات')),
                ('deleted_at', models.DateTimeField(blank=True, null=True, verbose_name='زمان حذف')),
                ('expiry_notice_stage', models.PositiveSmallIntegerField(default=0, verbose_name='مرحلهٔ یادآوری انقضا')),
                ('created_at', models.DateTimeField(auto_now_add=True, verbose_name='تاریخ ثبت')),
                ('updated_at', models.DateTimeField(auto_now=True, verbose_name='تاریخ آخرین ویرایش')),
                ('company', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='documents', to='companies.company', verbose_name='شرکت متبوع')),
                ('custom_type', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='documents', to='archive.companydocumenttype', verbose_name='نوع تعریف\u200cشده')),
                ('deleted_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to=settings.AUTH_USER_MODEL, verbose_name='حذف\u200cکننده')),
                ('previous_version', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='next_versions', to='archive.companydocument', verbose_name='نسخهٔ قبلی')),
                ('project', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='archive_documents', to='companies.project', verbose_name='پروژه')),
                ('section', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='archive_documents', to='companies.projectsection', verbose_name='بخش')),
                ('uploaded_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, to=settings.AUTH_USER_MODEL, verbose_name='کاربر بارگذاری\u200cکننده')),
            ],
            options={
                'verbose_name': 'مدرک شرکت',
                'verbose_name_plural': 'مدارک و اسناد شرکت\u200cها',
                'ordering': ['-created_at'],
                'base_manager_name': 'all_objects',
            },
            managers=[
                ('objects', django.db.models.manager.Manager()),
                ('all_objects', django.db.models.manager.Manager()),
            ],
        ),
        migrations.AddConstraint(
            model_name='companydocumenttype',
            constraint=models.UniqueConstraint(fields=('company', 'title_key'), name='archive_unique_company_document_type_key'),
        ),
    ]
