#!/usr/bin/env python
"""
ایجنت نگهبان ۶۱ — همهٔ ورودی‌های مبلغ از جزء مشترک app-amount-input
(Guardian 61 — every money input uses the shared <app-amount-input>)

جزء مشترک: frontend/src/app/shared/components/amount-input/amount-input.component.ts
(کیبورد عددی موبایل، فقط رقم، ارقام فارسی/عربی، جداکننده هزارگان، معادل تومان، عدد امن، حالت جدول).

  شمرده می‌شود (فایل‌های .html و .ts زیر frontend/src/app، بی *.spec.ts و بی خود جزء مشترک):
    هر تگ <input> متنی/عددی که مقدارش (ngModel، formControlName، [formControl]، [value]، id، name) نام مبلغ دارد
    (amount، price، wage، salary، allowance، bonus، balance، capital، nominal، ceiling، threshold،
     advance_payment، unit_rate، service_rate، travel_cost، fee، cost) یا برچسب aria/placeholder آن «ریال»/«تومان» دارد.
  شمرده نمی‌شود: checkbox/radio/hidden/file/date/range، و ردیف‌های ALLOWLIST (غیرمبلغ با نام شبیه).

گزینه‌ها:
  python scripts/e2e/guardian_61_shared_amount_input.py              # بررسی
  python scripts/e2e/guardian_61_shared_amount_input.py --self-test  # آزمون تشخیص روی نمونهٔ ساختگی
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
SHARED = 'frontend/src/app/shared/components/amount-input/amount-input.component.ts'

INPUT_TAG = re.compile(r'<input\b(?:[^>"\']|"[^"]*"|\'[^\']*\')*>', re.S)
SKIP_TYPES = re.compile(r'\btype\s*=\s*"(?:checkbox|radio|hidden|file|date|range|color|search)"', re.I)
BINDING = re.compile(
    r'(?:\[\(ngModel\)\]|\[ngModel\]|formControlName|\[formControl\]|\[value\]|\bid|\[id\]|\bname)\s*=\s*"([^"]*)"'
)
MONEY_NAME = re.compile(
    r'amount|price|wage|salary|allowance|bonus|balance|capital|nominal|ceiling|threshold|'
    r'advance_payment|advancepayment|unit_rate|unitrate|service_rate|travel_cost|\bfee\b|_fee\b|\bcost\b|_cost\b',
    re.I,
)
MONEY_LABEL = re.compile(r'(?:aria-label|placeholder|title)\s*=\s*"[^"]*(?:ریال|تومان)', re.S)

# غیرمبلغ با نام شبیه: {مسیر: شمار دقیق}. افزایش یا فایل تازه شکست است؛ کاهش هم شکست است تا فهرست کهنه نماند.
ALLOWLIST = {
    # کد نوع ارز مالیاتی (currency_type، placeholder «84 (ریال ایران)»)، نه مبلغ
    'frontend/src/app/modules/accounting/components/personnel/base-settings/base-settings.html': 1,
    # countedBalanceStr = مقدار شمرده‌شدهٔ کالا (اعشاری، با دکمه‌های ±)، نه مبلغ
    'frontend/src/app/modules/warehouse/components/counter/counter-dashboard/counter-dashboard.html': 1,
}


def scan_text(text):
    """فهرست (شمارهٔ خط، خلاصهٔ تگ) برای هر ورودی مبلغ بیرون از جزء مشترک."""
    hits = []
    for m in INPUT_TAG.finditer(text):
        tag = m.group(0)
        if SKIP_TYPES.search(tag):
            continue
        names = ' '.join(BINDING.findall(tag))
        if MONEY_NAME.search(names) or MONEY_LABEL.search(tag):
            no = text.count('\n', 0, m.start()) + 1
            hits.append((no, ' '.join(tag.split())[:120]))
    return hits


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
        '<input type="number" [(ngModel)]="row.amount">',                       # 1 hit
        '<input type="text" id="co_registered_capital"',                         # 2 hit (multi-line)
        '  (input)="x($event)">',
        '<input type="number" [(ngModel)]="row.hours">',                         # 4 no
        '<input type="checkbox" [(ngModel)]="row.amount_ok">',                   # 5 no
        '<input type="number" aria-label="نرخ پایه (ریال)" [(ngModel)]="r">',  # 6 hit (label)
        '<app-amount-input [(ngModel)]="row.amount"></app-amount-input>',        # 7 no
        '<input [(ngModel)]="v.unit_rate" (keydown)="k($event, \'a>b\')">',      # 8 hit
        '<input type="number" [(ngModel)]="item.quantity">',                     # 9 no
    ])
    got = [no for no, _ in scan_text(sample)]
    want = [1, 2, 6, 8]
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
        print(f'نگهبان ۶۱: {len(problems)} ورودی مبلغ بیرون از جزء مشترک (جایگزین: <app-amount-input>):')
        for p in problems:
            print('  - ' + p)
        return 1
    print('نگهبان ۶۱: همهٔ ورودی‌های مبلغ از app-amount-input استفاده می‌کنند. ✅')
    return 0


if __name__ == '__main__':
    sys.exit(main())
