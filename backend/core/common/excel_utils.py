import contextvars
import csv
import datetime as _dt
import io
import zipfile
from decimal import Decimal

import openpyxl
from openpyxl.cell import WriteOnlyCell, Cell
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from django.utils import timezone
from rest_framework.exceptions import ValidationError

_current_export_params = contextvars.ContextVar('current_export_params', default=None)

# ─── استایل‌ها (هم‌رنگ پالت indigo/slate رابط کاربری) ───
HEADER_FILL = PatternFill('solid', fgColor='4F46E5')
HEADER_FONT = Font(bold=True, color='FFFFFF', size=11)
KEY_FONT = Font(italic=True, color='94A3B8', size=9)
TITLE_FONT = Font(bold=True, size=13, color='1E293B')
ZEBRA_FILL = PatternFill('solid', fgColor='F1F5F9')
THIN = Side(style='thin', color='CBD5E1')
HEADER_BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
CENTER = Alignment(horizontal='center', vertical='center')

# ─── استایل‌های استاندارد حسابداری و گزارش‌ها ───
_TITLE_FONT = dict(name='B Nazanin', size=11, bold=True, color='FFFFFF')
_KEY_FONT = dict(name='Segoe UI', size=8, italic=True, color='94A3B8')
_TITLE_FILL = '1E293B'
_KEY_FILL = '0F172A'
_BORDER_COLOR = 'E2E8F0'

NUMBER_FORMATS = {
    'number': '#,##0.###',
    'date': 'yyyy/mm/dd',
    'datetime': 'yyyy/mm/dd hh:mm',
}

COL_WIDTHS = {
    'boolean': 10,
    'number': 14,
    'date': 14,
    'datetime': 19,
    'choice': 16,
    'text': 25,
}

MAX_EXPORT_IDS = 5000
CHUNK_SIZE_EXCEL_ZIP = 100_000


def jalali_now_str():
    now = timezone.localtime()
    try:
        import jdatetime
        return jdatetime.datetime.fromgregorian(datetime=now).strftime('%Y/%m/%d %H:%M')
    except ImportError:
        return now.strftime('%Y-%m-%d %H:%M')


def sanitize_excel_cell(v):
    """
    OWASP Spreadsheet Formula Injection (CSV / Excel Formula Injection) Sanitization:
    اگر مقدار متنی با کاراکترهای محرک فرمول مانند =, +, -, @, \\t, \\r آغاز شود،
    یک کوتیشن تکی (') به ابتدای آن اضافه می‌شود تا اکسل آن را صرفاً رشته متنی در نظر بگیرد
    و از اجرای فرمول‌ها، ماکروها یا کدهای مخرب DDE جلوگیری شود.
    اعداد واقعی (int, float, Decimal) دستکاری نمی‌شوند.
    """
    if v is None:
        return v
    if isinstance(v, str):
        stripped = v.lstrip(' ')
        if stripped and stripped[0] in ('=', '+', '-', '@', '\t', '\r'):
            if not v.startswith("'"):
                return f"'{v}"
    return v


def sanitize_excel_row(row):
    """
    پاکسازی تمام مقادیر یک سطر از داده‌ها برای جلوگیری از آسیب‌پذیری Formula Injection
    """
    if not row:
        return row
    return [sanitize_excel_cell(cell) for cell in row]


def get_cell_value(v):
    if v is None:
        return ''
    if isinstance(v, bool):
        return 'بله' if v else 'خیر'
    if isinstance(v, (int, float, Decimal)):
        return v
    if isinstance(v, _dt.datetime):
        if timezone.is_aware(v):
            v = timezone.localtime(v).replace(tzinfo=None)
        return v
    if isinstance(v, _dt.date):
        return v
    if hasattr(v, 'isoformat'):
        return v.isoformat()
    return sanitize_excel_cell(str(v))


def styled_cell(ws, value, number_format=None, fill=None, is_write_only=False):
    """
    یاری‌رسان برای تولید سلول استایل‌دار.
    اگر ورک‌بوک write_only باشد، باید از WriteOnlyCell استفاده شود.
    """
    if is_write_only:
        c = WriteOnlyCell(ws, value=value)
    else:
        c = Cell(ws, value=value)

    if number_format and not isinstance(value, str):
        c.number_format = number_format
    if fill is not None:
        c.fill = fill
    return c


