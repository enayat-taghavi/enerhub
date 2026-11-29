"""طرح تغییر زنده (Documents/Live_Updates) گام ۱: ادغام خبرهای یک تراکنش، ثبت زنده و خبر کار گروهی."""
from unittest.mock import AsyncMock, MagicMock, patch

from django.db import transaction
from django.db.models.signals import post_delete, post_save
from django.test import TestCase

from companies import realtime
from companies.models import Company, Project


def doc_events(layer):
    return [(c.args[0], c.args[1]) for c in layer.group_send.call_args_list
            if c.args[1].get('type_str') == 'document_changed']


class LiveMessagesTests(TestCase):
    def test_1_single_doc_keeps_the_old_shape(self):
        buf = {(5, 'thing', 'tab', None): {7: {'action': 'updated', 'status': 'ok', 'section_id': 3}}}
        out = realtime.document_changed_messages(buf)
        self.assertEqual(len(out), 1)
        group, payload = out[0]
        self.assertEqual(group, 'company_5_notifications')
        self.assertEqual(payload['doc_id'], 7)
        self.assertEqual(payload['action'], 'updated')
        self.assertEqual(payload['status'], 'ok')
        self.assertEqual(payload['section_id'], 3)
        self.assertEqual(payload['client_tab_id'], 'tab')
        self.assertNotIn('docs', payload)

    def test_2_many_docs_become_chunked_bulk_messages(self):
        docs = {i: {'action': 'updated', 'status': None, 'section_id': None} for i in range(1, 6)}
        with patch.object(realtime, 'LIVE_DOCS_CHUNK', 2):
            out = realtime.document_changed_messages({(5, 'thing', None, None): docs})
        self.assertEqual(len(out), 3)
        for _, payload in out:
            self.assertIsNone(payload['doc_id'])
            self.assertEqual(payload['action'], 'bulk')
        self.assertEqual([d['doc_id'] for _, p in out for d in p['docs']], [1, 2, 3, 4, 5])

    def test_3_merge_keeps_the_stronger_action_and_latest_status(self):
        d = realtime._merge_doc(None, 'updated', 'draft', 1)
        d = realtime._merge_doc(d, 'status_changed', 'sent', None)
        d = realtime._merge_doc(d, 'updated', None, None)
        self.assertEqual(d, {'action': 'status_changed', 'status': 'sent', 'section_id': 1})
        self.assertEqual(realtime._merge_doc(d, 'deleted', None, None)['action'], 'deleted')


class LiveBufferTests(TestCase):
    def setUp(self):
        realtime._live_local.docs = None
        self.layer = MagicMock()
        self.layer.group_send = AsyncMock()
        p = patch('channels.layers.get_channel_layer', return_value=self.layer)
        p.start()
        self.addCleanup(p.stop)
        self.company = Company.objects.create(code='LIVE1', name='شرکت زنده', is_active=True)

    def test_1_same_doc_twice_in_one_transaction_sends_one_message(self):
        with self.captureOnCommitCallbacks(execute=True):
            realtime.broadcast_document_changed('thing', 1, company_id=self.company.pk)
            realtime.broadcast_document_changed('thing', 1, company_id=self.company.pk, action='status_changed',
                                                status='sent')
        evs = doc_events(self.layer)
        self.assertEqual(len(evs), 1)
        self.assertEqual((evs[0][1]['action'], evs[0][1]['status']), ('status_changed', 'sent'))

    def test_2_two_docs_one_bulk_message_never_global(self):
        with self.captureOnCommitCallbacks(execute=True):
            realtime.broadcast_document_changed('thing', 1, company_id=self.company.pk)
            realtime.broadcast_document_changed('thing', 2, company_id=self.company.pk, action='deleted')
        evs = doc_events(self.layer)
        self.assertEqual(len(evs), 1)
        group, payload = evs[0]
        self.assertEqual(group, f'company_{self.company.pk}_notifications')
        self.assertEqual({(d['doc_id'], d['action']) for d in payload['docs']}, {(1, 'updated'), (2, 'deleted')})

    def test_3_rolled_back_savepoint_sends_nothing(self):
        try:
            with transaction.atomic():
                realtime.broadcast_document_changed('thing', 1, company_id=self.company.pk)
                raise RuntimeError('rollback')
        except RuntimeError:
            pass
        with self.captureOnCommitCallbacks(execute=True):
            realtime.broadcast_document_changed('thing', 2, company_id=self.company.pk)
        evs = doc_events(self.layer)
        self.assertEqual(len(evs), 1)
        self.assertEqual(evs[0][1]['doc_id'], 2)

    def test_4_without_company_nothing_is_queued(self):
        with self.captureOnCommitCallbacks(execute=True) as callbacks:
            realtime.broadcast_document_changed('thing', 1, company_id=None)
        self.assertEqual(callbacks, [])
        self.layer.group_send.assert_not_called()


