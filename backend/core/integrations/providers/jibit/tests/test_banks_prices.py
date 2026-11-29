"""Unit tests for Jibit bank code/name mappings and tariff prices."""

from __future__ import annotations

import unittest

from common import banking

from ..banks import JIBIT_BANKS, bank_code, bank_name_fa
from ..prices import PRICES_RIALS, price_rials


class BanksAndPricesTests(unittest.TestCase):
    def test_jibit_banks_count_and_entries(self) -> None:
        self.assertEqual(len(JIBIT_BANKS), 30)
        self.assertEqual(JIBIT_BANKS['MARKAZI'], ('010', banking.BANKS_BY_CODE['010']['name']))
        self.assertEqual(JIBIT_BANKS['TEJARAT'], ('018', 'بانک تجارت'))
        self.assertEqual(JIBIT_BANKS['MELAL'], ('075', 'موسسه اعتباری ملل'))
        self.assertEqual(JIBIT_BANKS['NOOR'], ('080', 'موسسه اعتباری نور'))
        self.assertEqual(JIBIT_BANKS['IRAN_VENEZUELA'], ('095', 'بانک ایران و ونزوئلا'))

    def test_bank_code_lookup_and_unknowns(self) -> None:
        self.assertEqual(bank_code('MELLI'), '017')
        self.assertEqual(bank_code('tejarat'), '018')
        self.assertIsNone(bank_code('UNKNOWN'))
        self.assertIsNone(bank_code('NON_EXISTENT'))
        self.assertIsNone(bank_code(None))

    def test_bank_name_fa_lookup_and_fallback(self) -> None:
        self.assertEqual(bank_name_fa('PASARGAD'), 'بانک پاسارگاد')
        self.assertEqual(bank_name_fa('CUSTOM_BANK'), 'CUSTOM_BANK')
        self.assertEqual(bank_name_fa('UNKNOWN'), 'UNKNOWN')

    def test_prices_rials_table_and_lookup(self) -> None:
        self.assertEqual(
            PRICES_RIALS,
            {
                'iban': 4000,
                'card': 4000,
                'card_iban': 6000,
                'deposit_iban': 4500,
                'iban_national_code': 20000,
                'availability': 0,
                'token': 0,
                'balances': 0,
                'daily_report': 0,
            },
        )
        self.assertEqual(price_rials('iban'), 4000)
        self.assertEqual(price_rials('card_iban'), 6000)
        self.assertEqual(price_rials('iban_national_code'), 20000)
        self.assertEqual(price_rials('token'), 0)
        self.assertIsNone(price_rials('nonexistent'))
        self.assertIsNone(price_rials(None))
