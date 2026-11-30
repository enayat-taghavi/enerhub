from rest_framework import serializers
from common.serializer_fields import (
    validate_uploaded_document,
    ShamsiDateField,
)
from common.date_utils import normalize_digits
from common.media_urls import signed_media_url
from .constants import (
    BUILTIN_DOCUMENT_TYPES,
    BUILTIN_DOCUMENT_TYPE_MAP,
    CUSTOM_DOCUMENT_TYPE,
    DOC_LEVEL_COMPANY,
    DOC_LEVEL_PROJECT,
    DOC_LEVEL_SECTION,
    archive_title_key,
)
from .models import CompanyDocument, CompanyDocumentType


def _user_display_name(user):
    if not user:
        return None
    return f"{user.first_name} {user.last_name}".strip() or user.username


_NOT_FOUND = {
    'project': 'پروژهٔ انتخاب‌شده یافت نشد.',
    'section': 'بخش انتخاب‌شده یافت نشد.',
    'custom_type': 'نوع مدرک یافت نشد.',
}


class CompanyDocumentSerializer(serializers.ModelSerializer):
    """
    مدرک بایگانی شرکت، پروژه یا بخش (طرح Documents/Company_Archive/plan.md، ۴.۱ تا ۴.۴).
    سطح از پروژه و بخش می‌آید؛ نوع (ثابت یا تعریف‌شدهٔ شرکت) باید در آن سطح مجاز باشد.
    """
    company_name = serializers.CharField(source='company.name', read_only=True)
    project_name = serializers.CharField(source='project.name', read_only=True, default=None)
    section_name = serializers.CharField(source='section.name', read_only=True, default=None)
    level = serializers.ReadOnlyField()
    document_type_display = serializers.CharField(source='type_title', read_only=True)
    uploaded_by_name = serializers.SerializerMethodField()
    deleted_by_name = serializers.SerializerMethodField()
    expiry_status = serializers.ReadOnlyField()
    days_until_expiry = serializers.ReadOnlyField()
    file_url = serializers.SerializerMethodField()
    issue_date = ShamsiDateField(required=False, allow_null=True)
    expiry_date = ShamsiDateField(required=False, allow_null=True)

    class Meta:
        model = CompanyDocument
        fields = [
            'id', 'company', 'company_name', 'project', 'project_name', 'section', 'section_name', 'level',
            'document_type', 'custom_type', 'document_type_display', 'doc_number',
            'title', 'file', 'file_url', 'file_size', 'issue_date', 'expiry_date',
            'expiry_status', 'days_until_expiry', 'is_confidential', 'version', 'is_superseded',
            'previous_version', 'description', 'uploaded_by', 'uploaded_by_name',
            'deleted_at', 'deleted_by_name', 'created_at', 'updated_at'
        ]
        read_only_fields = ['file_size', 'uploaded_by', 'version', 'is_superseded', 'previous_version',
                            'deleted_at', 'created_at', 'updated_at']
        # شناسهٔ نبوده و شناسهٔ شرکت دیگر یک پیام می‌گیرند (هیچ نشانی از دادهٔ شرکت دیگر؛ یافتهٔ tenant-scope-reviewer)
        extra_kwargs = {
            'project': {'error_messages': {'does_not_exist': _NOT_FOUND['project']}},
            'section': {'error_messages': {'does_not_exist': _NOT_FOUND['section']}},
            'custom_type': {'error_messages': {'does_not_exist': _NOT_FOUND['custom_type']}},
        }

    def validate_file(self, value):
        return validate_uploaded_document(value)

    def validate_doc_number(self, value):
        return normalize_digits(str(value or '')).strip()

    def validate(self, attrs):
        inst = self.instance

        def current(name):
            return attrs[name] if name in attrs else (getattr(inst, name) if inst else None)

        company = current('company')
        project = current('project')
        section = current('section')
        if section is not None and company is not None and section.project.company_id != company.id:
            raise serializers.ValidationError({'section': _NOT_FOUND['section']})
        if section is not None:
            if project is None:
                project = section.project
                attrs['project'] = project
            elif section.project_id != project.id:
                raise serializers.ValidationError({'section': 'این بخش زیرمجموعهٔ پروژهٔ انتخاب‌شده نیست.'})
        if project is not None and company is not None and project.company_id != company.id:
            raise serializers.ValidationError({'project': _NOT_FOUND['project']})
        level = DOC_LEVEL_SECTION if section else (DOC_LEVEL_PROJECT if project else DOC_LEVEL_COMPANY)

        doc_type = current('document_type') or 'other'
        custom_type = current('custom_type')
        type_changed = any(k in attrs for k in ('document_type', 'custom_type'))
        if doc_type == CUSTOM_DOCUMENT_TYPE:
            if custom_type is None:
                raise serializers.ValidationError({'custom_type': 'نوع مدرک را انتخاب کنید.'})
            if company is not None and custom_type.company_id != company.id:
                raise serializers.ValidationError({'custom_type': _NOT_FOUND['custom_type']})
            if type_changed and not custom_type.is_active and not self.context.get('allow_inactive_type'):
                raise serializers.ValidationError({'custom_type': 'این نوع مدرک غیرفعال است.'})
            levels, type_title = custom_type.levels, custom_type.title
        else:
            if custom_type is not None:
                attrs['custom_type'] = None
            levels = BUILTIN_DOCUMENT_TYPE_MAP.get(doc_type, ('', (), False))[1]
            type_title = BUILTIN_DOCUMENT_TYPE_MAP.get(doc_type, (doc_type, (), False))[0]
        level_changed = inst is None or type_changed or 'project' in attrs or 'section' in attrs
        if level_changed and level not in levels:
            level_fa = {DOC_LEVEL_COMPANY: 'شرکت', DOC_LEVEL_PROJECT: 'پروژه', DOC_LEVEL_SECTION: 'بخش'}[level]
            raise serializers.ValidationError(
                {'document_type': f'نوع «{type_title}» برای مدرک سطح {level_fa} مجاز نیست.'})
        return attrs

    def get_uploaded_by_name(self, obj):
        return _user_display_name(obj.uploaded_by)

    def get_deleted_by_name(self, obj):
        return _user_display_name(obj.deleted_by) if obj.deleted_at else None

    def get_file_url(self, obj):
        if obj.file and obj.file.name:
            request = self.context.get('request')
            signed_url = signed_media_url(obj.file.name)
            if request:
                return request.build_absolute_uri(signed_url)
            return signed_url
        return None