class RegisterLiveTests(TestCase):
    DOC = 'live_test_project'

    def setUp(self):
        realtime._live_local.docs = None
        self.layer = MagicMock()
        self.layer.group_send = AsyncMock()
        p = patch('channels.layers.get_channel_layer', return_value=self.layer)
        p.start()
        self.addCleanup(p.stop)
        self.previous = realtime._LIVE_BY_MODEL.get(Project)
        realtime.register_live(Project, self.DOC, company_of=lambda p: p.company_id, status_of=lambda p: p.code)
        self.addCleanup(self._unregister)
        self.company = Company.objects.create(code='LIVE2', name='شرکت زنده ۲', is_active=True)

    def _unregister(self):
        if self.previous is None:
            realtime._LIVE_BY_MODEL.pop(Project, None)
            post_save.disconnect(sender=Project, dispatch_uid='live_save_companies_project')
            post_delete.disconnect(sender=Project, dispatch_uid='live_delete_companies_project')
        else:
            realtime._LIVE_BY_MODEL[Project] = self.previous

    def mine(self):
        return [p for _, p in doc_events(self.layer) if p['doc_type'] == self.DOC]

    def test_1_create_update_delete_are_sent_automatically(self):
        with self.captureOnCommitCallbacks(execute=True):
            proj = Project.objects.create(company=self.company, code='LP1', name='پروژه')
        self.assertEqual([(p['doc_id'], p['action'], p['status']) for p in self.mine()], [(proj.pk, 'created', 'LP1')])
        self.assertEqual(self.mine()[0]['company_id'], self.company.pk)

        self.layer.group_send.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            proj.name = 'پروژهٔ تازه'
            proj.save()
        self.assertEqual([p['action'] for p in self.mine()], ['updated'])

        self.layer.group_send.reset_mock()
        pk = proj.pk
        with self.captureOnCommitCallbacks(execute=True):
            proj.delete()
        self.assertEqual([(p['doc_id'], p['action']) for p in self.mine()], [(pk, 'deleted')])

    def test_2_create_then_edit_in_one_transaction_stays_created(self):
        with self.captureOnCommitCallbacks(execute=True):
            proj = Project.objects.create(company=self.company, code='LP2', name='پروژه')
            proj.name = 'ب'
            proj.save()
        self.assertEqual([p['action'] for p in self.mine()], ['created'])

    def test_3_queryset_update_needs_notify_live_ids(self):
        a = Project.objects.create(company=self.company, code='LP3', name='الف')
        b = Project.objects.create(company=self.company, code='LP4', name='ب')
        realtime._live_local.docs = None
        self.layer.group_send.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            Project.objects.filter(pk__in=[a.pk, b.pk]).update(name='ج')
            realtime.notify_live_ids(Project, [a.pk, b.pk])
        msgs = self.mine()
        self.assertEqual(len(msgs), 1)
        self.assertEqual({d['doc_id'] for d in msgs[0]['docs']}, {a.pk, b.pk})
        self.assertEqual(realtime.live_doc_types(Project)[-1], self.DOC)
