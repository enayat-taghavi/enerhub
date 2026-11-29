"""
کپی حساب پیامک قدیمی (PortalSmsAccount، pk=1) به تنظیمات کاوه‌نگار در «سامانه‌های خارجی» (IntegrationConfig).

فقط افزودنی: اگر ردیف kavenegar از قبل کلید دارد دست نمی‌خورد؛ ردیف قدیمی هرگز پاک یا عوض نمی‌شود.
کلید و الگو هیچ‌جا چاپ یا ثبت نمی‌شوند. برگشت کاری نمی‌کند (ردیف قدیمی سر جایش است).
"""
from django.db import migrations

DAILY_CAP = 3000  # همان PORTAL_OTP_DAILY_TOTAL پیش‌فرض


def forward(apps, schema_editor):
    from integrations.crypto import decrypt_json, encrypt_json
    from settings_core.google_drive_client import decrypt_secret

    PortalSmsAccount = apps.get_model('energy_portal', 'PortalSmsAccount')
    IntegrationConfig = apps.get_model('integrations', 'IntegrationConfig')

    config = IntegrationConfig.objects.filter(code='kavenegar').first()
    if config is not None and decrypt_json(config.secrets).get('api_key'):
        return
    old = PortalSmsAccount.objects.filter(pk=1).first()
    api_key = ''
    if old is not None and old.api_key_encrypted:
        api_key = decrypt_secret(old.api_key_encrypted) or ''
    if config is None:
        config = IntegrationConfig(code='kavenegar', base='ir', daily_cap=DAILY_CAP, user_daily_cap=0)
    if api_key:
        secrets = decrypt_json(config.secrets)
        secrets['api_key'] = api_key
        if old.template:
            secrets['template'] = old.template
        config.secrets = encrypt_json(secrets)
        config.enabled = bool(old.is_active)
    config.save()


class Migration(migrations.Migration):

    dependencies = [
        ('energy_portal', '0003_sms_account_and_challenge'),
        ('integrations', '0001_initial'),
    ]

    operations = [
        migrations.RunPython(forward, migrations.RunPython.noop),
    ]