def apply_header_styles_to_row(row_cells, is_key_row=False):
    """
    اعمال استایل هدر (آبی/سفید) یا کلید (طوسی/ایتالیک) روی یک لیست از سلول‌ها.
    """
    for cell in row_cells:
        if is_key_row:
            cell.font = KEY_FONT
            cell.alignment = CENTER
        else:
            cell.font = HEADER_FONT
            cell.fill = HEADER_FILL
            cell.border = HEADER_BORDER
            cell.alignment = CENTER


def set_column_widths(ws, columns, is_write_only=False):
    """
    تنظیم عرض ستون‌ها بر اساس نوع فیلد
    """
    for i, c in enumerate(columns, start=1):
        col_type = c.get('type') if isinstance(c, dict) else 'text'
        ws.column_dimensions[get_column_letter(i)].width = (
            COL_WIDTHS.get(col_type, 25)
        )


def freeze_header_panes(ws, row=3, is_write_only=False):
    """
    فریز کردن پنل هدر.
    در حالت معمولی از ws.freeze_panes استفاده می‌شود.
    در حالت write_only از ws.sheet_view.pane.
    """
    try:
        if is_write_only:
            from openpyxl.worksheet.views import Pane
            ws.sheet_view.pane = Pane(
                topLeftCell=f'A{row}', ySplit=row - 1, state='frozen', activePane='bottomLeft',
            )
        else:
            ws.freeze_panes = f'A{row}'
    except Exception:
        pass


def find_data_start_and_mapping(ws, expected_keys, max_scan_rows=5):
    """
    اسکن چند سطر اول برای پیدا کردن هدر (انگلیسی یا فارسی) و استخراج ردیف شروع داده‌ها.
    برمی‌گرداند: (data_start_row_idx, col_mapping)
    col_mapping: دیکشنری {key: column_index_0_based}
    """
    key_set = {k['key'] for k in expected_keys}
    label_to_key = {k['label'].strip(): k['key'] for k in expected_keys if 'label' in k}

    rows = list(ws.iter_rows(min_row=1, max_row=max_scan_rows, values_only=True))

    best_row_idx = -1
    best_mapping = {}
    best_score = 0

    for idx, row in enumerate(rows):
        if not row:
            continue

        current_mapping = {}
        score = 0

        for col_idx, cell in enumerate(row):
            if not cell:
                continue
            val = str(cell).strip()

            if val in key_set:
                current_mapping[val] = col_idx
                score += 2
            elif val in label_to_key:
                current_mapping[label_to_key[val]] = col_idx
                score += 1

        if score > best_score:
            best_score = score
            best_mapping = current_mapping
            best_row_idx = idx

    if best_row_idx == -1:
        return (2, {})

    return (best_row_idx + 2, best_mapping)


def _sheet_name(name):
    """پاکسازی نام شیت اکسل از کاراکترهای غیرمجاز و محدودسازی به حداکثر ۳۱ کاراکتر."""
    for ch in '[]:*?/\\':
        name = str(name).replace(ch, ' ')
    return name[:31] or 'Sheet'


