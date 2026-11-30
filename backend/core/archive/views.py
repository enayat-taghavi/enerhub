from rest_framework import viewsets, permissions, status, parsers, serializers
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.exceptions import PermissionDenied
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone
from common.date_utils import normalize_digits
from accounts.audit_utils import log_audit_event
from accounts.views import OptionalPageNumberPagination
from attachments.staged import StagedFileFieldsMixin
from companies.access import (
    company_section_level,
    companies_with_section,
    ensure_section,
    get_request_company_id,
)
from companies.realtime import broadcast_org_structure_updated

from .constants import DOC_LEVEL_COMPANY, DOC_LEVEL_PROJECT, DOC_LEVEL_SECTION, archive_title_key
from .models import CompanyDocument, CompanyDocumentType
from .serializers import (
    CompanyDocumentSerializer,
    CompanyDocumentTypeSerializer,
    builtin_document_type_rows,
)


def _ensure_company_section(user, company_id, section, level='read'):
    """شناسهٔ عددی شرکت را برمی‌گرداند یا با ensure_section هسته PermissionDenied فارسی می‌دهد."""
    ensure_section(
        user,
        company_id,
        section,
        level,
        message="شما برای این بخش از اطلاعات شرکت مجوز لازم را ندارید.",
    )
    return int(company_id)


def _ensure_company_unchanged(serializer):
    """رکورد شرکتی با ویرایش به شرکت دیگر منتقل نمی‌شود."""
    new_company = serializer.validated_data.get('company')
    if new_company is not None and new_company.id != serializer.instance.company_id:
        raise PermissionDenied("انتقال این رکورد به شرکت دیگر ممکن نیست.")


_ARCHIVE_ORDERING = {
    'title', 'created_at', 'issue_date', 'expiry_date', 'doc_number', 'document_type', 'version', 'updated_at',
}


def _int_param(params, name):
    raw = params.get(name)
    if raw in (None, ''):
        return None
    try:
        value = int(normalize_digits(str(raw)))
    except (TypeError, ValueError):
        raise serializers.ValidationError({name: 'مقدار نامعتبر است.'})
    if value <= 0:
        raise serializers.ValidationError({name: 'مقدار نامعتبر است.'})
    return value


def _archive_doc_state(doc):
    return {
        'title': doc.title, 'document_type': doc.document_type, 'custom_type': doc.custom_type_id,
        'project': doc.project_id, 'section': doc.section_id, 'doc_number': doc.doc_number,
        'version': doc.version, 'is_confidential': doc.is_confidential,
        'deleted_at': doc.deleted_at.isoformat() if doc.deleted_at else None,
    }


