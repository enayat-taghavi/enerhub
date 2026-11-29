"""
تست‌های سرویس ساخت کار (بخش ۴.۳ تا ۴.۵ طرح کارها).
"""
import shutil
import tempfile
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIRequestFactory
from rest_framework.views import APIView

from attachments.models import Attachment
from communications.models import (
    ChatCompanyPolicy,
    ChatUserPolicy,
    Conversation,
    ConversationType,
    Message,
    MessageAttachment,
    MessageHidden,
)
from companies.models import Company, Project, ProjectSection, SectionAssignment
from tasks.errors import TaskError
from tasks.files import collect_files
from tasks.models import (
    Task,
    TaskAssignment,
    TaskAssignmentState,
    TaskEvent,
    TaskEventFile,
    TaskEventKind,
    TaskMessageFile,
    TaskPriority,
    TaskSource,
    TaskUserPolicy,
)
from tasks.services import create_task
from workflow import events
from workflow.models import WorkflowInstance, WorkflowTask

User = get_user_model()


class TaskCreateServiceTests(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._tmp_media = tempfile.mkdtemp()
        cls._media_override = override_settings(MEDIA_ROOT=cls._tmp_media)
        cls._media_override.enable()

    @classmethod
    def tearDownClass(cls):
        try:
            cls._media_override.disable()
        finally:
            shutil.rmtree(cls._tmp_media, ignore_errors=True)
        super().tearDownClass()

    def setUp(self):
        super().setUp()
        self.factory = APIRequestFactory()
        self.co = Company.objects.create(code='TC-A', name='شرکت الف', is_active=True)
        self.co2 = Company.objects.create(code='TC-B', name='شرکت ب', is_active=True)
        self.p1 = Project.objects.create(company=self.co, code='P1', name='پروژه ۱')
        self.p2 = Project.objects.create(company=self.co, code='P2', name='پروژه ۲')
        self.s1 = ProjectSection.objects.create(project=self.p1, code='S1', name='بخش ۱')
        self.s2 = ProjectSection.objects.create(project=self.p2, code='S2', name='بخش ۲')
        self.co2_proj = Project.objects.create(company=self.co2, code='P3', name='پروژه ۳')
        self.co2_sec = ProjectSection.objects.create(project=self.co2_proj, code='S3', name='بخش ۳')

        self.su = User.objects.create_superuser(username='tc_su', email='su@tc.test', password='x')
        self.creator = User.objects.create_user(username='tc_creator', password='x', is_active=True)
        self.assignee1 = User.objects.create_user(username='tc_a1', password='x', is_active=True)
        self.assignee2 = User.objects.create_user(username='tc_a2', password='x', is_active=True)
        self.outsider = User.objects.create_user(username='tc_out', password='x', is_active=True)

        SectionAssignment.objects.create(user=self.creator, section=self.s1, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.assignee1, section=self.s1, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.assignee2, section=self.s2, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.outsider, company=self.co2, role='employee', is_active=True)

        self.conv = Conversation.objects.create(
            title='گفتگوی کار',
            conv_type=ConversationType.DIRECT,
            created_by=self.creator,
        )
        self.conv.participants.add(self.creator, self.assignee1)
        self.msg = Message.objects.create(conversation=self.conv, sender=self.assignee1, text='متن پیام اصلی')

        self.wf_events = []
        self._recv = lambda sender, event, **kw: self.wf_events.append(event)  # noqa: E731
        events.task_event.connect(self._recv, weak=False, dispatch_uid='tc_b2_create')
        self.addCleanup(events.task_event.disconnect, dispatch_uid='tc_b2_create')

    def _drf_request(self, data):
        wsgi_req = self.factory.post('/api/tasks/', data, format='multipart')
        wsgi_req.user = self.creator
        req = APIView().initialize_request(wsgi_req)
        req.user = self.creator
        return req

    def test_menu_create_with_two_assignees(self):
        due = timezone.now() + timedelta(days=3)
        with self.captureOnCommitCallbacks(execute=True):
            task = create_task(
                self.creator,
                company_id=self.co.pk,
                section_id=self.s1.pk,
                title='بررسی گزارش',
                description='جزئیات کار',
                priority=TaskPriority.URGENT,
                due_at=due,
                assignee_ids=[self.assignee1.pk, self.assignee2.pk],
                needs_approval=True,
            )

        self.assertEqual(task.source, TaskSource.MENU)
        self.assertTrue(task.needs_approval)
        self.assertFalse(task.is_closed)
        self.assertIsNone(task.closed_at)
        self.assertEqual(task.section_id, self.s1.pk)
        self.assertEqual(task.priority, TaskPriority.URGENT)

        created_ev = TaskEvent.objects.get(task=task, kind=TaskEventKind.CREATED)
        self.assertIsNone(created_ev.assignment)
        self.assertEqual(created_ev.actor_id, self.creator.pk)
        self.assertEqual(created_ev.text, 'جزئیات کار')

        asgs = list(TaskAssignment.objects.filter(task=task).order_by('assignee_id'))
        self.assertEqual(len(asgs), 2)
        for asg in asgs:
            self.assertEqual(asg.state, TaskAssignmentState.OPEN)
            self.assertEqual(asg.holder, 'assignee')
            self.assertEqual(asg.round, 1)
            self.assertEqual(asg.revision, 0)
            self.assertIsNotNone(asg.current_wf_task_id)
            self.assertEqual(asg.current_wf_task_id, asg.root_wf_task_id)
            wf = WorkflowTask.objects.get(pk=asg.current_wf_task_id)
            self.assertTrue(wf.is_open)
            self.assertEqual(wf.target_user_id, asg.assignee_id)

        inst = WorkflowInstance.objects.get(entity_kind='tasks_task', entity_id=task.pk)
        self.assertEqual(inst.summary['title'], 'بررسی گزارش')
        received_targets = {uid for e in self.wf_events if e['kind'] == events.RECEIVED for uid in e['user_ids']}
        self.assertEqual(received_targets, {self.assignee1.pk, self.assignee2.pk})

    def test_create_from_message_snapshots_and_copies_files(self):
        MessageAttachment.objects.create(
            message=self.msg,
            file='chat_attachments/2026/11/doc.pdf',
            file_name='doc.pdf',
            file_size=512,
            content_type='application/pdf',
            is_deleted=False,
        )
        MessageAttachment.objects.create(
            message=self.msg,
            file='chat_attachments/2026/11/deleted.pdf',
            file_name='deleted.pdf',
            file_size=128,
            content_type='application/pdf',
            is_deleted=True,
        )
        with self.captureOnCommitCallbacks(execute=True):
            task = create_task(
                self.creator,
                company_id=self.co.pk,
                assignee_ids=[self.assignee1.pk],
                message_id=self.msg.pk,
            )

        self.assertEqual(task.source, TaskSource.CHAT)
        self.assertEqual(task.source_message_id, self.msg.pk)
        self.assertEqual(task.conversation_id, self.conv.pk)
        self.assertEqual(task.message_text, 'متن پیام اصلی')
        self.assertEqual(task.title, 'متن پیام اصلی')
        self.assertEqual(TaskMessageFile.objects.filter(task=task).count(), 1)
        self.assertEqual(TaskMessageFile.objects.get(task=task).file_name, 'doc.pdf')

    def test_create_from_unreadable_or_hidden_message_raises_404(self):
        with self.assertRaises(TaskError) as ctx_out:
            create_task(
                self.outsider,
                company_id=self.co2.pk,
                assignee_ids=[self.outsider.pk],
                message_id=self.msg.pk,
            )
        self.assertEqual(ctx_out.exception.status, 404)

        MessageHidden.objects.create(user=self.creator, message=self.msg)
        with self.assertRaises(TaskError) as ctx_hidden:
            create_task(
                self.creator,
                company_id=self.co.pk,
                assignee_ids=[self.assignee1.pk],
                message_id=self.msg.pk,
            )
        self.assertEqual(ctx_hidden.exception.status, 404)

    def test_scope_rule_and_chat_blocked_user_still_assignable(self):
        ChatCompanyPolicy.objects.update_or_create(company=self.co, defaults={'contact_scope': 'section'})
        with self.assertRaises(TaskError) as ctx:
            create_task(
                self.creator,
                company_id=self.co.pk,
                title='کار خارج از حوزه',
                assignee_ids=[self.assignee2.pk],
            )
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(ctx.exception.code, 'out_of_scope')

        # مسدود بودن در چت مانع سپردن کار نیست
        ChatUserPolicy.objects.update_or_create(user=self.assignee1, defaults={'chat_allowed': False})
        task = create_task(
            self.creator,
            company_id=self.co.pk,
            title='کار هم‌بخش',
            assignee_ids=[self.assignee1.pk],
        )
        self.assertEqual(TaskAssignment.objects.filter(task=task, assignee=self.assignee1).count(), 1)

    def test_superuser_creator_rejected_403(self):
        SectionAssignment.objects.create(user=self.su, company=self.co, role='employee', is_active=True)
        with self.assertRaises(TaskError) as ctx:
            create_task(
                self.su,
                company_id=self.co.pk,
                title='کار مدیر کل',
                assignee_ids=[self.assignee1.pk],
            )
        self.assertEqual(ctx.exception.status, 403)
        self.assertEqual(ctx.exception.code, 'superuser_view_only')
        self.assertFalse(Task.objects.exists())

    def test_superuser_target_rejected_400(self):
        SectionAssignment.objects.create(user=self.su, section=self.s1, role='employee', is_active=True)
        with self.assertRaises(TaskError) as ctx:
            create_task(
                self.creator,
                company_id=self.co.pk,
                title='به مدیر کل',
                assignee_ids=[self.su.pk],
            )
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(ctx.exception.code, 'superuser_target')
        self.assertFalse(Task.objects.exists())

    def test_blocked_creator_rejected_403(self):
        TaskUserPolicy.objects.create(user=self.creator, tasks_allowed=False)
        with self.assertRaises(TaskError) as ctx:
            create_task(
                self.creator,
                company_id=self.co.pk,
                title='کار مسدود',
                assignee_ids=[self.assignee1.pk],
            )
        self.assertEqual(ctx.exception.status, 403)
        self.assertEqual(ctx.exception.code, 'tasks_not_allowed')
        self.assertEqual(str(ctx.exception), 'دسترسی شما به کارها بسته شده است')

    def test_blocked_target_rejected_400(self):
        TaskUserPolicy.objects.create(user=self.assignee1, tasks_allowed=False)
        with self.assertRaises(TaskError) as ctx:
            create_task(
                self.creator,
                company_id=self.co.pk,
                title='گیرنده مسدود',
                assignee_ids=[self.assignee1.pk],
            )
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(ctx.exception.code, 'target_not_allowed')

    def test_non_member_company_and_wrong_section_rejected_400(self):
        with self.assertRaises(TaskError) as ctx_co:
            create_task(
                self.creator,
                company_id=self.co2.pk,
                title='شرکت غیرعضو',
                assignee_ids=[self.outsider.pk],
            )
        self.assertEqual(ctx_co.exception.status, 400)
        self.assertEqual(ctx_co.exception.code, 'invalid_company')

        with self.assertRaises(TaskError) as ctx_sec:
            create_task(
                self.creator,
                company_id=self.co.pk,
                section_id=self.co2_sec.pk,
                title='بخش اشتباه',
                assignee_ids=[self.assignee1.pk],
            )
        self.assertEqual(ctx_sec.exception.status, 400)
        self.assertEqual(ctx_sec.exception.code, 'invalid_section')

    def test_title_rule_required_for_menu_and_attachment_fallback_for_chat(self):
        with self.assertRaises(TaskError) as ctx:
            create_task(
                self.creator,
                company_id=self.co.pk,
                title='   ',
                assignee_ids=[self.assignee1.pk],
            )
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(str(ctx.exception), 'عنوان لازم است')

        att_msg = Message.objects.create(conversation=self.conv, sender=self.assignee1, text='')
        MessageAttachment.objects.create(
            message=att_msg,
            file='chat_attachments/2026/11/only.pdf',
            file_name='only.pdf',
            file_size=100,
            content_type='application/pdf',
        )
        task = create_task(
            self.creator,
            company_id=self.co.pk,
            assignee_ids=[self.assignee1.pk],
            message_id=att_msg.pk,
        )
        self.assertEqual(task.title, '[فایل ضمیمه]')

    def test_create_with_voice_webm_and_pdf_files(self):
        voice = SimpleUploadedFile('voice_100_9s.webm', b'webm-voice-bytes', content_type='audio/webm')
        pdf = SimpleUploadedFile('spec.pdf', b'%PDF-1.4\nhello', content_type='application/pdf')
        files = collect_files(self._drf_request({'voice': voice, 'file_0': pdf}))

        task = create_task(
            self.creator,
            company_id=self.co.pk,
            title='کار با صدا و سند',
            description='به فایل‌ها دقت شود',
            assignee_ids=[self.assignee1.pk],
            files=files,
        )
        created_ev = TaskEvent.objects.get(task=task, kind=TaskEventKind.CREATED)
        ev_files = list(TaskEventFile.objects.filter(event=created_ev).order_by('order'))
        self.assertEqual(len(ev_files), 2)
        self.assertEqual((ev_files[0].kind, ev_files[0].duration_seconds), ('voice', 9))
        self.assertEqual(ev_files[0].attachment.label, 'voice')
        self.assertEqual((ev_files[1].kind, ev_files[1].duration_seconds), ('file', None))
        self.assertEqual(ev_files[1].attachment.label, 'file')
        self.assertEqual(Attachment.objects.filter(entity_kind='tasks_task', entity_id=str(task.pk)).count(), 2)

    def test_self_task_stores_needs_approval_false(self):
        task = create_task(
            self.creator,
            company_id=self.co.pk,
            title='کار شخصی',
            assignee_ids=[self.creator.pk],
            needs_approval=True,
        )
        self.assertFalse(task.needs_approval)
        asg = TaskAssignment.objects.get(task=task, assignee=self.creator)
        self.assertEqual(asg.state, TaskAssignmentState.OPEN)
        self.assertEqual(asg.holder, 'assignee')