def write_standard_sheet(ws, columns, rows):
    """
    برگهٔ معمولی (نه write_only): سربرگ دو ردیفه، راست‌به‌چپ، فریز A3 و قالب عددی پول.
    columns: [(عنوان فارسی, کلید لاتین, نوع)] با نوع 'right' | 'num' | 'money' | هر چیز دیگر.
    تمام مقادیر متنی ردیف‌ها از طریق sanitize_excel_cell پاکسازی می‌شوند.
    """
    ws.views.sheetView[0].rightToLeft = True
    title_font = Font(**_TITLE_FONT)
    key_font = Font(**_KEY_FONT)
    title_fill = PatternFill(start_color=_TITLE_FILL, end_color=_TITLE_FILL, fill_type='solid')
    key_fill = PatternFill(start_color=_KEY_FILL, end_color=_KEY_FILL, fill_type='solid')
    thin = Side(style='thin', color=_BORDER_COLOR)
    thin_border = Border(left=thin, right=thin, top=thin, bottom=thin)
    data_font = Font(name='B Nazanin', size=10)
    data_font_num = Font(name='Segoe UI', size=10)

    ws.append([c[0] for c in columns])
    ws.append([c[1] for c in columns])
    for col_idx in range(1, len(columns) + 1):
        cell_fa = ws.cell(row=1, column=col_idx)
        cell_fa.font = title_font
        cell_fa.fill = title_fill
        cell_fa.alignment = Alignment(horizontal='center', vertical='center')
        cell_en = ws.cell(row=2, column=col_idx)
        cell_en.font = key_font
        cell_en.fill = key_fill
        cell_en.alignment = Alignment(horizontal='center', vertical='center')
    ws.row_dimensions[1].height = 26
    ws.row_dimensions[2].height = 16
    ws.freeze_panes = 'A3'

    for r_idx, row in enumerate(rows, start=3):
        ws.append([sanitize_excel_cell(v) for v in row])
        ws.row_dimensions[r_idx].height = 20
        for col_idx, col_def in enumerate(columns, start=1):
            kind = col_def[2] if len(col_def) > 2 else 'text'
            c = ws.cell(row=r_idx, column=col_idx)
            c.border = thin_border
            c.alignment = Alignment(horizontal='right' if kind == 'right' else 'center', vertical='center')
            c.font = data_font_num if kind in ('num', 'money') else data_font
            if kind == 'money':
                c.number_format = '#,##0'

    for col in ws.columns:
        max_len = max(len(str(cell.value or '')) for cell in col)
        col_letter = get_column_letter(col[0].column)
        ws.column_dimensions[col_letter].width = min(max(max_len + 4, 12), 60)


def write_standard_sheet_stream(ws, columns, rows):
    """
    قالب استاندارد برای برگهٔ write_only (فهرست‌های بزرگ یا چندبرگه‌ای):
    سبک‌ها روی WriteOnlyCell، فریز A3 و راست‌به‌چپ.
    تمام مقادیر متنی ردیف‌ها از طریق sanitize_excel_cell پاکسازی می‌شوند.
    """
    from openpyxl.worksheet.views import Pane

    ws.sheet_view.rightToLeft = True
    ws.sheet_view.pane = Pane(topLeftCell='A3', ySplit=2, state='frozen', activePane='bottomLeft')
    for idx, col_def in enumerate(columns, start=1):
        fa = col_def[0]
        key = col_def[1]
        ws.column_dimensions[get_column_letter(idx)].width = min(max(len(str(fa)), len(str(key))) + 8, 60)
    center = Alignment(horizontal='center', vertical='center')
    right = Alignment(horizontal='right', vertical='center')
    thin = Side(style='thin', color=_BORDER_COLOR)
    thin_border = Border(left=thin, right=thin, top=thin, bottom=thin)
    title_font, key_font = Font(**_TITLE_FONT), Font(**_KEY_FONT)
    title_fill = PatternFill(start_color=_TITLE_FILL, end_color=_TITLE_FILL, fill_type='solid')
    key_fill = PatternFill(start_color=_KEY_FILL, end_color=_KEY_FILL, fill_type='solid')
    data_font, data_font_num = Font(name='B Nazanin', size=10), Font(name='Segoe UI', size=10)

    def header(values, font, fill):
        out = []
        for v in values:
            c = WriteOnlyCell(ws, value=v)
            c.font, c.fill, c.alignment = font, fill, center
            out.append(c)
        return out

    ws.append(header([c[0] for c in columns], title_font, title_fill))
    ws.append(header([c[1] for c in columns], key_font, key_fill))
    for row in rows:
        out = []
        for value, col_def in zip(row, columns):
            kind = col_def[2] if len(col_def) > 2 else 'text'
            clean_val = sanitize_excel_cell(value)
            c = WriteOnlyCell(ws, value=clean_val)
            c.border = thin_border
            c.alignment = right if kind == 'right' else center
            c.font = data_font_num if kind in ('num', 'money') else data_font
            if kind == 'money':
                c.number_format = '#,##0'
            out.append(c)
        ws.append(out)


def build_report_workbook(title, sheets):
    """
    کتاب write_only با یک یا چند برگه: sheets = [(نام برگه, columns, rows)].
    عنوان و زمان شمسی در ویژگی‌های فایل قرار می‌گیرد. خروجی BytesIO.
    """
    wb = openpyxl.Workbook(write_only=True)
    stamp = jalali_now_str()
    wb.properties.title = title
    wb.properties.subject = title
    wb.properties.description = f'{title} — تهیه‌شده در {stamp}'
    for name, columns, rows in sheets:
        ws = wb.create_sheet(title=_sheet_name(name))
        write_standard_sheet_stream(ws, columns, rows)
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


