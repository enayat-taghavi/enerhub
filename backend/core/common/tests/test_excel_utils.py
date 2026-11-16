"""
تست‌های واحد برای ابزار یکپارچه خروجی اکسل هسته مشترک (common.excel_utils)
شامل: پاکسازی Formula Injection، هدر دو سطری، فریز A3، تایپ ستون‌ها، فیلتر دامنه با pk__in، و تقسیم ZIP
"""
import io
import zipfile
from decimal import Decimal
from unittest.mock import MagicMock

import openpyxl
from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, TestCase
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIRequestFactory

from common.excel_utils import (
    CHUNK_SIZE_EXCEL_ZIP,
    MAX_EXPORT_IDS,
    ExportScopeParams,
    apply_export_scope,
    build_report_workbook,
    export_sheets_response,
    export_sheets_to_csv_response,
    export_to_csv_response,
    export_to_excel_or_zip_response,
    parse_and_apply_export_scope,
    parse_export_params,
    sanitize_excel_cell,
    sanitize_excel_row,
    write_standard_sheet,
    write_standard_sheet_stream,
)

User = get_user_model()


class ExcelFormulaSanitizationTests(SimpleTestCase):
    """تست‌های پاکسازی آسیب‌پذیری Spreadsheet Formula Injection بر روی تایپ‌های مختلف."""

    def test_formula_injection_triggers_sanitized(self):
        # کاراکترهای محرک فرمول: =, +, -, @, \t, \r
        self.assertEqual(sanitize_excel_cell("=SUM(A1:A10)"), "'=SUM(A1:A10)")
        self.assertEqual(sanitize_excel_cell("+12345"), "'+12345")
        self.assertEqual(sanitize_excel_cell("-cmd|' /C calc'!A0"), "'-cmd|' /C calc'!A0")
        self.assertEqual(sanitize_excel_cell("@SUM(1,2)"), "'@SUM(1,2)")
        self.assertEqual(sanitize_excel_cell("\tleading_tab"), "'\tleading_tab")
        self.assertEqual(sanitize_excel_cell("\rleading_cr"), "'\rleading_cr")

    def test_safe_values_not_corrupted(self):
        # اعداد، متون عادی، و مقادیر تهی نباید دچار کوتیشن شوند
        self.assertEqual(sanitize_excel_cell(100), 100)
        self.assertEqual(sanitize_excel_cell(-500), -500)
        self.assertEqual(sanitize_excel_cell(Decimal('123.45')), Decimal('123.45'))
        self.assertEqual(sanitize_excel_cell("کالای انبار"), "کالای انبار")
        self.assertEqual(sanitize_excel_cell("Normal text"), "Normal text")
        self.assertEqual(sanitize_excel_cell(None), None)
        self.assertEqual(sanitize_excel_cell(""), "")
        # اگر از قبل کوتیشن دارد، کوتیشن دوبل نمی‌شود
        self.assertEqual(sanitize_excel_cell("'Already"), "'Already")

    def test_sanitize_excel_row(self):
        row = ["=1+1", 100, "متن عادی", "-DDE"]
        self.assertEqual(sanitize_excel_row(row), ["'=1+1", 100, "متن عادی", "'-DDE"])


