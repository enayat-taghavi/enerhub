from datetime import date, timedelta
from django.contrib.auth import get_user_model
from django.core.files.base import ContentFile
from django.db import IntegrityError
from django.test import TestCase
from django.utils import timezone

from attachments.models import Attachment
from communications.models import Conversation, Message, MessageAttachment, chat_file_in_use
from companies.models import Company, Project, ProjectSection, SectionAssignment
from platform_core.registry import contributions
from tasks.access import tasks_allowed
from tasks.models import (
    Reminder,
    ReminderRecurrence,
    Task,
    TaskAssignment,
    TaskAssignmentState,
    TaskEvent,
    TaskEventFile,
    TaskEventFileKind,
    TaskEventKind,
    TaskMessageFile,
    TaskPriority,
    TaskSource,
    TaskUserPolicy,
)

User = get_user_model()


class B1FoundationTests(TestCase):
    def setUp(self):
        super().setUp()
        self.user = User.objects.create_user(username='u1_test', password='password123', is_active=True)
        self.user2 = User.objects.create_user(username='u2_test', password='password123', is_active=True)
        self.company = Company.objects.create(name='شرکت آزمایشی', is_active=True)
        self.project = Project.objects.create(company=self.company, name='پروژه آزمایشی', is_active=True)
        self.section = ProjectSection.objects.create(project=self.project, name='بخش آزمایشی')
        SectionAssignment.objects.create(user=self.user, company=self.company, role='employee', is_active=True)
        self.conv = Conversation.objects.create(title='گفتگوی آزمایشی', conv_type='direct', created_by=self.user)
        self.msg = Message.objects.create(conversation=self.conv, sender=self.user, text='پیام تست')

    def test_task_table_and_roundtrip(self):
        self.assertEqual(Task._meta.db_table, 'communications_chattask')
        now = timezone.now()
        task = Task.objects.create(
            company=self.company,
            section=self.section,
            created_by=self.user,
            title='کار ۱',
            description='توضیحات کار',
            priority=TaskPriority.URGENT,
            source_message=self.msg,
            conversation_id=self.conv.id,
            message_text='عکس متن',
            sender_name='فرستنده',
            message_sent_at=now,
            source=TaskSource.CHAT,
            needs_approval=False,
            due_at=now + timedelta(days=2),
            is_closed=False,
        )
        loaded = Task.objects.get(pk=task.pk)
        self.assertEqual(loaded.title, 'کار ۱')
        self.assertEqual(loaded.priority, TaskPriority.URGENT)
        self.assertEqual(loaded.source, TaskSource.CHAT)
        self.assertFalse(loaded.needs_approval)
        self.assertEqual(loaded.conversation_id, self.conv.id)
        self.assertEqual(loaded.sender_name, 'فرستنده')
        self.assertEqual(loaded.company, self.company)
        self.assertEqual(loaded.section, self.section)

    def test_task_message_file_table_and_roundtrip(self):
        self.assertEqual(TaskMessageFile._meta.db_table, 'communications_chattaskattachment')
        task = Task.objects.create(company=self.company, created_by=self.user, title='کار فایل')
        msg_att = MessageAttachment.objects.create(
            message=self.msg, file_name='sample.pdf', file_size=1024, content_type='application/pdf'
        )
        tmf = TaskMessageFile.objects.create(
            task=task,
            source_attachment=msg_att,
            file='chat_attachments/sample.pdf',
            file_name='sample.pdf',
            file_size=1024,
            content_type='application/pdf',
            thumbnail='chat_attachments/thumbs/thumb.png',
        )
        loaded = TaskMessageFile.objects.get(pk=tmf.pk)
        self.assertEqual(loaded.task_id, task.pk)
        self.assertEqual(loaded.file_name, 'sample.pdf')
        self.assertEqual(loaded.file_size, 1024)
        self.assertEqual(loaded.source_attachment, msg_att)
        self.assertEqual(loaded.thumbnail.name, 'chat_attachments/thumbs/thumb.png')

    def test_reminder_table_and_roundtrip(self):
        self.assertEqual(Reminder._meta.db_table, 'communications_chatreminder')
        now = timezone.now()
        task = Task.objects.create(company=self.company, created_by=self.user, title='کار یادآوری')
        rem = Reminder.objects.create(
            user=self.user,
            message=self.msg,
            conversation_id=self.conv.id,
            message_text='عکس متن یادآوری',
            sender_name='نام فرستنده',
            remind_at=now + timedelta(hours=1),
            note='یادداشت تست',
            title='عنوان یادآوری',
            task=task,
            recurrence=ReminderRecurrence.DAILY,
            recurrence_until=date(2026, 12, 30),
        )
        loaded = Reminder.objects.get(pk=rem.pk)
        self.assertEqual(loaded.user, self.user)
        self.assertEqual(loaded.message, self.msg)
        self.assertEqual(loaded.title, 'عنوان یادآوری')
        self.assertEqual(loaded.task, task)
        self.assertEqual(loaded.recurrence, ReminderRecurrence.DAILY)
        self.assertEqual(loaded.recurrence_until, date(2026, 12, 30))
        self.assertTrue(loaded.is_open)

    def test_new_models_creation(self):
        task = Task.objects.create(company=self.company, created_by=self.user, title='کار ترکیبی')
        assignment = TaskAssignment.objects.create(
            task=task,
            assignee=self.user2,
            state=TaskAssignmentState.OPEN,
            holder='assignee',
            round=1,
            revision=0,
            current_wf_task_id=1001,
            root_wf_task_id=1001,
        )
        self.assertIsNotNone(assignment.pk)

        event = TaskEvent.objects.create(
            task=task,
            assignment=assignment,
            actor=self.user,
            kind=TaskEventKind.CREATED,
            text='ایجاد کار تستی',
            round=1,
        )
        self.assertIsNotNone(event.pk)

        att = Attachment.objects.create(
            entity_kind='tasks_task',
            entity_id=str(task.pk),
            uploaded_by=self.user,
            original_name='doc.pdf',
            size=512,
            content_type='application/pdf',
            file=ContentFile(b'%PDF-1.4', name='doc.pdf'),
        )
        event_file = TaskEventFile.objects.create(
            event=event,
            attachment=att,
            kind=TaskEventFileKind.FILE,
            order=0,
        )
        self.assertIsNotNone(event_file.pk)

        policy = TaskUserPolicy.objects.create(
            user=self.user2,
            tasks_allowed=True,
            updated_by=self.user,
        )
        self.assertIsNotNone(policy.pk)
        self.assertTrue(policy.tasks_allowed)

    def test_task_assignment_unique_constraint(self):
        task = Task.objects.create(company=self.company, created_by=self.user, title='کار یکتایی')
        TaskAssignment.objects.create(
            task=task,
            assignee=self.user2,
            state=TaskAssignmentState.OPEN,
        )
        with self.assertRaises(IntegrityError):
            TaskAssignment.objects.create(
                task=task,
                assignee=self.user2,
                state=TaskAssignmentState.IN_PROGRESS,
            )

    def test_chat_file_in_use_task_message_file(self):
        unique_file_name = 'chat_attachments/2026/11/unique_file_b1.pdf'
        unique_thumb_name = 'chat_attachments/thumbs/2026/11/unique_thumb_b1.png'
        self.assertFalse(chat_file_in_use(unique_file_name))
        self.assertFalse(chat_file_in_use(unique_thumb_name))

        task = Task.objects.create(company=self.company, created_by=self.user, title='کار پرونده')
        TaskMessageFile.objects.create(
            task=task,
            file=unique_file_name,
            file_name='unique.pdf',
            file_size=100,
            thumbnail=unique_thumb_name,
        )
        self.assertTrue(chat_file_in_use(unique_file_name))
        self.assertTrue(chat_file_in_use(unique_thumb_name))

    def test_scheduler_step_registration(self):
        steps = dict(contributions('workflow_scheduler_steps'))
        self.assertIn('task_reminders', steps)
        self.assertNotIn('chat_reminders', steps)

    def test_tasks_allowed_cases(self):
        # 1. Plain active member -> True
        self.assertTrue(tasks_allowed(self.user))

        # 2. Superuser -> False
        admin = User.objects.create_superuser(username='admin_test', password='pwd', email='a@b.com')
        self.assertFalse(tasks_allowed(admin))

        # 3. Inactive user -> False
        inactive_user = User.objects.create_user(username='inactive_u', password='pwd', is_active=False)
        SectionAssignment.objects.create(user=inactive_user, company=self.company, role='employee', is_active=True)
        self.assertFalse(tasks_allowed(inactive_user))

        # 4. User without company membership -> False
        no_company_user = User.objects.create_user(username='nocompany_u', password='pwd', is_active=True)
        self.assertFalse(tasks_allowed(no_company_user))

        # 5. Member with policy tasks_allowed = False -> False
        TaskUserPolicy.objects.create(user=self.user, tasks_allowed=False)
        self.assertFalse(tasks_allowed(self.user))