class ExportScopeParams:
    """ساختار داده مشخصات دامنه و ستون‌های درخواستی خروجی اکسل یا CSV."""
    def __init__(self, data_scope='all', selected_ids=None, columns_scope='all', columns_list=None, include_lines=True, file_format='xlsx'):
        self.data_scope = data_scope  # 'all', 'filtered', 'selected'
        self.selected_ids = selected_ids or []
        self.columns_scope = columns_scope  # 'all', 'visible', 'custom'
        self.columns_list = columns_list or []
        self.include_lines = include_lines
        self.file_format = 'csv' if str(file_format).strip().lower() == 'csv' else 'xlsx'

    def to_dict(self):
        return {
            'data_scope': self.data_scope,
            'selected_ids': self.selected_ids,
            'columns_scope': self.columns_scope,
            'columns_list': self.columns_list,
            'include_lines': self.include_lines,
            'file_format': self.file_format,
        }


def _extract_param(request, *keys):
    """جستجو در request.data (در درخواست‌های POST) و سپس request.query_params / request.GET."""
    data = getattr(request, 'data', None)
    if not isinstance(data, dict):
        if getattr(request, 'POST', None):
            data = request.POST
        elif hasattr(request, 'body') and request.body:
            try:
                import json
                parsed = json.loads(request.body.decode('utf-8'))
                if isinstance(parsed, dict):
                    data = parsed
            except Exception:
                pass

    if isinstance(data, dict) or hasattr(data, 'get'):
        for k in keys:
            if hasattr(data, 'getlist'):
                val_list = data.getlist(k)
                if len(val_list) > 1:
                    return val_list
            val = data.get(k)
            if val is not None:
                return val

    query = getattr(request, 'query_params', None)
    if query is None:
        query = getattr(request, 'GET', None)
    if query is not None and hasattr(query, 'get'):
        for k in keys:
            if hasattr(query, 'getlist'):
                val_list = query.getlist(k)
                if len(val_list) > 1:
                    return val_list
            val = query.get(k)
            if val is not None:
                return val
    return None


