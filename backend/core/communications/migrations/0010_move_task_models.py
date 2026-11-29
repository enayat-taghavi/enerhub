from django.db import migrations


class Migration(migrations.Migration):

    dependencies = [
        ('communications', '0009_chat_task'),
        ('tasks', '0001_initial'),
    ]

    operations = [
        migrations.SeparateDatabaseAndState(
            database_operations=[],
            state_operations=[
                migrations.DeleteModel(
                    name='ChatTaskAttachment',
                ),
                migrations.DeleteModel(
                    name='ChatTask',
                ),
                migrations.DeleteModel(
                    name='ChatReminder',
                ),
            ],
        ),
    ]