class CompanyDocumentViewSet(StagedFileFieldsMixin, viewsets.ModelViewSet):
    """
    بایگانی مدارک شرکت، پروژه و بخش (طرح Documents/Company_Archive/plan.md): آپلود فایل، دامنهٔ شرکت (BOLA)،
    حفاظت مدارک محرمانه، حذف نرم و برگرداندن، نسخهٔ تازه و زنجیرهٔ نسخه‌ها.
    مجوز همان حوزه‌های شرکت است: `docs_archive` (خواندن/نوشتن) و برای محرمانه `docs_confidential`.
    """
    queryset = CompanyDocument.objects.all().select_related('company', 'uploaded_by')
    serializer_class = CompanyDocumentSerializer
    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [parsers.MultiPartParser, parsers.FormParser, parsers.JSONParser]
    pagination_class = OptionalPageNumberPagination
    # ساخت آفلاین (۴.۱۰): فایل از بارگذاری موقت با `file_upload_id`
    staged_file_fields = ('file',)

    # ─── دامنه ───
    def _wants_deleted(self):
        return self.action == 'list' and self.request.query_params.get('deleted') in ('1', 'true')

    def _scoped(self, qs, level):
        """فیلتر شرکت‌های مجاز کاربر (سطح read یا write) و کنار گذاشتن محرمانهٔ بی‌مجوز."""
        user = self.request.user
        company_id = self.request.query_params.get('company_id') or get_request_company_id(self.request)
        if company_id:
            qs = qs.filter(company_id=_ensure_company_section(user, company_id, 'docs_archive', level))
        elif not user.is_superuser:
            qs = qs.filter(company_id__in=companies_with_section(user, 'docs_archive', level).values_list('id', flat=True))
        if not user.is_superuser:
            # مدارک محرمانه فقط در شرکت‌هایی که بخش حساس «مدارک محرمانه» را دست‌کم می‌خواند
            conf_ids = companies_with_section(user, 'docs_confidential', 'read').values_list('id', flat=True)
            qs = qs.filter(Q(is_confidential=False) | Q(company_id__in=conf_ids))
        return qs

    def get_queryset(self):
        related = ('company', 'project', 'section', 'custom_type', 'uploaded_by', 'deleted_by')
        if self._wants_deleted():
            # «حذف‌شده‌ها» فقط برای دارندهٔ «نوشتن» بایگانی
            qs = self._scoped(CompanyDocument.all_objects.filter(deleted_at__isnull=False), 'write')
        elif self.action in ('restore', 'download'):
            qs = self._scoped(CompanyDocument.all_objects.all(), 'read')
        else:
            qs = self._scoped(CompanyDocument.objects.all(), 'read')
        qs = qs.select_related(*related)
        if self.action != 'list':
            return qs
        return self._filter_list(qs).order_by(*self._ordering(), '-id')

    def _filter_list(self, qs):
        params = self.request.query_params
        level = params.get('level') or 'all'
        if level == DOC_LEVEL_COMPANY:
            qs = qs.filter(project__isnull=True)
        elif level == DOC_LEVEL_PROJECT:
            qs = qs.filter(project__isnull=False, section__isnull=True)
        elif level == DOC_LEVEL_SECTION:
            qs = qs.filter(section__isnull=False)
        elif level != 'all':
            raise serializers.ValidationError({'level': 'سطح نامعتبر است.'})
        project_id = _int_param(params, 'project_id')
        if project_id:
            qs = qs.filter(project_id=project_id)
        section_id = _int_param(params, 'section_id')
        if section_id:
            qs = qs.filter(section_id=section_id)
        doc_type = params.get('document_type')
        if doc_type:
            qs = qs.filter(document_type=doc_type)
        custom_type_id = _int_param(params, 'custom_type_id')
        if custom_type_id:
            qs = qs.filter(custom_type_id=custom_type_id)
        expiry = params.get('expiry')
        if expiry:
            from datetime import timedelta
            today = timezone.localdate()
            if expiry == 'expired':
                qs = qs.filter(expiry_date__lt=today)
            elif expiry == 'expiring_soon':
                qs = qs.filter(expiry_date__gte=today, expiry_date__lte=today + timedelta(days=30))
            else:
                raise serializers.ValidationError({'expiry': 'مقدار نامعتبر است.'})
        include_superseded = params.get('include_superseded')
        if include_superseded == 'only':
            # زیرتب «نسخه‌های قبلی»: فقط نسخه‌های منسوخ
            qs = qs.filter(is_superseded=True)
        elif include_superseded not in ('1', 'true'):
            qs = qs.filter(is_superseded=False)
        search = (params.get('search') or '').strip()
        if search:
            qs = qs.filter(Q(title__icontains=search) | Q(description__icontains=search)
                           | Q(doc_number__icontains=normalize_digits(search)))
        return qs

    def _ordering(self):
        fields = []
        for part in (self.request.query_params.get('ordering') or '').split(','):
            part = part.strip()
            if part.lstrip('-') in _ARCHIVE_ORDERING:
                fields.append(part)
        return fields or ['-created_at']

    # ─── مجوز نوشتن ───
    def _ensure_write(self, doc_company_id, is_confidential, message):
        user = self.request.user
        _ensure_company_section(user, doc_company_id, 'docs_archive', 'write')
        if is_confidential and company_section_level(user, doc_company_id, 'docs_confidential') != 'write':
            raise PermissionDenied(message)

    def _audit(self, action_name, doc, before=None):
        log_audit_event(
            module='archive', action=action_name, target_model='CompanyDocument', target_object_id=doc.id,
            target_repr=f'{doc.company_id} - {doc.title}', user=self.request.user, company_id=doc.company_id,
            before_state=before, after_state=_archive_doc_state(doc),
        )

    def _broadcast(self, action_name, doc):
        # عنوان مدرک محرمانه به کانال شرکت (اعضای بی‌مجوز محرمانه) نمی‌رود
        broadcast_org_structure_updated(
            'company_document', action_name, doc.id, '' if doc.is_confidential else doc.title, company_id=doc.company_id,
            project_id=doc.project_id, client_tab_id=self.request.headers.get('X-Client-Tab-Id'),
            sender_id=self.request.user.id)

    def create(self, request, *args, **kwargs):
        # مجوز پیش از سنجش serializer، تا پیام خطای پروژه، بخش یا نوع چیزی از شرکت دیگر لو ندهد
        company_id = request.data.get('company')
        if company_id in (None, ''):
            raise serializers.ValidationError({'company': 'انتخاب شرکت الزامی است.'})
        _ensure_company_section(request.user, company_id, 'docs_archive', 'write')
        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        user = self.request.user
        company = serializer.validated_data.get('company')
        if not company:
            raise serializers.ValidationError({"company": "انتخاب شرکت الزامی است."})
        self._ensure_write(company.id, serializer.validated_data.get('is_confidential', False),
                           "تنها مدیران ارشد مجاز به بارگذاری اسناد محرمانه هستند.")
        # فایل خود درخواست یا فایل بارگذاری موقت (`file_upload_id`) هر دو در validated_data است
        file_obj = serializer.validated_data.get('file')
        instance = serializer.save(uploaded_by=user, file_size=file_obj.size if file_obj else 0)
        self._audit('document_created', instance)
        self._broadcast('create', instance)

    def perform_update(self, serializer):
        user = self.request.user
        instance = serializer.instance
        _ensure_company_section(user, instance.company_id, 'docs_archive', 'write')
        _ensure_company_unchanged(serializer)

        # عدم دسترسی کاربر عادی به ویرایش اسناد محرمانه
        if instance.is_confidential and company_section_level(user, instance.company_id, 'docs_confidential') != 'write':
            raise PermissionDenied("تنها مدیران ارشد مجاز به ویرایش اسناد محرمانه هستند.")

        # عدم اجازه به کاربر عادی جهت تغییر وضعیت محرمانگی سند
        new_confidential = serializer.validated_data.get('is_confidential', instance.is_confidential)
        if new_confidential != instance.is_confidential and company_section_level(user, instance.company_id, 'docs_confidential') != 'write':
            raise PermissionDenied("تغییر وضعیت محرمانگی سند تنها توسط مدیران ارشد مجاز است.")

        kwargs = {}
        file_obj = serializer.validated_data.get('file')
        if file_obj:
            kwargs['file_size'] = file_obj.size
        if 'expiry_date' in serializer.validated_data and serializer.validated_data['expiry_date'] != instance.expiry_date:
            kwargs['expiry_notice_stage'] = 0
        updated_instance = serializer.save(**kwargs)
        self._broadcast('update', updated_instance)

    def perform_destroy(self, instance):
        """حذف نرم (ت۴): ردیف و فایل می‌مانند و از «حذف‌شده‌ها» برمی‌گردند؛ گوگل‌درایو دست نمی‌خورد."""
        self._ensure_write(instance.company_id, instance.is_confidential,
                           "حذف مدرک محرمانه نیازمند مجوز «مدارک محرمانه» است.")
        before = _archive_doc_state(instance)
        instance.deleted_at = timezone.now()
        instance.deleted_by = self.request.user
        instance.save(update_fields=['deleted_at', 'deleted_by', 'updated_at'])
        self._audit('document_deleted', instance, before)
        self._broadcast('delete', instance)

    @action(detail=True, methods=['post'], url_path='restore')
    def restore(self, request, pk=None):
        doc = self.get_object()
        self._ensure_write(doc.company_id, doc.is_confidential,
                           "برگرداندن مدرک محرمانه نیازمند مجوز «مدارک محرمانه» است.")
        if doc.deleted_at is None:
            return Response(self.get_serializer(doc).data)
        before = _archive_doc_state(doc)
        doc.deleted_at = None
        doc.deleted_by = None
        doc.save(update_fields=['deleted_at', 'deleted_by', 'updated_at'])
        self._audit('document_restored', doc, before)
        self._broadcast('update', doc)
        return Response(self.get_serializer(doc).data)

    @action(detail=True, methods=['post'], url_path='new-version')
    def new_version(self, request, pk=None):
        """نسخهٔ تازه از آخرین نسخه: ردیف تازه با همان نوع، سطح، عنوان و محرمانگی؛ نسخهٔ قبلی منسوخ می‌شود."""
        old = self.get_object()
        self._ensure_write(old.company_id, old.is_confidential,
                           "نسخهٔ تازهٔ مدرک محرمانه نیازمند مجوز «مدارک محرمانه» است.")
        if not request.FILES.get('file'):
            raise serializers.ValidationError({'file': 'فایل نسخهٔ تازه الزامی است.'})
        data = {
            'company': old.company_id, 'project': old.project_id, 'section': old.section_id,
            'document_type': old.document_type, 'custom_type': old.custom_type_id, 'doc_number': old.doc_number,
            'title': old.title, 'is_confidential': old.is_confidential, 'file': request.FILES['file'],
            'issue_date': request.data.get('issue_date') or None,
            'expiry_date': request.data.get('expiry_date') or None,
            'description': request.data.get('description', old.description),
        }
        serializer = self.get_serializer(data=data, context={**self.get_serializer_context(), 'allow_inactive_type': True})
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            locked = CompanyDocument.objects.select_for_update().get(pk=old.pk)
            if locked.is_superseded:
                raise serializers.ValidationError({'detail': 'نسخهٔ تازه فقط از آخرین نسخه ساخته می‌شود.'})
            new_doc = serializer.save(uploaded_by=request.user, file_size=request.FILES['file'].size,
                                      version=locked.version + 1, previous_version=locked)
            locked.is_superseded = True
            locked.save(update_fields=['is_superseded', 'updated_at'])
        self._audit('document_new_version', new_doc)
        self._broadcast('create', new_doc)
        return Response(self.get_serializer(new_doc).data, status=status.HTTP_201_CREATED)

    # ─── گزینه‌های پروژه و بخش برای خوانندهٔ بایگانی ───
    # خوانندهٔ بایگانی بی عضویت و بی بخش «پروژه‌ها» از /api/org/ چیزی نمی‌گیرد؛ این دو فقط شناسه، کد و نام
    # پروژه و بخش‌های همان شرکت را به دارندهٔ «خواندن» docs_archive می‌دهند (همان نام‌ها در خود مدارک هست).
    def _options_company(self, request):
        company_id = request.query_params.get('company_id') or get_request_company_id(request)
        if company_id in (None, ''):
            raise serializers.ValidationError({'company_id': 'انتخاب شرکت الزامی است.'})
        return _ensure_company_section(request.user, company_id, 'docs_archive', 'read')

    @action(detail=False, methods=['get'], url_path='projects')
    def project_options(self, request):
        from companies.models import Project
        qs = Project.objects.filter(company_id=self._options_company(request))
        if request.query_params.get('is_active') in ('1', 'true'):
            qs = qs.filter(is_active=True)
        rows = qs.order_by('code').values('id', 'company_id', 'code', 'name', 'is_active')
        return Response([{**r, 'company': r['company_id']} for r in rows])

    @action(detail=False, methods=['get'], url_path='sections')
    def section_options(self, request):
        from companies.models import ProjectSection
        qs = ProjectSection.objects.filter(project__company_id=self._options_company(request))
        project_id = _int_param(request.query_params, 'project_id')
        if project_id:
            qs = qs.filter(project_id=project_id)
        if request.query_params.get('is_active') in ('1', 'true'):
            qs = qs.filter(is_active=True)
        rows = qs.order_by('project__code', 'code').values('id', 'project_id', 'code', 'name', 'is_active')
        return Response([{**r, 'project': r['project_id']} for r in rows])

    @action(detail=True, methods=['get'], url_path='versions')
    def versions(self, request, pk=None):
        """زنجیرهٔ نسخه‌ها، تازه‌ترین اول؛ نسخهٔ حذف‌شده فقط برای «نوشتن» و محرمانه فقط با مجوزش."""
        doc = self.get_object()
        user = request.user
        can_write = user.is_superuser or company_section_level(user, doc.company_id, 'docs_archive') == 'write'
        can_conf = user.is_superuser or company_section_level(user, doc.company_id, 'docs_confidential') != 'none'
        manager = CompanyDocument.all_objects.select_related(
            'company', 'project', 'section', 'custom_type', 'uploaded_by', 'deleted_by')
        root, seen = doc, {doc.pk}
        while root.previous_version_id and root.previous_version_id not in seen and len(seen) < 200:
            root = manager.get(pk=root.previous_version_id)
            seen.add(root.pk)
        chain, node = [root], root
        while len(chain) < 200:
            node = manager.filter(previous_version_id=node.pk).order_by('id').first()
            if node is None or node.pk in {c.pk for c in chain}:
                break
            chain.append(node)
        visible = [c for c in chain if c.company_id == doc.company_id
                   and (c.deleted_at is None or can_write) and (not c.is_confidential or can_conf)]
        visible.sort(key=lambda c: (c.version, c.id), reverse=True)
        return Response(self.get_serializer(visible, many=True).data)

    @action(detail=True, methods=['get'], url_path='download')
    def download(self, request, pk=None):
        """
        دانلود امن سند با اعمال گارد امنیتی BOLA، کنترل محرمانگی و بازگرداندن FileResponse
        (مدرک حذف‌شده فقط برای دارندهٔ «نوشتن» بایگانی)
        """
        import mimetypes
        import os
        import re
        from urllib.parse import quote
        from django.http import FileResponse, Http404

        user = request.user
        try:
            document = CompanyDocument.all_objects.select_related('company').get(pk=pk)
        except CompanyDocument.DoesNotExist:
            raise Http404("سند مورد نظر یافت نشد.")

        # ۱. بررسی دسترسی کاربر به شرکت متبوع (BOLA با حداقل سطح مشاهده؛ حذف‌شده با «نوشتن»)
        _ensure_company_section(user, document.company_id, 'docs_archive', 'write' if document.deleted_at else 'read')

        # ۲. بررسی سند محرمانه (صرفاً سوپریوزر و ادمین مجازند)
        if document.is_confidential and company_section_level(user, document.company_id, 'docs_confidential') == 'none':
            raise PermissionDenied("شما مجوز دسترسی به این سند محرمانه را ندارید.")

        # ۳. بررسی وجود فایل در حافظه ذخیره‌سازی
        if not document.file or not document.file.storage.exists(document.file.name):
            raise Http404("فایل سند در حافظه سرور یافت نشد.")

        file_handle = document.file.open('rb')
        content_type, _ = mimetypes.guess_type(document.file.name)
        content_type = content_type or 'application/octet-stream'

        # پاک‌سازی کاراکترهای غیرمجاز در نام فایل دانلودی و رعایت استاندارد RFC 6266
        ext = os.path.splitext(document.file.name)[1]
        safe_title = re.sub(r'[\\/*?:"<>|]', '_', document.title or 'document').strip()
        download_name = f"{safe_title}{ext}"
        ascii_fallback = f"doc_{document.id}{ext}"
        encoded_name = quote(download_name.encode('utf-8'))

        response = FileResponse(file_handle, content_type=content_type, as_attachment=True, filename=ascii_fallback)
        response['Content-Disposition'] = f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded_name}"

        return response