def parse_export_params(request):
    """
    استخراج و اعتبارسنجی پارامترهای یکپارچه خروجی اکسل از GET یا POST:
    - data_scope: 'all' | 'filtered' | 'selected'
    - selected_ids (با نام مستعار ids): آرایه‌ای از شناسه‌های عددی (حداکثر ۵۰۰۰ مورد؛ در صورت نامعتبر بودن خطای ۴۰۰)
    - columns_scope: 'all' | 'visible' | 'custom' (all_db معادل all)
    - columns_list (با نام مستعار columns): کلیدهای ستون‌های انتخابی
    - include_lines (با نام مستعار lines): بولین، پیش‌فرض True (مگر '0' یا 'false')
    """
    raw_data_scope = _extract_param(request, 'data_scope')
    raw_ids = _extract_param(request, 'selected_ids', 'ids')
    raw_columns_scope = _extract_param(request, 'columns_scope')
    raw_columns = _extract_param(request, 'columns_list', 'columns')
    raw_lines = _extract_param(request, 'include_lines', 'lines')

    # ۱. شناسه‌های انتخاب‌شده (selected_ids / ids)
    selected_ids = []
    if raw_ids is not None:
        parts = []
        if isinstance(raw_ids, (list, tuple, set)):
            for item in raw_ids:
                if isinstance(item, str):
                    for sub in item.split(','):
                        if sub.strip():
                            parts.append(sub.strip())
                elif item is not None:
                    parts.append(str(item).strip())
        elif isinstance(raw_ids, str):
            parts = [p.strip() for p in raw_ids.split(',') if p.strip()]
        else:
            parts = [str(raw_ids).strip()]

        if not parts or len(parts) > MAX_EXPORT_IDS or not all(p.isdigit() for p in parts):
            raise ValidationError({'ids': f'فهرست ردیف‌های انتخاب‌شده درست نیست (حداکثر {MAX_EXPORT_IDS} ردیف عددی).'})
        selected_ids = sorted({int(p) for p in parts})

    # ۲. دامنه داده‌ها (data_scope)
    data_scope = str(raw_data_scope).strip().lower() if raw_data_scope else None
    if not data_scope:
        data_scope = 'selected' if (selected_ids and raw_data_scope is None and raw_ids is not None) else 'all'
    elif data_scope not in ('all', 'filtered', 'selected'):
        data_scope = 'all'

    if data_scope == 'selected' and not selected_ids:
        raise ValidationError({'ids': 'هیچ ردیفی برای خروجی انتخاب نشده است.'})

    # ۳. دامنه ستون‌ها (columns_scope)
    columns_scope = str(raw_columns_scope).strip().lower() if raw_columns_scope else None
    if columns_scope in ('all_db', 'all', None):
        columns_scope = 'all'
    elif columns_scope not in ('all', 'visible', 'custom'):
        columns_scope = 'all'

    # ۴. لیست ستون‌ها (columns_list / columns)
    columns_list = []
    if raw_columns is not None:
        if isinstance(raw_columns, (list, tuple, set)):
            columns_list = [str(c).strip() for c in raw_columns if str(c).strip()]
        elif isinstance(raw_columns, str):
            columns_list = [c.strip() for c in raw_columns.split(',') if c.strip()]
        if columns_list and raw_columns_scope is None:
            columns_scope = 'custom'

    # ۵. برگه ردیف‌ها (include_lines / lines)
    include_lines = True
    if raw_lines is not None:
        if isinstance(raw_lines, bool):
            include_lines = raw_lines
        elif str(raw_lines).strip().lower() in ('0', 'false', 'no', 'off'):
            include_lines = False

    # ۶. فرمت فایل (file_format / format / export_format)
    raw_file_format = _extract_param(request, 'file_format', 'format', 'export_format')
    file_format = 'csv' if str(raw_file_format).strip().lower() == 'csv' else 'xlsx'

    params = ExportScopeParams(
        data_scope=data_scope,
        selected_ids=selected_ids,
        columns_scope=columns_scope,
        columns_list=columns_list,
        include_lines=include_lines,
        file_format=file_format,
    )
    _current_export_params.set(params)
    if hasattr(request, '__dict__'):
        try:
            request._export_params = params
        except Exception:
            pass
    return params


def apply_export_scope(queryset, export_params):
    """
    اعمال دامنه خروجی روی یک queryset که از پیش دامنه‌بندی شده است.
    فقط و فقط با pk__in فیلتر می‌کند تا از خروج داده فراتر از دامنه کاربر پیشگیری شود.
    """
    if export_params.data_scope == 'selected' and export_params.selected_ids:
        return queryset.filter(pk__in=export_params.selected_ids)
    return queryset


def parse_and_apply_export_scope(request, queryset):
    """
    استخراج پارامترهای اکسل از درخواست و اعمال آن روی queryset.
    خروجی: (scoped_queryset, export_params)
    """
    params = parse_export_params(request)
    return apply_export_scope(queryset, params), params


def _clean_csv_filename(name):
    """پاکسازی نام فایل CSV یا شیت از کاراکترهای غیرمجاز."""
    for ch in '[]:*?/\\\'"':
        name = str(name).replace(ch, '_')
    return name.strip(' .') or 'export'


def _extract_column_header(col):
    """استخراج عنوان ستون به عنوان هدر CSV (عنوان فارسی در اولویت)."""
    if isinstance(col, dict):
        return str(col.get('label') or col.get('title') or col.get('key') or '')
    if isinstance(col, (list, tuple)):
        return str(col[0]) if len(col) > 0 else ''
    return str(col)


def _format_csv_cell(v):
    """تبدیل مقدار سلول به رشته استاندارد برای خروجی CSV با حفظ تمیزکاری Formula Injection."""
    if v is None:
        return ''
    if isinstance(v, bool):
        return 'بله' if v else 'خیر'
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        if v.is_integer():
            return str(int(v))
        return f'{v:.6f}'.rstrip('0').rstrip('.')
    if isinstance(v, Decimal):
        s = f'{v:f}'
        if '.' in s:
            s = s.rstrip('0').rstrip('.')
        return s
    if isinstance(v, _dt.datetime):
        if timezone.is_aware(v):
            v = timezone.localtime(v)
        try:
            import jdatetime
            return jdatetime.datetime.fromgregorian(datetime=v).strftime('%Y/%m/%d %H:%M:%S')
        except ImportError:
            return v.strftime('%Y-%m-%d %H:%M:%S')
    if isinstance(v, _dt.date):
        try:
            import jdatetime
            return jdatetime.date.fromgregorian(date=v).strftime('%Y/%m/%d')
        except ImportError:
            return v.strftime('%Y-%m-%d')
    return sanitize_excel_cell(str(v))


