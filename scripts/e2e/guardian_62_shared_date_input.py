#!/usr/bin/env python
"""
ایجنت نگهبان ۶۲ — همهٔ ورودی‌های تاریخ از جزء مشترک app-date-input
(Guardian 62 — every date input uses the shared <app-date-input>)

جزء مشترک: frontend/src/app/shared/components/date-input/date-input.component.ts
(تقویم شمسی، تایپ دستی با ارقام فارسی و ۸ رقم، خروجی شمسی یا میلادی، جای تقویم، دکمهٔ پاک کردن).

  شمرده می‌شود (فایل‌های .html و .ts زیر frontend/src/app، بی *.spec.ts و بی خود جزء مشترک):
    هر تگ <ng-persian-datepicker، هر ورود NgPersianDatepickerModule،
    هر <input> با type="date" / "datetime-local" / "month" / "week"،
    و هر <input> متنی که تاریخ کامل دستی می‌گیرد: placeholder آن تاریخ کامل است (۱۴۰۵/۰۸/۰۱، 1405/8/1، 2026-08-15)
    یا مقدارش (ngModel، formControlName، [formControl]، [value]، id، name) نام تاریخ دارد (date، shamsi، jalali، birthday).
  ورودی ساعت (type="time")، عددی و ماه تنها (۱۴۰۵/۰۴) شمرده نمی‌شود.

گزینه‌ها:
  python scripts/e2e/guardian_62_shared_date_input.py              # بررسی
  python scripts/e2e/guardian_62_shared_date_input.py --self-test  # آزمون تشخیص روی نمونهٔ ساختگی
"""

import argparse
import pathlib
import re
import sys

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

ROOT = pathlib.Path(__file__).resolve().parents[2]
APP = ROOT / 'frontend' / 'src' / 'app'
SHARED = 'frontend/src/app/shared/components/date-input/date-input.component.ts'

INPUT_TAG = re.compile(r'<input\b(?:[^>"\']|"[^"]*"|\'[^\']*\')*>', re.S)
DATE_TYPE = re.compile(r'\btype\s*=\s*["\'](?:date|datetime-local|month|week)["\']', re.I)
PICKER_TAG = re.compile(r'<ng-persian-datepicker\b')
PICKER_MODULE = re.compile(r'\bNgPersianDatepickerModule\b')
NOT_TEXT = re.compile(
    r'\btype\s*=\s*["\'](?:checkbox|radio|hidden|file|time|range|color|number|search|password|email|url)["\']', re.I
)
BINDING = re.compile(
    r'(?:\[\(ngModel\)\]|\[ngModel\]|formControlName|\[formControl\]|\[value\]|\bid|\[id\]|\bname)\s*=\s*"([^"]*)"'
)
DATE_NAME = re.compile(r'date|shamsi|jalali|birth_?day', re.I)
_D = r'[0-9۰-۹]'
FULL_DATE_PLACEHOLDER = re.compile(
    r'placeholder\s*=\s*"[^"]*(?:' + _D + r'{4}/' + _D + r'{1,2}/' + _D + r'{1,2}|' + _D + r'{4}-' + _D + r'{2}-' + _D + r'{2})'
)

# استثنای آگاهانه: {مسیر: شمار دقیق}. افزایش یا فایل تازه شکست است؛ کاهش هم شکست است تا فهرست کهنه نماند.
ALLOWLIST: dict = {}


def scan_text(text):
    """فهرست (شمارهٔ خط، خلاصه) برای هر ورودی تاریخ بیرون از جزء مشترک."""
    hits = []
    for rx in (PICKER_TAG, PICKER_MODULE):
        for m in rx.finditer(text):
            line_end = text.find('\n', m.start())
            snippet = text[m.start(): line_end if line_end >= 0 else None]
            hits.append((text.count('\n', 0, m.start()) + 1, ' '.join(snippet.split())[:120]))
    for m in INPUT_TAG.finditer(text):
        tag = m.group(0)
        typed_date = not NOT_TEXT.search(tag) and (
            FULL_DATE_PLACEHOLDER.search(tag) or DATE_NAME.search(' '.join(BINDING.findall(tag)))
        )
        if DATE_TYPE.search(tag) or typed_date:
            hits.append((text.count('\n', 0, m.start()) + 1, ' '.join(tag.split())[:120]))
    return sorted(hits)


def scan_tree():
    problems = []
    found = {}
    for path in sorted(list(APP.rglob('*.html')) + list(APP.rglob('*.ts'))):
        if path.name.endswith('.spec.ts'):
            continue
        rel = path.relative_to(ROOT).as_posix()
        if rel == SHARED:
            continue
        hits = scan_text(path.read_text(encoding='utf-8'))
        if hits:
            found[rel] = [f'{rel}:{no}: {tag}' for no, tag in hits]
    for rel, entries in sorted(found.items()):
        if len(entries) != ALLOWLIST.get(rel, 0):
            problems.extend(entries)
    for rel, allowed in sorted(ALLOWLIST.items()):
        # فایل ماژولی که در این نصب نیست (مخزن تک‌ماژول) کهنه شمرده نمی‌شود
        if rel not in found and (ROOT / rel).exists():
            problems.append(f'{rel}: ردیف ALLOWLIST کهنه است ({allowed} در فهرست، ۰ در کد) — ردیف را بردارید')
    return problems


def self_test():
    sample = '\n'.join([
        '<ng-persian-datepicker [dateInitValue]="false">',                 # 1 hit
        '<input type="text" [formControl]="c">',                          # 2 no
        '</ng-persian-datepicker>',                                        # 3 no (closing tag)
        '<input class="x"',                                                # 4 hit (multi-line date input)
        '  type="date" [(ngModel)]="d">',
        '<input type="time" [(ngModel)]="t">',                            # 6 no
        "import { NgPersianDatepickerModule } from 'ng-persian-datepicker';",  # 7 hit
        '<app-date-input [formControl]="c"></app-date-input>',            # 8 no
        '<input type="datetime-local">',                                  # 9 hit
        '<input type="text" [(ngModel)]="startShamsi">',                  # 10 hit (name)
        '<input id="x" type="text" placeholder="۱۴۰۵/۰۸/۰۱ (اختیاری)">',   # 11 hit (placeholder)
        '<input type="text" [(ngModel)]="selectedYearMonth" placeholder="۱۴۰۵/۰۴">',  # 12 no (month only)
        '<input type="number" [(ngModel)]="expiryDays">',                 # 13 no
        '<input [ngModel]="cfg.x" (ngModelChange)="updateConfigField(1)">',  # 14 no (update is not a binding name)
        '<input id="ap-birth-date" type="text" [(ngModel)]="p.birth_date">',  # 15 hit
    ])
    got = [no for no, _ in scan_text(sample)]
    want = [1, 4, 7, 9, 10, 11, 15]
    if got != want:
        print(f'SELF-TEST FAIL: got {got}, want {want}')
        return 1
    print('SELF-TEST OK')
    return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    problems = scan_tree()
    if problems:
        print(f'نگهبان ۶۲: {len(problems)} ورودی تاریخ بیرون از جزء مشترک (جایگزین: <app-date-input>):')
        for p in problems:
            print('  - ' + p)
        return 1
    print('نگهبان ۶۲: همهٔ ورودی‌های تاریخ از app-date-input استفاده می‌کنند. ✅')
    return 0


if __name__ == '__main__':
    sys.exit(main())