class CompanyDocumentTypeViewSet(viewsets.GenericViewSet):
    """
    نوع‌های مدرک شرکت (ت۸ طرح بایگانی): فهرست = نوع‌های ثابت + نوع‌های تعریف‌شدهٔ شرکت.
    ساختن و ویرایش با «نوشتن» بایگانی؛ حذف ندارد (فقط غیرفعال). نام تکراری یا هم‌نام نوع ثابت ⇒ ۴۰۹ با نوع موجود.
    """
    serializer_class = CompanyDocumentTypeSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        return CompanyDocumentType.objects.none()

    def _conflict(self, company_id, title, exclude_id=None):
        key = archive_title_key(title)
        for row in builtin_document_type_rows():
            if archive_title_key(row['title']) == key:
                return row
        existing = CompanyDocumentType.objects.filter(company_id=company_id, title_key=key)
        if exclude_id:
            existing = existing.exclude(pk=exclude_id)
        found = existing.first()
        return CompanyDocumentTypeSerializer(found).data if found else None

    def _conflict_response(self, existing):
        return Response({'error': f'این نوع از قبل هست: «{existing["title"]}»', 'existing': existing},
                        status=status.HTTP_409_CONFLICT)

    def _audit(self, action_name, obj, before=None):
        log_audit_event(
            module='archive', action=action_name, target_model='CompanyDocumentType', target_object_id=obj.id,
            target_repr=f'{obj.company_id} - {obj.title}', user=self.request.user, company_id=obj.company_id,
            before_state=before,
            after_state={'title': obj.title, 'level_scope': obj.level_scope, 'has_expiry': obj.has_expiry,
                         'is_active': obj.is_active},
        )

    def list(self, request):
        company_id = request.query_params.get('company_id') or get_request_company_id(request)
        if not company_id:
            raise serializers.ValidationError({'company_id': 'انتخاب شرکت الزامی است.'})
        cid = _ensure_company_section(request.user, company_id, 'docs_archive', 'read')
        custom = CompanyDocumentType.objects.filter(company_id=cid).order_by('title', 'id')
        return Response(builtin_document_type_rows() + CompanyDocumentTypeSerializer(custom, many=True).data)

    def create(self, request):
        company_id = request.data.get('company')
        if company_id in (None, ''):
            raise serializers.ValidationError({'company': 'انتخاب شرکت الزامی است.'})
        cid = _ensure_company_section(request.user, company_id, 'docs_archive', 'write')
        serializer = CompanyDocumentTypeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        if serializer.validated_data['company'].id != cid:
            raise PermissionDenied("شما برای این بخش از اطلاعات شرکت مجوز لازم را ندارید.")
        existing = self._conflict(cid, serializer.validated_data['title'])
        if existing:
            return self._conflict_response(existing)
        try:
            with transaction.atomic():
                obj = serializer.save(created_by=request.user)
        except IntegrityError:
            return self._conflict_response(self._conflict(cid, serializer.validated_data['title']))
        self._audit('document_type_created', obj)
        broadcast_org_structure_updated('company_document_type', 'create', obj.id, obj.title, company_id=cid,
                                        client_tab_id=request.headers.get('X-Client-Tab-Id'), sender_id=request.user.id)
        return Response(CompanyDocumentTypeSerializer(obj).data, status=status.HTTP_201_CREATED)

    def partial_update(self, request, pk=None):
        obj = CompanyDocumentType.objects.filter(pk=pk).first()
        # نوع شرکتی که کاربر بایگانی‌اش را نمی‌بیند مثل نوع نبوده ۴۰۴ است (هیچ نشانی از شناسه‌های شرکت دیگر)
        if obj is None or not (request.user.is_superuser
                               or company_section_level(request.user, obj.company_id, 'docs_archive') != 'none'):
            from django.http import Http404
            raise Http404("نوع مدرک یافت نشد.")
        _ensure_company_section(request.user, obj.company_id, 'docs_archive', 'write')
        data = {k: request.data[k] for k in ('title', 'is_active', 'has_expiry') if k in request.data}
        serializer = CompanyDocumentTypeSerializer(obj, data=data, partial=True)
        serializer.is_valid(raise_exception=True)
        if 'title' in serializer.validated_data:
            existing = self._conflict(obj.company_id, serializer.validated_data['title'], exclude_id=obj.id)
            if existing:
                return self._conflict_response(existing)
        before = {'title': obj.title, 'level_scope': obj.level_scope, 'has_expiry': obj.has_expiry,
                  'is_active': obj.is_active}
        try:
            with transaction.atomic():
                obj = serializer.save()
        except IntegrityError:
            return self._conflict_response(self._conflict(obj.company_id, request.data.get('title'), exclude_id=obj.id))
        self._audit('document_type_updated', obj, before)
        broadcast_org_structure_updated('company_document_type', 'update', obj.id, obj.title,
                                        company_id=obj.company_id,
                                        client_tab_id=request.headers.get('X-Client-Tab-Id'), sender_id=request.user.id)
        return Response(CompanyDocumentTypeSerializer(obj).data)