def _write_csv_content(columns, rows):
    """نوشتن هدر فارسی و ردیف‌های داده به فرمت CSV با انکودینگ utf-8-sig (BOM)."""
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([_extract_column_header(c) for c in columns])
    count = 0
    for r in rows:
        writer.writerow([_format_csv_cell(val) for val in r])
        count += 1
    return buf.getvalue().encode('utf-8-sig'), count


def export_to_csv_response(
    columns,
    rows_iterator,
    filename_base='export',
    total_count=None,
    chunk_size=CHUNK_SIZE_EXCEL_ZIP,
    sheet_title='Sheet1'
):
    """
    تولید پاسخ HTTP خروجی CSV استاندارد:
    - سربرگ یک‌ردیفه با عناوین فارسی ستون‌ها
    - ارقام بدون جداکننده هزارگان و تاریخ‌های شمسی
    - انکودینگ utf-8-sig (شامل BOM جهت نمایش بی‌نقص فارسی در اکسل)
    - اگر تعداد ردیف‌ها <= chunk_size باشد، فایل تک‌فایلی .csv
    - اگر تعداد ردیف‌ها > chunk_size باشد، فایل فشرده .zip حاوی بخش‌های چندگانه .csv
    """
    from django.http import HttpResponse

    clean_base = _clean_csv_filename(filename_base)

    if total_count is None and hasattr(rows_iterator, '__len__'):
        total_count = len(rows_iterator)

    # اگر تعداد مشخص و در محدوده یک فایل باشد:
    if total_count is not None and total_count <= chunk_size:
        csv_bytes, count = _write_csv_content(columns, rows_iterator)
        response = HttpResponse(csv_bytes, content_type='text/csv; charset=utf-8')
        response['Content-Disposition'] = f'attachment; filename="{clean_base}.csv"'
        response['X-Export-Type'] = 'single'
        response['X-Total-Records'] = str(count)
        return response

    # بررسی استریم ردیف‌ها برای تعیین اندازه
    first_chunk = []
    it = iter(rows_iterator)
    for _ in range(chunk_size + 1):
        try:
            first_chunk.append(next(it))
        except StopIteration:
            break

    if len(first_chunk) <= chunk_size:
        csv_bytes, count = _write_csv_content(columns, first_chunk)
        response = HttpResponse(csv_bytes, content_type='text/csv; charset=utf-8')
        response['Content-Disposition'] = f'attachment; filename="{clean_base}.csv"'
        response['X-Export-Type'] = 'single'
        response['X-Total-Records'] = str(count)
        return response

    # چندقسمتی ZIP
    zip_buffer = io.BytesIO()
    total_written = 0
    part_num = 1

    with zipfile.ZipFile(zip_buffer, 'w', zipfile.ZIP_DEFLATED) as zip_file:
        def _write_csv_part(part_index, part_rows):
            part_bytes, count = _write_csv_content(columns, part_rows)
            zip_file.writestr(f"{clean_base}_part_{part_index}.csv", part_bytes)
            return count

        total_written += _write_csv_part(part_num, first_chunk[:chunk_size])
        part_num += 1

        current_part_rows = [first_chunk[chunk_size]]
        for row in it:
            current_part_rows.append(row)
            if len(current_part_rows) >= chunk_size:
                total_written += _write_csv_part(part_num, current_part_rows)
                part_num += 1
                current_part_rows = []

        if current_part_rows:
            total_written += _write_csv_part(part_num, current_part_rows)

    zip_buffer.seek(0)
    response = HttpResponse(zip_buffer.getvalue(), content_type='application/zip')
    response['Content-Disposition'] = f'attachment; filename="{clean_base}.zip"'
    response['X-Export-Type'] = 'zip'
    response['X-Total-Records'] = str(total_written)
    return response


