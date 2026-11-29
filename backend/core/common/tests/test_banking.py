"""هستهٔ بانکی مشترک: نمونه‌های مشترک ناسازگاری (همان که sheba-utils.spec.ts می‌آزماید) و جدول یکتای بانک‌ها."""
import json
from pathlib import Path

from django.test import SimpleTestCase

from common import banking

CASES = json.loads((Path(banking.__file__).with_name('bank_checks_cases.json')).read_text(encoding='utf-8'))['cases']


class SharedMismatchCasesTests(SimpleTestCase):

    def test_shared_cases(self):
        for case in CASES:
            f = case['fields']
            with self.subTest(case['name']):
                self.assertEqual(banking.bank_mismatch_warnings(
                    sheba=f['sheba_number'], account_number=f['account_number'], card_number=f['card_number'],
                    bank_name=f['bank_name']), case['expected'])

    def test_card_inquiry_and_owner_rules(self):
        sheba = 'IR450120000000101111111001'
        other = {'iban': 'IR780170000000101111111001', 'owner_name': 'دیگری', 'compare': None}
        self.assertIn(banking.MISMATCH_CARD_IBAN, banking.bank_mismatch_warnings(sheba=sheba, card_res=other))
        self.assertEqual(banking.inquiry_owner_name(sheba, None, other), '')
        same = {'iban': sheba, 'owner_name': 'علی رضایی'}
        self.assertEqual(banking.inquiry_owner_name(sheba, None, same), 'علی رضایی')
        self.assertEqual(banking.inquiry_owner_name(sheba, {'owner_name': 'حسن'}, same), 'حسن')
        mismatch = banking.bank_mismatch_warnings(sheba=sheba, iban_res={'owner_name': 'حسن', 'compare': 'mismatch'})
        self.assertEqual(mismatch, [banking.owner_name_mismatch_text('حسن')])


class BankTableTests(SimpleTestCase):

    def test_codes_bins_and_jibit_ids_are_unique(self):
        codes = [b['code'] for b in banking.BANKS]
        self.assertEqual(len(codes), len(set(codes)))
        bins = [x for b in banking.BANKS for x in b['bins']]
        self.assertEqual(len(bins), len(set(bins)))
        ids = [b['jibit'] for b in banking.BANKS if b['jibit']]
        self.assertEqual(len(ids), len(set(ids)))

    def test_melal_and_noor_codes_match_card_bins(self):
        self.assertEqual(banking.bank_code_from_card('6062560000000000'), '075')
        self.assertEqual(banking.BANKS_BY_CODE['075']['short_name'], 'ملل')
        self.assertEqual(banking.BANKS_BY_CODE['080']['short_name'], 'نور')
        self.assertNotIn('051', banking.BANKS_BY_CODE)

    def test_sheba_round_trip(self):
        sheba = banking.generate_sheba_from_account('بانک ملت', '0101111111001')
        self.assertEqual(sheba, 'IR450120000000101111111001')
        self.assertTrue(banking.validate_sheba(sheba)[0])
        self.assertTrue(banking.iban_checksum_ok(sheba))
        self.assertEqual(banking.extract_account_number_from_sheba(sheba), '101111111001')
