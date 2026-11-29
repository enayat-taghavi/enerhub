"""Unit tests for Persian/Arabic name cleaning, display formatting, and comparison."""

from __future__ import annotations

import unittest

from ..names import clean_name, compare_names, display_name


class NamesTests(unittest.TestCase):
    def test_clean_name_strips_half_spaces_diacritics_tatweel_and_arabic_variants(self) -> None:
        raw = '\u200cعِنايَت\u200c \u200bالّله\u200d ـ تقوى\ufeff سوق\u200c'
        self.assertEqual(clean_name(raw), 'عنایتاللهتقویسوق')
        self.assertEqual(clean_name('مهدي كاظمى'), 'مهدیکاظمی')

    def test_clean_name_drops_leading_titles_only_as_separate_words(self) -> None:
        self.assertEqual(clean_name('سید علی رضایی'), 'علیرضایی')
        self.assertEqual(clean_name('سیده فاطمه حسینی'), 'فاطمهحسینی')
        self.assertEqual(clean_name('حاج اکبر کریمی'), 'اکبرکریمی')
        self.assertEqual(clean_name('حاجیه مریم نوری'), 'مریمنوری')
        self.assertEqual(clean_name('مهندس رضا محمدی'), 'رضامحمدی')
        self.assertEqual(clean_name('دکتر سارا امیری'), 'ساراامیری')
        self.assertEqual(clean_name('حاج سید حسن موسوی'), 'حسنموسوی')

        # Must NOT strip when part of a word or non-leading
        self.assertEqual(clean_name('سیدی علی'), 'سیدیعلی')
        self.assertEqual(clean_name('دکترا علی'), 'دکتراعلی')
        self.assertEqual(clean_name('مهندسی برق'), 'مهندسیبرق')
        self.assertEqual(clean_name('علی سید'), 'علیسید')

    def test_display_name_fixes_characters_and_normalizes_spaces(self) -> None:
        self.assertEqual(
            display_name('\u200cعنایت\u200c \u200cاله\u200c', 'تقوی\u200c سوق\u200c'),
            'عنایت اله تقوی سوق',
        )
        self.assertEqual(display_name('  علي  ', '  كاظمى '), 'علی کاظمی')
        self.assertEqual(display_name('سید علی', 'رضایی'), 'سید علی رضایی')
        self.assertEqual(display_name(None, ''), '')

    def test_compare_names_match_with_titles_and_arabic_forms(self) -> None:
        owners = [{'first_name': '\u200cعلي\u200c', 'last_name': 'رضائى'}]
        self.assertEqual(compare_names('دکتر علی رضائی', owners), 'match')

    def test_compare_names_joint_owners_prefers_match_over_near_or_mismatch(self) -> None:
        owners = [
            {'first_name': 'حسین', 'last_name': 'رضایی'},
            {'first_name': 'علی', 'last_name': 'رضایی'},
        ]
        self.assertEqual(compare_names('علی رضایی', owners), 'match')

    def test_compare_names_near_mismatch_and_unknown(self) -> None:
        owners = [{'first_name': 'محمد', 'last_name': 'احمدی'}]
        self.assertEqual(compare_names('سارا احمدی', owners), 'near')
        self.assertEqual(compare_names('محمد احمدی تهرانی', owners), 'near')
        self.assertEqual(compare_names('پیمان حسینی', owners), 'mismatch')

        self.assertEqual(compare_names('', owners), 'unknown')
        self.assertEqual(compare_names('   ', owners), 'unknown')
        self.assertEqual(compare_names('شرکت نمونه', []), 'unknown')
        self.assertEqual(compare_names('شرکت نمونه', [{'first_name': '', 'last_name': '  '}]), 'unknown')