def export_sheets_to_csv_response(sheets, filename_base='export', chunk_size=CHUNK_SIZE_EXCEL_ZIP):
    """
    تولید خروجی چندبرگه‌ای CSV:
    - اگر ۱ برگه باشد و زیر chunk_size: فایل تک‌فایلی .csv
    - اگر چند برگه یا بیش از chunk_size باشد: فایل .zip حاوی هر برگه به صورت یک فایل .csv (به نام شیت)
    """
    from django.http import HttpResponse

    clean_base = _clean_csv_filename(filename_base)

    if not sheets:
        return HttpResponse(b'', content_type='text/csv; charset=utf-8')

    if len(sheets) == 1:
        name, cols, rows = sheets[0]
        return export_to_csv_response(
            columns=cols,
            rows_iterator=rows,
            filename_base=clean_base,
            chunk_size=chunk_size,
            sheet_title=name,
        )

    zip_buffer = io.BytesIO()
    total_written = 0

    with zipfile.ZipFile(zip_buffer, 'w', zipfile.ZIP_DEFLATED) as zip_file:
        for sheet_tuple in sheets:
            sheet_name = sheet_tuple[0]
            sheet_cols = sheet_tuple[1]
            sheet_rows = sheet_tuple[2]
            clean_sheet = _clean_csv_filename(sheet_name)

            all_rows = list(sheet_rows) if not isinstance(sheet_rows, list) else sheet_rows
            if len(all_rows) <= chunk_size:
                csv_bytes, count = _write_csv_content(sheet_cols, all_rows)
                zip_file.writestr(f"{clean_sheet}.csv", csv_bytes)
                total_written += count
            else:
                for idx in range(0, len(all_rows), chunk_size):
                    part_num = (idx // chunk_size) + 1
                    part_rows = all_rows[idx : idx + chunk_size]
                    csv_bytes, count = _write_csv_content(sheet_cols, part_rows)
                    zip_file.writestr(f"{clean_sheet}_part_{part_num}.csv", csv_bytes)
                    total_written += count

    zip_buffer.seek(0)
    response = HttpResponse(zip_buffer.getvalue(), content_type='application/zip')
    response['Content-Disposition'] = f'attachment; filename="{clean_base}.zip"'
    response['X-Export-Type'] = 'zip'
    response['X-Total-Records'] = str(total_written)
    return response


def export_sheets_response(
    sheets,
    filename_base='export',
    file_format=None,
    title='Report',
    chunk_size=CHUNK_SIZE_EXCEL_ZIP,
):
    """
    تولید پاسخ HTTP چندبرگه‌ای با پشتیبانی خودکار از هر دو فرمت xlsx و csv:
    - sheets: لیستی از توپل‌های (sheet_name, columns, rows)
    - در حالت csv: یک فایل فشرده zip حاوی یک csv به ازای هر شیت بازمی‌گرداند.
    - در حالت xlsx: یک فایل اکسل چندبرگه‌ای استاندارد بازمی‌گرداند.
    """
    from django.http import HttpResponse

    if file_format is None:
        active = _current_export_params.get()
        file_format = active.file_format if active else 'xlsx'
    else:
        file_format = 'csv' if str(file_format).strip().lower() == 'csv' else 'xlsx'

    clean_base = _clean_csv_filename(filename_base)

    if file_format == 'csv':
        return export_sheets_to_csv_response(sheets, filename_base=clean_base, chunk_size=chunk_size)

    # حالت XLSX چندبرگه‌ای
    wb = openpyxl.Workbook(write_only=True)
    stamp = jalali_now_str()
    wb.properties.title = title
    wb.properties.subject = title
    wb.properties.description = f'{title} — تهیه‌شده در {stamp}'

    total_records = 0
    for name, columns, rows in sheets:
        ws = wb.create_sheet(title=_sheet_name(name))
        row_list = list(rows) if not isinstance(rows, list) else rows
        total_records += len(row_list)
        write_standard_sheet_stream(ws, columns, row_list)

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)

    response = HttpResponse(
        buf.getvalue(),
        content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    )
    response['Content-Disposition'] = f'attachment; filename="{clean_base}.xlsx"'
    response['X-Export-Type'] = 'single'
    response['X-Total-Records'] = str(total_records)
    return response


