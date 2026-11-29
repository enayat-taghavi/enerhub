from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0003_alter_auditlog_action'),
    ]

    operations = [
        migrations.AddField(
            model_name='userdevicesession',
            name='device_key',
            field=models.CharField(blank=True, default='', max_length=40, verbose_name='کلید دستگاه'),
        ),
    ]