def builtin_document_type_rows():
    """نوع‌های ثابت مدرک به همان شکل پاسخ نوع‌های تعریف‌شده (id خالی)."""
    return [
        {'id': None, 'code': code, 'title': title, 'level_scope': None, 'levels': list(levels),
         'has_expiry': has_expiry, 'is_builtin': True, 'is_active': True}
        for code, title, levels, has_expiry in BUILTIN_DOCUMENT_TYPES
    ]


class CompanyDocumentTypeSerializer(serializers.ModelSerializer):
    """نوع مدرک تعریف‌شدهٔ شرکت (ت۸)؛ تکراری بودن نام در ویو با پاسخ ۴۰۹ و نوع موجود گزارش می‌شود."""
    code = serializers.SerializerMethodField()
    levels = serializers.SerializerMethodField()
    is_builtin = serializers.SerializerMethodField()
    title = serializers.CharField(max_length=100)

    class Meta:
        model = CompanyDocumentType
        fields = ['id', 'company', 'code', 'title', 'level_scope', 'levels', 'has_expiry', 'is_builtin',
                  'is_active', 'created_at']
        read_only_fields = ['created_at']

    def get_code(self, obj):
        return CUSTOM_DOCUMENT_TYPE

    def get_levels(self, obj):
        return list(obj.levels)

    def get_is_builtin(self, obj):
        return False

    def validate_title(self, value):
        value = (value or '').strip()
        if not archive_title_key(value):
            raise serializers.ValidationError('عنوان نوع مدرک را وارد کنید.')
        return value