class StandardSheetWriterTests(SimpleTestCase):
    """تست‌های ساختار برگه استاندارد: هدر دو سطری، فریز A3، ستون‌های تایپ‌شده و راست‌به‌چپ."""

    def test_write_standard_sheet_structure_and_formula_protection(self):
        wb = openpyxl.Workbook()
        ws = wb.active
        columns = [
            ('شناسه کالا', 'item_code', 'text'),
            ('شرح کالا', 'description', 'right'),
            ('تعداد', 'quantity', 'num'),
            ('مبلغ (ریال)', 'amount', 'money'),
        ]
        rows = [
            ['=MALICIOUS_FORMULA', 'لوله پلی‌اتیلن', 10, Decimal('2500000')],
            ['ITM-002', '+989123456789', 5, 50000],
        ]

        write_standard_sheet(ws, columns, rows)

        # ۱. فریز A3
        self.assertEqual(ws.freeze_panes, 'A3')
        # ۲. راست‌به‌چپ
        self.assertTrue(ws.views.sheetView[0].rightToLeft)
        # ۳. هدر ردیف ۱ (فارسی)
        r1 = [ws.cell(row=1, column=c).value for c in range(1, len(columns) + 1)]
        self.assertEqual(r1, ['شناسه کالا', 'شرح کالا', 'تعداد', 'مبلغ (ریال)'])
        # ۴. هدر ردیف ۲ (کلیدهای لاتین)
        r2 = [ws.cell(row=2, column=c).value for c in range(1, len(columns) + 1)]
        self.assertEqual(r2, ['item_code', 'description', 'quantity', 'amount'])
        # ۵. پاکسازی فرمول در ردیف داده
        val_malicious = ws.cell(row=3, column=1).value
        self.assertTrue(val_malicious.startswith("'"), f"Formula cell must start with quote: {val_malicious}")
        self.assertEqual(val_malicious, "'=MALICIOUS_FORMULA")
        val_plus = ws.cell(row=4, column=2).value
        self.assertTrue(val_plus.startswith("'"), f"Phone starting with + must be sanitized: {val_plus}")
        # ۶. فرمت پول در ستون ۴
        cell_money = ws.cell(row=3, column=4)
        self.assertEqual(cell_money.number_format, '#,##0')

    def test_write_standard_sheet_stream_and_report_workbook(self):
        title = "گزارش آزمایشی"
        columns = [('کد', 'code', 'num'), ('فرمول', 'formula', 'text')]
        rows = [[1, '=SUM(B1:B2)'], [2, '@NA()']]

        buf = build_report_workbook(title, [("برگه اول", columns, rows)])
        self.assertIsInstance(buf, io.BytesIO)

        # بازخوانی با openpyxl
        wb = openpyxl.load_workbook(buf)
        self.assertIn("برگه اول", wb.sheetnames)
        ws = wb["برگه اول"]
        self.assertEqual(ws.cell(row=1, column=1).value, 'کد')
        self.assertEqual(ws.cell(row=2, column=2).value, 'formula')
        # بررسی سلول فرمول در حالت stream
        val = ws.cell(row=3, column=2).value
        self.assertTrue(val.startswith("'"), f"Streamed formula must be sanitized: {val}")


class ExportParamsAndScopeTests(SimpleTestCase):
    """تست‌های هلپر استخراج پارامترها و اعتبارسنجی محدودیت‌ها."""

    def setUp(self):
        self.factory = APIRequestFactory()

    def test_defaults(self):
        req = self.factory.get('/export/')
        params = parse_export_params(req)
        self.assertEqual(params.data_scope, 'all')
        self.assertEqual(params.selected_ids, [])
        self.assertEqual(params.columns_scope, 'all')
        self.assertEqual(params.columns_list, [])
        self.assertTrue(params.include_lines)

    def test_get_params_with_payment_order_aliases(self):
        req = self.factory.get('/export/?ids=10,20,30&columns=col1,col2&lines=0')
        params = parse_export_params(req)
        self.assertEqual(params.data_scope, 'selected')
        self.assertEqual(params.selected_ids, [10, 20, 30])
        self.assertEqual(params.columns_scope, 'custom')
        self.assertEqual(params.columns_list, ['col1', 'col2'])
        self.assertFalse(params.include_lines)

    def test_post_body_with_standard_names(self):
        body = {
            'data_scope': 'selected',
            'selected_ids': [100, 200],
            'columns_scope': 'visible',
            'columns_list': ['a', 'b'],
            'include_lines': False,
        }
        req = self.factory.post('/export/', body, format='json')
        params = parse_export_params(req)
        self.assertEqual(params.data_scope, 'selected')
        self.assertEqual(params.selected_ids, [100, 200])
        self.assertEqual(params.columns_scope, 'visible')
        self.assertEqual(params.columns_list, ['a', 'b'])
        self.assertFalse(params.include_lines)

    def test_validation_non_numeric_ids_raises_400(self):
        req = self.factory.get('/export/?ids=1,bad_id,3')
        with self.assertRaises(ValidationError) as ctx:
            parse_export_params(req)
        self.assertIn('ids', ctx.exception.detail)

    def test_validation_exceeding_max_ids_raises_400(self):
        too_many = ','.join(str(i) for i in range(MAX_EXPORT_IDS + 1))
        req = self.factory.get(f'/export/?ids={too_many}')
        with self.assertRaises(ValidationError) as ctx:
            parse_export_params(req)
        self.assertIn('ids', ctx.exception.detail)

    def test_validation_selected_scope_with_empty_ids_raises_400(self):
        req = self.factory.post('/export/', {'data_scope': 'selected', 'selected_ids': []}, format='json')
        with self.assertRaises(ValidationError):
            parse_export_params(req)


