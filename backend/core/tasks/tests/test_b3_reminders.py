"""
تست‌های یادآوری مستقل، یادآوری کار، تکرار شمسی و API یادآوری‌ها (بخش‌های ۴.۷ و ۴.۹ طرح کارها).
"""
import datetime
from unittest import mock
from zoneinfo import ZoneInfo

import jdatetime
from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from communications.models import ChatUserPolicy, Conversation, Message, MessageHidden
from companies.models import Company, SectionAssignment
from notifications.models import Notification
from tasks.engine_bridge import TASK_WORKFLOW, _module_referral
from tasks.models import Reminder, ReminderRecurrence, Task, TaskAssignment, TaskUserPolicy
from tasks.reminders import send_due_reminders
from workflow import engine
from workflow.registry import REFER

User = get_user_model()
TEHRAN_TZ = ZoneInfo('Asia/Tehran')
URL = '/api/tasks/reminders/'


class B3ReminderTests(TestCase):
    def setUp(self):
        super().setUp()
        self.company = Company.objects.create(code='TB3-A', name='شرکت یادآوری', is_active=True)
        self.other_company = Company.objects.create(code='TB3-B', name='شرکت دیگر', is_active=True)

        self.creator = User.objects.create_user(
            username='tb3_creator', password='x', first_name='علی', last_name='رضایی', is_active=True
        )
        self.assignee = User.objects.create_user(
            username='tb3_assignee', password='x', first_name='سارا', last_name='محمدی', is_active=True
        )
        self.outsider = User.objects.create_user(
            username='tb3_outsider', password='x', first_name='مهدی', last_name='اکبری', is_active=True
        )
        for u in (self.creator, self.assignee):
            SectionAssignment.objects.create(user=u, company=self.company, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.outsider, company=self.other_company, role='employee', is_active=True)

        self.conv = Conversation.objects.create(title='گفتگوی ب۳', conv_type='direct', created_by=self.creator)
        self.conv.participants.set([self.creator, self.assignee])
        self.msg = Message.objects.create(conversation=self.conv, sender=self.creator, text='پیام یادآوری')

        self.task = Task.objects.create(company=self.company, created_by=self.creator, title='کار آزمایشی ب۳')
        inst = engine.open_for_referral(TASK_WORKFLOW, self.task, self.creator)
        with _module_referral():
            wf_task = engine.refer(self.creator, inst, [self.assignee.pk], kind=REFER, instruction='انجام شود')[0]
        TaskAssignment.objects.create(
            task=self.task,
            assignee=self.assignee,
            current_wf_task_id=wf_task.pk,
            root_wf_task_id=wf_task.pk,
        )

    def _client(self, user=None):
        client = APIClient()
        if user is not None:
            client.force_authenticate(user=user)
        return client

    def _tick(self, now):
        with self.captureOnCommitCallbacks(execute=True):
            return send_due_reminders(now)

    def _future_iso(self, **delta_kwargs):
        if not delta_kwargs:
            delta_kwargs = {'hours': 1}
        return (timezone.now() + datetime.timedelta(**delta_kwargs)).isoformat()

    def test_requires_authentication(self):
        resp = self._client().get(URL)
        self.assertEqual(resp.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_standalone_create_and_payload_shape(self):
        client = self._client(self.creator)
        resp = client.post(
            URL,
            {'title': 'پیگیری فاکتور', 'note': 'تماس با حسابداری', 'remind_at': self._future_iso(hours=2)},
            format='json',
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.data)
        expected_keys = {
            'id', 'title', 'note', 'remind_at', 'remind_at_shamsi', 'recurrence', 'recurrence_fa',
            'recurrence_until', 'is_open', 'sent_at', 'task_id', 'task_title', 'message_id',
            'conversation_id', 'message_text', 'sender_name', 'created_at',
        }
        self.assertEqual(set(resp.data.keys()), expected_keys)
        self.assertEqual(resp.data['title'], 'پیگیری فاکتور')
        self.assertEqual(resp.data['note'], 'تماس با حسابداری')
        self.assertEqual(resp.data['recurrence'], ReminderRecurrence.NONE)
        self.assertEqual(resp.data['recurrence_fa'], 'بدون تکرار')
        self.assertTrue(resp.data['is_open'])
        self.assertTrue(resp.data['remind_at_shamsi'])
        self.assertIsNone(resp.data['task_id'])
        self.assertIsNone(resp.data['message_id'])

        # با یادداشت تنها هم معتبر است
        resp2 = client.post(URL, {'note': 'فقط یادداشت', 'remind_at': self._future_iso(hours=3)}, format='json')
        self.assertEqual(resp2.status_code, status.HTTP_201_CREATED, resp2.data)

    def test_standalone_validation_errors(self):
        client = self._client(self.creator)
        # بدون عنوان و بدون یادداشت
        resp = client.post(URL, {'title': '   ', 'note': '', 'remind_at': self._future_iso()}, format='json')
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(resp.data['error'], 'عنوان یا یادداشت لازم است')
        self.assertIn('code', resp.data)

        # زمان گذشته و بیش از یک سال آینده
        past = (timezone.now() - datetime.timedelta(minutes=5)).isoformat()
        self.assertEqual(
            client.post(URL, {'title': 'الف', 'remind_at': past}, format='json').status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        too_far = (timezone.now() + datetime.timedelta(days=367)).isoformat()
        self.assertEqual(
            client.post(URL, {'title': 'ب', 'remind_at': too_far}, format='json').status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # هر دو پیام و کار با هم مجاز نیست
        both = client.post(
            URL,
            {'message_id': self.msg.pk, 'task_id': self.task.pk, 'remind_at': self._future_iso()},
            format='json',
        )
        self.assertEqual(both.status_code, status.HTTP_400_BAD_REQUEST)

        # تکرار نامعتبر
        bad_rec = client.post(
            URL,
            {'title': 'تست', 'remind_at': self._future_iso(), 'recurrence': 'yearly'},
            format='json',
        )
        self.assertEqual(bad_rec.status_code, status.HTTP_400_BAD_REQUEST)

    def test_task_reminder_requires_visible_task(self):
        # سازنده و مسئول انجام کار را می‌بینند
        for viewer in (self.creator, self.assignee):
            resp = self._client(viewer).post(
                URL, {'task_id': self.task.pk, 'remind_at': self._future_iso(minutes=15)}, format='json'
            )
            self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.data)
            self.assertEqual(resp.data['task_id'], self.task.pk)
            self.assertEqual(resp.data['task_title'], self.task.title)

        # کاربر بیرونی کار را نمی‌بیند ← 404
        outsider_resp = self._client(self.outsider).post(
            URL, {'task_id': self.task.pk, 'remind_at': self._future_iso(minutes=15)}, format='json'
        )
        self.assertEqual(outsider_resp.status_code, status.HTTP_404_NOT_FOUND)

        # کار ناموجود ← 404
        missing_resp = self._client(self.creator).post(
            URL, {'task_id': 999999, 'remind_at': self._future_iso(minutes=15)}, format='json'
        )
        self.assertEqual(missing_resp.status_code, status.HTTP_404_NOT_FOUND)

    def test_message_reminder_unchanged(self):
        resp = self._client(self.assignee).post(
            URL, {'message_id': self.msg.pk, 'remind_at': self._future_iso(minutes=10)}, format='json'
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.data)
        self.assertEqual(resp.data['message_id'], self.msg.pk)
        self.assertEqual(resp.data['conversation_id'], self.conv.pk)
        self.assertEqual(resp.data['message_text'], 'پیام یادآوری')

        # پیام ناخوانا یا پنهان‌شده ← 404
        self.assertEqual(
            self._client(self.outsider).post(
                URL, {'message_id': self.msg.pk, 'remind_at': self._future_iso(minutes=10)}, format='json'
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        MessageHidden.objects.create(user=self.assignee, message=self.msg)
        self.assertEqual(
            self._client(self.assignee).post(
                URL, {'message_id': self.msg.pk, 'remind_at': self._future_iso(minutes=10)}, format='json'
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )

    def test_open_limit_100(self):
        at = timezone.now() + datetime.timedelta(days=2)
        Reminder.objects.bulk_create([
            Reminder(user=self.creator, title=f'یادآوری {i}', remind_at=at)
            for i in range(Reminder.MAX_OPEN_PER_USER)
        ])
        resp = self._client(self.creator).post(
            URL, {'title': 'صد و یکم', 'remind_at': self._future_iso(days=1)}, format='json'
        )
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(Reminder.objects.filter(user=self.creator).count(), Reminder.MAX_OPEN_PER_USER)

        # لغو یکی اجازهٔ ساخت تازه را می‌دهد
        one = Reminder.objects.filter(user=self.creator).first()
        self.assertEqual(self._client(self.creator).delete(f'{URL}{one.pk}/').status_code, status.HTTP_204_NO_CONTENT)
        ok = self._client(self.creator).post(
            URL, {'title': 'جایگزین', 'remind_at': self._future_iso(days=1)}, format='json'
        )
        self.assertEqual(ok.status_code, status.HTTP_201_CREATED)

    def test_sent_once_even_with_two_claim_calls(self):
        resp = self._client(self.creator).post(
            URL, {'title': 'تک‌ارسال', 'remind_at': self._future_iso(minutes=10)}, format='json'
        )
        rem_id = resp.data['id']
        later = timezone.now() + datetime.timedelta(minutes=11)
        self.assertEqual(self._tick(later), 1)
        self.assertEqual(self._tick(later), 0)
        rem = Reminder.objects.get(pk=rem_id)
        self.assertIsNotNone(rem.sent_at)
        self.assertEqual(Notification.objects.filter(recipient=self.creator, notification_type='task_reminder').count(), 1)

    def test_notification_failure_rolls_back_reminder(self):
        resp = self._client(self.creator).post(
            URL, {'title': 'خطای اعلان', 'remind_at': self._future_iso(minutes=10)}, format='json'
        )
        rem_id = resp.data['id']
        later = timezone.now() + datetime.timedelta(minutes=11)
        with mock.patch('notifications.services.create_notifications', side_effect=RuntimeError('db error')):
            with self.assertRaises(RuntimeError):
                self._tick(later)
        self.assertIsNone(Reminder.objects.get(pk=rem_id).sent_at)
        self.assertEqual(self._tick(later), 1)
        self.assertEqual(Notification.objects.filter(recipient=self.creator, notification_type='task_reminder').count(), 1)

    def test_notifications_urls_and_titles_for_all_three_kinds(self):
        long_note = 'آ' * 140
        r_standalone = Reminder.objects.create(
            user=self.creator, title='', note=long_note,
            remind_at=timezone.now() - datetime.timedelta(minutes=5),
        )
        r_task = Reminder.objects.create(
            user=self.creator, task=self.task, title='', note='',
            remind_at=timezone.now() - datetime.timedelta(minutes=4),
        )
        r_msg = Reminder.objects.create(
            user=self.assignee, message=self.msg, conversation_id=self.conv.pk,
            message_text=self.msg.text, sender_name='علی رضایی',
            remind_at=timezone.now() - datetime.timedelta(minutes=3),
        )
        self.assertEqual(self._tick(timezone.now()), 3)

        n_standalone = Notification.objects.get(recipient=self.creator, target_model='Reminder', target_id=str(r_standalone.pk))
        self.assertEqual(n_standalone.notification_type, 'task_reminder')
        self.assertEqual(n_standalone.url, f'/app/tasks/reminders/{r_standalone.pk}')
        self.assertEqual(n_standalone.title, 'یادآوری')
        self.assertEqual(len(n_standalone.message), 120)
        self.assertTrue(n_standalone.message.endswith('...'))

        n_task = Notification.objects.get(recipient=self.creator, target_model='Task', target_id=str(self.task.pk))
        self.assertEqual(n_task.notification_type, 'task_reminder')
        self.assertEqual(n_task.url, f'/app/tasks/{self.task.pk}')
        self.assertEqual(n_task.title, 'یادآوری کار')
        self.assertEqual(n_task.message, self.task.title)

        n_msg = Notification.objects.get(recipient=self.assignee, notification_type='chat_reminder')
        self.assertEqual(n_msg.target_model, 'Conversation')
        self.assertEqual(n_msg.target_id, str(self.conv.pk))

    def test_daily_recurrence_creates_next_occurrence(self):
        start_g = jdatetime.datetime(1405, 5, 10, 9, 30, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        rem = Reminder.objects.create(
            user=self.creator,
            title='گزارش روزانه',
            note='ثبت آمار',
            remind_at=start_g,
            recurrence=ReminderRecurrence.DAILY,
        )
        self.assertEqual(self._tick(start_g + datetime.timedelta(minutes=1)), 1)

        rem.refresh_from_db()
        self.assertIsNotNone(rem.sent_at)
        nxt = Reminder.objects.get(previous=rem)
        expected_g = jdatetime.datetime(1405, 5, 11, 9, 30, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        self.assertEqual(nxt.remind_at, expected_g)
        self.assertEqual(nxt.title, 'گزارش روزانه')
        self.assertEqual(nxt.note, 'ثبت آمار')
        self.assertEqual(nxt.recurrence, ReminderRecurrence.DAILY)
        self.assertIsNone(nxt.sent_at)
        self.assertIsNone(nxt.cancelled_at)

    def test_weekly_recurrence_creates_next_occurrence(self):
        start_g = jdatetime.datetime(1405, 5, 10, 14, 0, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        rem = Reminder.objects.create(
            user=self.creator,
            title='جلسه هفتگی',
            remind_at=start_g,
            recurrence=ReminderRecurrence.WEEKLY,
        )
        self.assertEqual(self._tick(start_g + datetime.timedelta(seconds=30)), 1)
        nxt = Reminder.objects.get(previous=rem)
        expected_g = jdatetime.datetime(1405, 5, 17, 14, 0, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        self.assertEqual(nxt.remind_at, expected_g)

    def test_monthly_shamsi_day_31_month_6_to_day_30_month_7(self):
        start_g = jdatetime.datetime(1405, 6, 31, 11, 15, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        rem = Reminder.objects.create(
            user=self.creator,
            title='پایان شهریور',
            remind_at=start_g,
            recurrence=ReminderRecurrence.MONTHLY,
        )
        self.assertEqual(self._tick(start_g + datetime.timedelta(minutes=1)), 1)
        nxt = Reminder.objects.get(previous=rem)
        expected_g = jdatetime.datetime(1405, 7, 30, 11, 15, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        self.assertEqual(nxt.remind_at, expected_g)

    def test_monthly_shamsi_day_30_month_11_to_month_12_non_leap_and_leap(self):
        # ۱۴۰۴ کبیسه نیست ← اسفند ۲۹ روز دارد
        self.assertFalse(jdatetime.date(1404, 1, 1).isleap())
        non_leap_start = jdatetime.datetime(1404, 11, 30, 8, 45, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        rem_non_leap = Reminder.objects.create(
            user=self.creator,
            title='بهمن سال عادی',
            remind_at=non_leap_start,
            recurrence=ReminderRecurrence.MONTHLY,
        )
        self.assertEqual(self._tick(non_leap_start + datetime.timedelta(minutes=1)), 1)
        nxt_non_leap = Reminder.objects.get(previous=rem_non_leap)
        expected_non_leap = jdatetime.datetime(1404, 12, 29, 8, 45, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        self.assertEqual(nxt_non_leap.remind_at, expected_non_leap)

        # ۱۴۰۳ کبیسه است ← اسفند ۳۰ روز دارد
        self.assertTrue(jdatetime.date(1403, 1, 1).isleap())
        leap_start = jdatetime.datetime(1403, 11, 30, 8, 45, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        rem_leap = Reminder.objects.create(
            user=self.creator,
            title='بهمن سال کبیسه',
            remind_at=leap_start,
            recurrence=ReminderRecurrence.MONTHLY,
        )
        self.assertEqual(self._tick(leap_start + datetime.timedelta(minutes=1)), 1)
        nxt_leap = Reminder.objects.get(previous=rem_leap)
        expected_leap = jdatetime.datetime(1403, 12, 30, 8, 45, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        self.assertEqual(nxt_leap.remind_at, expected_leap)

    def test_recurrence_until_stops_series(self):
        day1 = jdatetime.datetime(1405, 2, 1, 10, 0, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        day2_date = jdatetime.date(1405, 2, 2).togregorian()
        rem = Reminder.objects.create(
            user=self.creator,
            title='سری محدود',
            remind_at=day1,
            recurrence=ReminderRecurrence.DAILY,
            recurrence_until=day2_date,
        )
        # در روز اول، رخداد دوم (روز دوم <= recurrence_until) ساخته می‌شود
        self.assertEqual(self._tick(day1 + datetime.timedelta(minutes=1)), 1)
        rem2 = Reminder.objects.get(previous=rem)
        self.assertEqual(rem2.remind_at.astimezone(TEHRAN_TZ).date(), day2_date)

        # در روز دوم، رخداد سوم از recurrence_until می‌گذرد و نباید ساخته شود
        self.assertEqual(self._tick(rem2.remind_at + datetime.timedelta(minutes=1)), 1)
        self.assertFalse(Reminder.objects.filter(previous=rem2).exists())

    def test_missed_occurrences_skip_forward_without_flooding(self):
        # یادآوری روزانه که ۵ روز پیش سررسید شده، در زمان اکنون فقط ۱ بار فرستاده و ۱ بار آینده می‌سازد
        start_g = jdatetime.datetime(1405, 4, 1, 10, 0, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        now_g = jdatetime.datetime(1405, 4, 6, 12, 0, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        rem = Reminder.objects.create(
            user=self.creator,
            title='جاافتاده روزانه',
            remind_at=start_g,
            recurrence=ReminderRecurrence.DAILY,
        )
        self.assertEqual(self._tick(now_g), 1)
        self.assertEqual(Notification.objects.filter(recipient=self.creator, notification_type='task_reminder').count(), 1)
        nxt = Reminder.objects.get(previous=rem)
        expected_g = jdatetime.datetime(1405, 4, 7, 10, 0, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        self.assertEqual(nxt.remind_at, expected_g)

        # همچنین برای ماهانه از شهریور ۳۱ به بعد از مهر تا آبان
        m_start = jdatetime.datetime(1405, 6, 31, 9, 0, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        m_now = jdatetime.datetime(1405, 8, 5, 10, 0, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        m_rem = Reminder.objects.create(
            user=self.assignee,
            title='جاافتاده ماهانه',
            remind_at=m_start,
            recurrence=ReminderRecurrence.MONTHLY,
        )
        # روزانهٔ ساخته‌شده برای ۱۴۰۵/۰۴/۰۷ را لغو می‌کنیم تا فقط ماهانه ارزیابی شود
        nxt.cancelled_at = now_g
        nxt.save(update_fields=['cancelled_at'])
        self.assertEqual(self._tick(m_now), 1)
        m_nxt = Reminder.objects.get(previous=m_rem)
        expected_m = jdatetime.datetime(1405, 8, 30, 9, 0, 0).togregorian().replace(tzinfo=TEHRAN_TZ)
        self.assertEqual(m_nxt.remind_at, expected_m)

    def test_cancel_keeps_row_and_prevents_sending(self):
        client = self._client(self.creator)
        created = client.post(
            URL, {'title': 'لغوشدنی', 'remind_at': self._future_iso(minutes=10)}, format='json'
        ).data
        rem_id = created['id']

        resp = client.delete(f'{URL}{rem_id}/')
        self.assertEqual(resp.status_code, status.HTTP_204_NO_CONTENT)

        row = Reminder.objects.get(pk=rem_id)
        self.assertIsNotNone(row.cancelled_at)
        self.assertFalse(row.is_open)
        self.assertEqual(client.get(URL).data, [])
        self.assertEqual(client.get(f'{URL}?status=all').data, [])
        self.assertEqual(self._tick(timezone.now() + datetime.timedelta(minutes=20)), 0)

    def test_update_open_reminder_and_reject_sent_or_cancelled(self):
        client = self._client(self.creator)
        rem_id = client.post(
            URL, {'title': 'اولیه', 'remind_at': self._future_iso(hours=1)}, format='json'
        ).data['id']
        until_str = (timezone.localdate() + datetime.timedelta(days=30)).isoformat()
        patched = client.patch(
            f'{URL}{rem_id}/',
            {
                'title': 'ویرایش‌شده',
                'note': 'یادداشت تازه',
                'recurrence': ReminderRecurrence.WEEKLY,
                'recurrence_until': until_str,
            },
            format='json',
        )
        self.assertEqual(patched.status_code, status.HTTP_200_OK, patched.data)
        self.assertEqual(patched.data['title'], 'ویرایش‌شده')
        self.assertEqual(patched.data['recurrence'], ReminderRecurrence.WEEKLY)
        self.assertEqual(patched.data['recurrence_until'], until_str)

        # پاک کردن هر دو عنوان و یادداشت روی یادآوری مستقل مجاز نیست
        empty_patch = client.patch(f'{URL}{rem_id}/', {'title': '', 'note': ''}, format='json')
        self.assertEqual(empty_patch.status_code, status.HTTP_400_BAD_REQUEST)

        # پس از ارسال دیگر قابل ویرایش نیست
        Reminder.objects.filter(pk=rem_id).update(sent_at=timezone.now())
        sent_patch = client.patch(f'{URL}{rem_id}/', {'title': 'پس از ارسال'}, format='json')
        self.assertEqual(sent_patch.status_code, status.HTTP_400_BAD_REQUEST)

        # یادآوری لغوشده هم قابل ویرایش نیست
        rem2_id = client.post(
            URL, {'title': 'لغوی', 'remind_at': self._future_iso(hours=2)}, format='json'
        ).data['id']
        client.delete(f'{URL}{rem2_id}/')
        cancelled_patch = client.patch(f'{URL}{rem2_id}/', {'title': 'تغییر'}, format='json')
        self.assertEqual(cancelled_patch.status_code, status.HTTP_400_BAD_REQUEST)

    def test_list_status_filtering(self):
        client = self._client(self.creator)
        open_rem = Reminder.objects.create(
            user=self.creator, title='باز', remind_at=timezone.now() + datetime.timedelta(hours=1)
        )
        sent_rem = Reminder.objects.create(
            user=self.creator, title='فرستاده‌شده',
            remind_at=timezone.now() - datetime.timedelta(hours=1), sent_at=timezone.now()
        )
        cancelled_rem = Reminder.objects.create(
            user=self.creator, title='لغو',
            remind_at=timezone.now() + datetime.timedelta(hours=2), cancelled_at=timezone.now()
        )

        self.assertEqual([r['id'] for r in client.get(URL).data], [open_rem.pk])
        self.assertEqual([r['id'] for r in client.get(f'{URL}?status=sent').data], [sent_rem.pk])
        self.assertEqual(
            {r['id'] for r in client.get(f'{URL}?status=all').data},
            {open_rem.pk, sent_rem.pk},
        )
        self.assertNotIn(cancelled_rem.pk, [r['id'] for r in client.get(f'{URL}?status=all').data])
        self.assertEqual(client.get(f'{URL}?status=wrong').status_code, status.HTTP_400_BAD_REQUEST)

    def test_chat_blocked_user_message_reminder_stays_open_but_standalone_sends(self):
        due = timezone.now() - datetime.timedelta(minutes=2)
        msg_rem = Reminder.objects.create(
            user=self.assignee, message=self.msg, conversation_id=self.conv.pk,
            message_text=self.msg.text, sender_name='علی', remind_at=due,
        )
        standalone_rem = Reminder.objects.create(
            user=self.assignee, title='مستقل کاربر چت‌بسته', remind_at=due,
        )
        ChatUserPolicy.objects.update_or_create(user=self.assignee, defaults={'chat_allowed': False})

        self.assertEqual(self._tick(timezone.now()), 1)
        msg_rem.refresh_from_db()
        standalone_rem.refresh_from_db()
        self.assertIsNone(msg_rem.sent_at)
        self.assertIsNone(msg_rem.cancelled_at)
        self.assertIsNotNone(standalone_rem.sent_at)

    def test_task_blocked_user_standalone_reminder_stays_open_but_message_sends(self):
        due = timezone.now() - datetime.timedelta(minutes=2)
        standalone_rem = Reminder.objects.create(
            user=self.creator, title='مستقل کاربر کاربسته', remind_at=due,
        )
        task_rem = Reminder.objects.create(
            user=self.creator, task=self.task, title='یادآوری کار بسته', remind_at=due,
        )
        msg_rem = Reminder.objects.create(
            user=self.creator, message=self.msg, conversation_id=self.conv.pk,
            message_text=self.msg.text, sender_name='علی', remind_at=due,
        )
        TaskUserPolicy.objects.update_or_create(user=self.creator, defaults={'tasks_allowed': False})

        self.assertEqual(self._tick(timezone.now()), 1)
        standalone_rem.refresh_from_db()
        task_rem.refresh_from_db()
        msg_rem.refresh_from_db()
        self.assertIsNone(standalone_rem.sent_at)
        self.assertIsNone(standalone_rem.cancelled_at)
        self.assertIsNone(task_rem.sent_at)
        self.assertIsNone(task_rem.cancelled_at)
        self.assertIsNotNone(msg_rem.sent_at)

    def test_other_user_reminder_404(self):
        rem_id = self._client(self.creator).post(
            URL, {'title': 'خصوصی', 'remind_at': self._future_iso(hours=1)}, format='json'
        ).data['id']

        other_client = self._client(self.assignee)
        self.assertEqual(other_client.get(URL).data, [])
        self.assertEqual(other_client.get(f'{URL}{rem_id}/').status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(
            other_client.patch(f'{URL}{rem_id}/', {'title': 'تغییر غیرمجاز'}, format='json').status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(other_client.delete(f'{URL}{rem_id}/').status_code, status.HTTP_404_NOT_FOUND)
        self.assertTrue(Reminder.objects.get(pk=rem_id).is_open)