def export_to_excel_or_zip_response(
    columns,
    rows_iterator,
    filename_base='export',
    total_count=None,
    chunk_size=CHUNK_SIZE_EXCEL_ZIP,
    sheet_title='Sheet1',
    file_format=None,
):
    """
    تولید پاسخ HTTP خروجی استاندارد با پشتیبانی خودکار از XLSX یا CSV:
    - اگر file_format مشخص نشده باشد، از پارامترهای دامنه درخواست جاری یا xlsx پیش‌فرض استفاده می‌شود.
    - در صورت انتخاب csv، خروجی به صورت فایل متنی .csv استاندارد (یا .zip در رکوردهای بالای ۱۰۰ هزار) بازگردانده می‌شود.
    - در صورت انتخاب xlsx، خروجی به صورت فایل .xlsx (یا .zip در رکوردهای بالای ۱۰۰ هزار) بازگردانده می‌شود.
    """
    from django.http import HttpResponse

    if file_format is None:
        active = _current_export_params.get()
        file_format = active.file_format if active else 'xlsx'
    else:
        file_format = 'csv' if str(file_format).strip().lower() == 'csv' else 'xlsx'

    if file_format == 'csv':
        return export_to_csv_response(
            columns=columns,
            rows_iterator=rows_iterator,
            filename_base=filename_base,
            total_count=total_count,
            chunk_size=chunk_size,
            sheet_title=sheet_title,
        )

    if total_count is None and hasattr(rows_iterator, '__len__'):
        total_count = len(rows_iterator)

    # اگر تعداد مشخص است و زیر سقف چانک است:
    if total_count is not None and total_count <= chunk_size:
        wb = openpyxl.Workbook(write_only=True)
        ws = wb.create_sheet(title=_sheet_name(sheet_title))
        write_standard_sheet_stream(ws, columns, rows_iterator)
        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)

        response = HttpResponse(
            buf.getvalue(),
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        )
        response['Content-Disposition'] = f'attachment; filename="{filename_base}.xlsx"'
        response['X-Export-Type'] = 'single'
        response['X-Total-Records'] = str(total_count)
        return response

    # اگر تعداد نامشخص بود یا بالاتر از چانک:
    first_chunk = []
    it = iter(rows_iterator)
    for _ in range(chunk_size + 1):
        try:
            first_chunk.append(next(it))
        except StopIteration:
            break

    if len(first_chunk) <= chunk_size:
        count = len(first_chunk)
        wb = openpyxl.Workbook(write_only=True)
        ws = wb.create_sheet(title=_sheet_name(sheet_title))
        write_standard_sheet_stream(ws, columns, first_chunk)
        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)

        response = HttpResponse(
            buf.getvalue(),
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        )
        response['Content-Disposition'] = f'attachment; filename="{filename_base}.xlsx"'
        response['X-Export-Type'] = 'single'
        response['X-Total-Records'] = str(count)
        return response

    # چندقسمتی ZIP
    zip_buffer = io.BytesIO()
    total_written = 0
    part_num = 1

    with zipfile.ZipFile(zip_buffer, 'w', zipfile.ZIP_DEFLATED) as zip_file:
        def _write_part(part_index, part_rows):
            part_wb = openpyxl.Workbook(write_only=True)
            part_ws = part_wb.create_sheet(title=f"Part_{part_index}")
            write_standard_sheet_stream(part_ws, columns, part_rows)
            part_buf = io.BytesIO()
            part_wb.save(part_buf)
            part_buf.seek(0)
            zip_file.writestr(f"{filename_base}_part_{part_index}.xlsx", part_buf.getvalue())
            part_buf.close()

        _write_part(part_num, first_chunk[:chunk_size])
        total_written += chunk_size
        part_num += 1

        current_part_rows = [first_chunk[chunk_size]]
        for row in it:
            current_part_rows.append(row)
            if len(current_part_rows) >= chunk_size:
                _write_part(part_num, current_part_rows)
                total_written += len(current_part_rows)
                part_num += 1
                current_part_rows = []

        if current_part_rows:
            _write_part(part_num, current_part_rows)
            total_written += len(current_part_rows)

    zip_buffer.seek(0)
    response = HttpResponse(zip_buffer.getvalue(), content_type='application/zip')
    response['Content-Disposition'] = f'attachment; filename="{filename_base}.zip"'
    response['X-Export-Type'] = 'zip'
    response['X-Total-Records'] = str(total_written)
    return response