class ExportScopeDatabaseIsolationTests(TestCase):
    """تست اعتبارسنجی عدم دسترسی به داده خارج از دامنه کاربر توسط selected_ids."""

    def test_selected_cannot_access_rows_outside_scoped_queryset(self):
        # ایجاد دو کاربر تستی در دیتابیس
        u1 = User.objects.create_user(username='u_scope_1', password='x')
        u2 = User.objects.create_user(username='u_scope_2', password='x')
        foreign_u = User.objects.create_user(username='u_foreign', password='x')

        # فرض کنیم کوئری کاربر فقط شامل u1 و u2 است
        scoped_qs = User.objects.filter(username__in=['u_scope_1', 'u_scope_2'])

        # پارامتر شامل شناسه معتبر و شناسه کاربری خارج از دامنه است
        params = ExportScopeParams(data_scope='selected', selected_ids=[u1.id, foreign_u.id])

        result_qs = apply_export_scope(scoped_qs, params)
        returned_ids = list(result_qs.values_list('id', flat=True))

        # شناسه foreign_u نباید به هیچ وجه در خروجی باشد
        self.assertIn(u1.id, returned_ids)
        self.assertNotIn(foreign_u.id, returned_ids)
        self.assertEqual(returned_ids, [u1.id])


class ZipSplittingResponseTests(SimpleTestCase):
    """تست تقسیم خودکار فایل اکسل به ZIP برای رکوردهای بالای سقف چانک."""

    def test_single_file_under_threshold(self):
        columns = [('عنوان', 'title', 'text'), ('مقدار', 'val', 'num')]
        rows = [['ردیف ۱', 10], ['ردیف ۲', 20]]

        # با سقف پیش‌فرض یا سقف ۱۰
        response = export_to_excel_or_zip_response(
            columns=columns,
            rows_iterator=rows,
            filename_base='items_test',
            chunk_size=10,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        self.assertEqual(response['X-Export-Type'], 'single')
        self.assertIn('items_test.xlsx', response['Content-Disposition'])

        wb = openpyxl.load_workbook(io.BytesIO(response.content))
        self.assertEqual(len(wb.worksheets), 1)

    def test_multipart_zip_over_threshold(self):
        columns = [('کد', 'code', 'num'), ('عنوان', 'name', 'text')]
        # تولید ۲۵ ردیف با سقف چانک ۱۰ ردیف -> باید ۳ پارت در فایل zip تولید شود
        rows = [[i, f'نام {i}'] for i in range(1, 26)]

        response = export_to_excel_or_zip_response(
            columns=columns,
            rows_iterator=rows,
            filename_base='large_items',
            chunk_size=10,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'application/zip')
        self.assertEqual(response['X-Export-Type'], 'zip')
        self.assertEqual(response['X-Total-Records'], '25')
        self.assertIn('large_items.zip', response['Content-Disposition'])

        # اعتبارسنجی محتوای زیپ
        zip_buf = io.BytesIO(response.content)
        with zipfile.ZipFile(zip_buf, 'r') as zf:
            names = sorted(zf.namelist())
            self.assertEqual(names, ['large_items_part_1.xlsx', 'large_items_part_2.xlsx', 'large_items_part_3.xlsx'])

            # بازخوانی پارت اول
            wb1 = openpyxl.load_workbook(io.BytesIO(zf.read('large_items_part_1.xlsx')))
            ws1 = wb1.active
            self.assertEqual(ws1.cell(row=1, column=1).value, 'کد')
            self.assertEqual(ws1.cell(row=2, column=2).value, 'name')
            # پارت اول باید ۱۰ ردیف داده داشته باشد (سطرهای ۳ تا ۱۲)
            self.assertEqual(ws1.max_row, 12)


class CsvExportResponseTests(SimpleTestCase):
    """تست‌های جامع خروجی یکپارچه CSV: سربرگ فارسی، انکودینگ utf-8-sig با BOM، پاکسازی فرمول، تقسیم zip و برابری با اکسل."""

    def test_parse_export_params_file_format(self):
        factory = APIRequestFactory()

        # پیش‌فرض: xlsx
        req_default = factory.get('/api/test/')
        params = parse_export_params(req_default)
        self.assertEqual(params.file_format, 'xlsx')

        # با پارامتر file_format=csv
        req_csv = factory.get('/api/test/?file_format=csv')
        params_csv = parse_export_params(req_csv)
        self.assertEqual(params_csv.file_format, 'csv')

        # با نام مستعار format=csv
        req_format_csv = factory.get('/api/test/?format=csv')
        params_format_csv = parse_export_params(req_format_csv)
        self.assertEqual(params_format_csv.file_format, 'csv')

        # مقدار نامعتبر -> xlsx
        req_invalid = factory.get('/api/test/?file_format=pdf')
        params_invalid = parse_export_params(req_invalid)
        self.assertEqual(params_invalid.file_format, 'xlsx')

    def test_single_csv_under_threshold(self):
        columns = [('کد کالا', 'code', 'num'), ('نام کالا', 'name', 'text'), ('فرمول', 'formula', 'text')]
        rows = [
            [101, 'کالای تست الف', '=SUM(1,2)'],
            [102, 'کالای تست ب', '+123456'],
            [103, 'کالای تست ج', 'متن بدون فرمول'],
        ]

        # درخواست مستقیم با file_format='csv'
        response = export_to_excel_or_zip_response(
            columns=columns,
            rows_iterator=rows,
            filename_base='single_items',
            file_format='csv',
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'text/csv; charset=utf-8')
        self.assertEqual(response['X-Export-Type'], 'single')
        self.assertEqual(response['X-Total-Records'], '3')
        self.assertIn('single_items.csv', response['Content-Disposition'])

        # اعتبارسنجی حضور BOM در ابتدای بایت‌ها
        content_bytes = response.content
        self.assertTrue(content_bytes.startswith(b'\xef\xbb\xbf'), "خروجی CSV باید دارای UTF-8 BOM باشد.")

        # اعتبارسنجی محتوا پس از دیکود با utf-8-sig
        text = content_bytes.decode('utf-8-sig')
        lines = [line.strip() for line in text.strip().splitlines() if line.strip()]
        self.assertEqual(len(lines), 4)  # ۱ ردیف هدر فارسی + ۳ ردیف داده

        # ردیف ۱: فقط عناوین فارسی
        self.assertEqual(lines[0], 'کد کالا,نام کالا,فرمول')

        # سلول‌های فرمول باید پاکسازی شده باشند (دارای ' در ابتدا)
        self.assertIn("'=SUM(1,2)", lines[1])
        self.assertIn("'+123456", lines[2])
        self.assertIn("متن بدون فرمول", lines[3])

    def test_same_row_count_as_excel(self):
        columns = [('شناسه', 'id', 'num'), ('عنوان', 'title', 'text')]
        rows = [[i, f'عنوان ردیف {i}'] for i in range(1, 15)]

        resp_excel = export_to_excel_or_zip_response(columns=columns, rows_iterator=rows, file_format='xlsx')
        resp_csv = export_to_excel_or_zip_response(columns=columns, rows_iterator=rows, file_format='csv')

        # ردیف‌های اکسل: ۲ ردیف هدر + ۱۴ ردیف داده = ۱۶
        wb = openpyxl.load_workbook(io.BytesIO(resp_excel.content))
        ws = wb.active
        excel_data_rows = ws.max_row - 2
        self.assertEqual(excel_data_rows, 14)

        # ردیف‌های CSV: ۱ ردیف هدر + ۱۴ ردیف داده = ۱۵ سطر
        csv_text = resp_csv.content.decode('utf-8-sig')
        csv_lines = [l for l in csv_text.strip().splitlines() if l.strip()]
        csv_data_rows = len(csv_lines) - 1
        self.assertEqual(csv_data_rows, excel_data_rows)

    def test_multipart_csv_zip_over_threshold(self):
        columns = [('کد', 'code', 'num'), ('نام', 'name', 'text')]
        rows = [[i, f'نام {i}'] for i in range(1, 26)]

        response = export_to_excel_or_zip_response(
            columns=columns,
            rows_iterator=rows,
            filename_base='split_csv',
            chunk_size=10,
            file_format='csv',
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'application/zip')
        self.assertEqual(response['X-Export-Type'], 'zip')
        self.assertEqual(response['X-Total-Records'], '25')
        self.assertIn('split_csv.zip', response['Content-Disposition'])

        zip_buf = io.BytesIO(response.content)
        with zipfile.ZipFile(zip_buf, 'r') as zf:
            names = sorted(zf.namelist())
            self.assertEqual(names, ['split_csv_part_1.csv', 'split_csv_part_2.csv', 'split_csv_part_3.csv'])

            # بررسی پارت اول
            p1_bytes = zf.read('split_csv_part_1.csv')
            self.assertTrue(p1_bytes.startswith(b'\xef\xbb\xbf'))
            p1_lines = p1_bytes.decode('utf-8-sig').strip().splitlines()
            self.assertEqual(p1_lines[0], 'کد,نام')
            self.assertEqual(len(p1_lines), 11)  # ۱ هدر + ۱۰ ردیف

    def test_multi_sheet_csv_gives_zip(self):
        cols1 = [('شماره', 'no', 'num'), ('موضوع', 'subject', 'text')]
        rows1 = [[1, 'فاکتور اول'], [2, 'فاکتور دوم']]

        cols2 = [('ردیف', 'idx', 'num'), ('شرح قلم', 'item_desc', 'text')]
        rows2 = [[1, 'خرید لوازم'], [2, 'کرایه حمل']]

        sheets = [
            ('دستورهای پرداخت', cols1, rows1),
            ('ردیف‌ها', cols2, rows2),
        ]

        response = export_sheets_response(
            sheets=sheets,
            filename_base='payment_orders',
            file_format='csv',
            title='دستورهای پرداخت',
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'application/zip')
        self.assertIn('payment_orders.zip', response['Content-Disposition'])

        zip_buf = io.BytesIO(response.content)
        with zipfile.ZipFile(zip_buf, 'r') as zf:
            names = sorted(zf.namelist())
            self.assertEqual(names, ['دستورهای پرداخت.csv', 'ردیف‌ها.csv'])

            s1 = zf.read('دستورهای پرداخت.csv').decode('utf-8-sig').strip().splitlines()
            self.assertEqual(s1[0], 'شماره,موضوع')
            self.assertEqual(len(s1), 3)

            s2 = zf.read('ردیف‌ها.csv').decode('utf-8-sig').strip().splitlines()
            self.assertEqual(s2[0], 'ردیف,شرح قلم')
            self.assertEqual(len(s2), 3)

