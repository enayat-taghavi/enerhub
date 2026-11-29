"""
تست‌های فهرست‌های کارتابل کارها (waiting_me، created، assigned، closed، all)،
شمارش، فیلتر گفتگو، صفحه‌بندی و جستجو از راه API (بخش ۴.۳ و ۴.۹ طرح کارها).
"""
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from communications.models import Conversation, ConversationType, Message
from companies.models import Company, SectionAssignment
from tasks.models import TaskAssignment
from workflow.models import WorkflowSubstitute

User = get_user_model()


class TaskListAPITests(TestCase):
    def setUp(self):
        super().setUp()
        self.co = Company.objects.create(code='B2L-1', name='شرکت فهرست', is_active=True)
        self.su = User.objects.create_superuser(username='lst_su', email='su@lst.test', password='x')
        self.creator = User.objects.create_user(username='lst_creator', first_name='علی', last_name='رضایی', password='x')
        self.assignee = User.objects.create_user(username='lst_assignee', first_name='مریم', last_name='کاظمی', password='x')
        self.sub = User.objects.create_user(username='lst_sub', first_name='نازنین', last_name='شریفی', password='x')
        self.other = User.objects.create_user(username='lst_other', first_name='پویا', last_name='اکبری', password='x')

        for u in (self.creator, self.assignee, self.sub, self.other):
            SectionAssignment.objects.create(user=u, company=self.co, role='employee', is_active=True)

        self.conv = Conversation.objects.create(title='گروه', conv_type=ConversationType.GROUP, created_by=self.creator)
        self.conv.participants.add(self.creator, self.assignee)
        self.msg = Message.objects.create(conversation=self.conv, sender=self.creator, text='پیام گفتگو')

    def _client(self, user=None):
        client = APIClient()
        if user is not None:
            client.force_authenticate(user=user)
        return client

    def _create(self, title, *, assignees=None, needs_approval=True, message_id=None):
        assignees = assignees or [self.assignee.pk]
        body = {
            'company_id': self.co.pk,
            'title': title,
            'assignee_ids': assignees,
            'needs_approval': needs_approval,
        }
        if message_id is not None:
            body['message_id'] = message_id
        res = self._client(self.creator).post('/api/tasks/', body, format='json')
        self.assertEqual(res.status_code, 201, res.content)
        return res.json()

    def _act(self, user, task_id, asg_id, action, **extra):
        res = self._client(user).post(
            f'/api/tasks/{task_id}/assignments/{asg_id}/action/',
            {'action': action, **extra},
            format='json',
        )
        self.assertEqual(res.status_code, 200, res.content)
        return res.json()

    def test_waiting_me_box_is_default_and_includes_substitute(self):
        today = timezone.localdate()
        WorkflowSubstitute.objects.create(
            principal=self.assignee,
            substitute=self.sub,
            company=self.co,
            start_date=today,
            end_date=today + timedelta(days=2),
        )
        t_open = self._create('کار باز')
        t_sub = self._create('کار تحویل‌شده')
        self._act(self.assignee, t_sub['id'], t_sub['assignments'][0]['id'], 'submit', revision=0, text='تحویل')

        # پیش‌فرض بدون box همان waiting_me است
        res_a = self._client(self.assignee).get('/api/tasks/')
        self.assertEqual(res_a.status_code, 200)
        self.assertEqual(res_a.json()['count'], 1)
        self.assertEqual([r['id'] for r in res_a.json()['results']], [t_open['id']])

        res_sub = self._client(self.sub).get('/api/tasks/?box=waiting_me')
        self.assertEqual(res_sub.status_code, 200)
        self.assertEqual([r['id'] for r in res_sub.json()['results']], [t_open['id']])
        self.assertTrue(res_sub.json()['results'][0]['waiting_me'])

        res_c = self._client(self.creator).get('/api/tasks/?box=waiting_me')
        self.assertEqual(res_c.status_code, 200)
        self.assertEqual([r['id'] for r in res_c.json()['results']], [t_sub['id']])
        self.assertTrue(res_c.json()['results'][0]['waiting_me'])

    def test_created_and_assigned_boxes_and_list_item_shape(self):
        t_open = self._create('کار سپرده‌شده')
        t_closed = self._create('کار پایان‌یافته', needs_approval=False)
        self._act(self.assignee, t_closed['id'], t_closed['assignments'][0]['id'], 'submit', revision=0)

        res_created = self._client(self.creator).get('/api/tasks/?box=created')
        self.assertEqual(res_created.status_code, 200)
        results = res_created.json()['results']
        self.assertEqual([r['id'] for r in results], [t_open['id']])

        item = results[0]
        expected_list_keys = {
            'id', 'title', 'priority', 'source', 'company', 'section', 'created_by', 'is_creator',
            'is_closed', 'due_at', 'due_at_shamsi', 'created_at', 'created_at_shamsi', 'closed_at',
            'waiting_me', 'my_assignment', 'assignments_summary', 'conversation_id', 'message_id',
        }
        self.assertEqual(set(item.keys()), expected_list_keys)
        self.assertIsNotNone(item['my_assignment'])
        self.assertNotIn('events', item['my_assignment'])
        self.assertEqual(item['assignments_summary'], {'total': 1, 'open': 1, 'waiting_me': 0})

        res_assigned = self._client(self.assignee).get('/api/tasks/?box=assigned')
        self.assertEqual(res_assigned.status_code, 200)
        self.assertEqual([r['id'] for r in res_assigned.json()['results']], [t_open['id']])

    def test_closed_and_all_boxes_and_closed_ordering(self):
        t1 = self._create('کار اول', needs_approval=False)
        t2 = self._create('کار دوم', needs_approval=False)
        t3 = self._create('کار باز')

        self._act(self.assignee, t1['id'], t1['assignments'][0]['id'], 'submit', revision=0)
        self._act(self.assignee, t2['id'], t2['assignments'][0]['id'], 'submit', revision=0)

        res_closed = self._client(self.assignee).get('/api/tasks/?box=closed')
        self.assertEqual(res_closed.status_code, 200)
        self.assertEqual([r['id'] for r in res_closed.json()['results']], [t2['id'], t1['id']])

        res_all = self._client(self.assignee).get('/api/tasks/?box=all')
        self.assertEqual(res_all.status_code, 200)
        self.assertEqual(res_all.json()['count'], 3)
        self.assertEqual({r['id'] for r in res_all.json()['results']}, {t1['id'], t2['id'], t3['id']})

    def test_counts_endpoint_and_left_company_resets_to_zero(self):
        t_open = self._create('باز')
        t_sub = self._create('منتظر تأیید')
        self._act(self.assignee, t_sub['id'], t_sub['assignments'][0]['id'], 'submit', revision=0)
        t_done = self._create('بسته', needs_approval=False)
        self._act(self.assignee, t_done['id'], t_done['assignments'][0]['id'], 'submit', revision=0)

        self.assertEqual(
            self._client(self.assignee).get('/api/tasks/counts/').json(),
            {'waiting_me': 1, 'open_created': 0, 'open_assigned': 2},
        )
        self.assertEqual(
            self._client(self.creator).get('/api/tasks/counts/').json(),
            {'waiting_me': 1, 'open_created': 2, 'open_assigned': 0},
        )

        SectionAssignment.objects.filter(user=self.assignee, company=self.co).update(is_active=False)
        self.assertEqual(
            self._client(self.assignee).get('/api/tasks/counts/').json(),
            {'waiting_me': 0, 'open_created': 0, 'open_assigned': 0},
        )

    def test_conversation_id_returns_plain_array_and_ignores_box(self):
        t_chat = self._create('کار چتی', needs_approval=False, message_id=self.msg.pk)
        self._act(self.assignee, t_chat['id'], t_chat['assignments'][0]['id'], 'submit', revision=0)
        self._create('کار منویی')

        # با وجود box=waiting_me که کار بسته‌شده را برنمی‌گرداند، conversation_id کار گفتگو را در آرایهٔ ساده می‌دهد
        res = self._client(self.assignee).get(f'/api/tasks/?box=waiting_me&conversation_id={self.conv.pk}')
        self.assertEqual(res.status_code, 200, res.content)
        data = res.json()
        self.assertIsInstance(data, list)
        self.assertEqual([r['id'] for r in data], [t_chat['id']])

        # کاربر غیرمرتبط هیچ کاری نمی‌بیند
        res_other = self._client(self.other).get(f'/api/tasks/?conversation_id={self.conv.pk}')
        self.assertEqual(res_other.status_code, 200)
        self.assertEqual(res_other.json(), [])

    def test_pagination_and_search_q(self):
        t1 = self._create('فاکتور آبان')
        t2 = self._create('گزارش مهر')
        t3 = self._create('فاکتور آذر')

        # کمتر از ۲ نویسه فیلتر نمی‌کند
        res_short = self._client(self.assignee).get('/api/tasks/?box=assigned&q=ف')
        self.assertEqual(res_short.status_code, 200)
        self.assertEqual(res_short.json()['count'], 3)

        # ۲ نویسه به بالا فیلتر می‌کند
        res_q = self._client(self.assignee).get('/api/tasks/?box=assigned&q=فاکتور')
        self.assertEqual(res_q.status_code, 200)
        self.assertEqual(res_q.json()['count'], 2)
        self.assertEqual({r['id'] for r in res_q.json()['results']}, {t1['id'], t3['id']})

        # صفحه‌بندی به ترتیب تازه‌ترین فعالیت
        p1 = self._client(self.assignee).get('/api/tasks/?box=assigned&page=1&page_size=2')
        p2 = self._client(self.assignee).get('/api/tasks/?box=assigned&page=2&page_size=2')
        self.assertEqual(p1.status_code, 200)
        self.assertEqual(p2.status_code, 200)
        self.assertEqual(p1.json()['count'], 3)
        self.assertEqual(p1.json()['page'], 1)
        self.assertEqual(p1.json()['page_size'], 2)
        self.assertEqual([r['id'] for r in p1.json()['results']], [t3['id'], t2['id']])
        self.assertEqual([r['id'] for r in p2.json()['results']], [t1['id']])

    def test_invalid_box_or_conversation_and_superuser_empty(self):
        bad_box = self._client(self.assignee).get('/api/tasks/?box=unknown')
        self.assertEqual(bad_box.status_code, 400)
        self.assertEqual(bad_box.json()['code'], 'invalid_box')

        bad_conv = self._client(self.assignee).get('/api/tasks/?conversation_id=abc')
        self.assertEqual(bad_conv.status_code, 400)
        self.assertEqual(bad_conv.json()['code'], 'invalid_conversation')

        self._create('کار عمومی')
        su_list = self._client(self.su).get('/api/tasks/?box=all')
        self.assertEqual(su_list.status_code, 200)
        self.assertEqual(su_list.json()['count'], 0)
        self.assertEqual(su_list.json()['results'], [])
        self.assertEqual(
            self._client(self.su).get('/api/tasks/counts/').json(),
            {'waiting_me': 0, 'open_created': 0, 'open_assigned': 0},
        )

    def test_rich_search_privacy_and_company_priority_filters(self):
        co2 = Company.objects.create(code='B2L-2', name='شرکت دوم', is_active=True)
        SectionAssignment.objects.create(user=self.creator, company=co2, role='employee', is_active=True)
        SectionAssignment.objects.create(user=self.assignee, company=co2, role='employee', is_active=True)

        t_desc = self._client(self.creator).post('/api/tasks/', {
            'company_id': self.co.pk,
            'title': 'کار اول',
            'description': 'پیگیری حواله گمرک',
            'priority': 'urgent',
            'assignee_ids': [self.assignee.pk, self.other.pk],
        }, format='json').json()
        t_co2 = self._client(self.creator).post('/api/tasks/', {
            'company_id': co2.pk,
            'title': 'کار عادی شرکت دو',
            'priority': 'normal',
            'assignee_ids': [self.assignee.pk],
        }, format='json').json()

        # جستجو در توضیح و نام شرکت و نام سازنده
        res_desc = self._client(self.assignee).get('/api/tasks/?box=assigned&q=گمرک')
        self.assertEqual([r['id'] for r in res_desc.json()['results']], [t_desc['id']])

        res_co_name = self._client(self.assignee).get('/api/tasks/?box=assigned&q=شرکت دوم')
        self.assertEqual([r['id'] for r in res_co_name.json()['results']], [t_co2['id']])

        res_creator = self._client(self.assignee).get('/api/tasks/?box=assigned&q=علی رضایی')
        self.assertEqual(res_creator.json()['count'], 2)

        # جستجو با نام مسئول: سازنده پیدا می‌کند، اما هم‌مسئولِ غیرسازنده نام پویا را نمی‌بیند
        res_by_creator = self._client(self.creator).get('/api/tasks/?box=created&q=پویا اکبری')
        self.assertEqual([r['id'] for r in res_by_creator.json()['results']], [t_desc['id']])
        res_by_co_assignee = self._client(self.assignee).get('/api/tasks/?box=assigned&q=پویا اکبری')
        self.assertEqual(res_by_co_assignee.json()['count'], 0)

        # فیلتر شرکت و اولویت
        res_f_co = self._client(self.assignee).get(f'/api/tasks/?box=assigned&company={co2.pk}')
        self.assertEqual([r['id'] for r in res_f_co.json()['results']], [t_co2['id']])
        res_f_prio = self._client(self.assignee).get('/api/tasks/?box=assigned&priority=urgent')
        self.assertEqual([r['id'] for r in res_f_prio.json()['results']], [t_desc['id']])

        # شرکت غیرعضو خالی است و شرکت/اولویت نامعتبر ۴۰۰ می‌دهند
        foreign_co = Company.objects.create(code='B2L-3', name='بیگانه', is_active=True)
        res_foreign = self._client(self.assignee).get(f'/api/tasks/?box=assigned&company={foreign_co.pk}')
        self.assertEqual(res_foreign.status_code, 200)
        self.assertEqual(res_foreign.json()['count'], 0)
        self.assertEqual(self._client(self.assignee).get('/api/tasks/?company=abc').status_code, 400)
        self.assertEqual(self._client(self.assignee).get('/api/tasks/?priority=high').status_code, 400)

    def test_list_queries_do_not_grow_linearly_with_rows(self):
        for i in range(10):
            self._create(f'کار دسته‌ای {i + 1}')

        client = self._client(self.assignee)
        with CaptureQueriesContext(connection) as q_small:
            res2 = client.get('/api/tasks/?box=waiting_me&page_size=2')
        self.assertEqual(res2.status_code, 200)
        self.assertEqual(len(res2.json()['results']), 2)

        with CaptureQueriesContext(connection) as q_large:
            res10 = client.get('/api/tasks/?box=waiting_me&page_size=10')
        self.assertEqual(res10.status_code, 200)
        self.assertEqual(len(res10.json()['results']), 10)
        # تعداد کوئری‌ها برای ۱۰ کار نباید از ۲ کار بیشتر شود (بدون N+1)
        self.assertLessEqual(len(q_large), len(q_small))
