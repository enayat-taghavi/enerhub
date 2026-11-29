#!/usr/bin/env python
"""
ایجنت نگهبان ۶۴ — جدول بانک‌های صفحه همان جدول سرور است
(Guardian 64 — frontend bank table matches backend/core/common/banking.py)

فایل frontend/src/app/core/utils/bank-table.generated.ts را scripts/gen_bank_table.py
از common.banking (بانک‌ها، پیش‌شماره‌ها، متن‌های ناسازگاری) و bank_checks_cases.json می‌سازد.
این نگهبان همان را در حافظه می‌سازد و اگر فایل ثبت‌شده فرق داشت شکست می‌خورد؛
و جدول دستی دوم بانک‌ها (binCodes: [...] بیرون از فایل ساخته‌شده) را هم شکست می‌داند.

  python scripts/e2e/guardian_64_bank_table_sync.py
"""

import importlib.util
import pathlib
import re
import sys

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

ROOT = pathlib.Path(__file__).resolve().parents[2]
GEN = ROOT / 'scripts' / 'gen_bank_table.py'
APP = ROOT / 'frontend' / 'src' / 'app'
HAND_TABLE = re.compile(r"\bbinCodes\s*:\s*\[\s*['\"]\d{6}")


def _load_generator():
    spec = importlib.util.spec_from_file_location('gen_bank_table', GEN)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main() -> int:
    gen = _load_generator()
    failures = []
    expected = gen.render()
    current = gen.OUTPUT.read_text(encoding='utf-8').replace('\r\n', '\n') if gen.OUTPUT.exists() else None
    if current is None:
        failures.append(f'{gen.OUTPUT_REL} نیست؛ python scripts/gen_bank_table.py را اجرا کنید.')
    elif current != expected:
        failures.append(f'{gen.OUTPUT_REL} با banking.py همسان نیست؛ python scripts/gen_bank_table.py را اجرا کنید.')

    for path in APP.rglob('*.ts'):
        if path == gen.OUTPUT or path.name.endswith('.spec.ts'):
            continue
        text = path.read_text(encoding='utf-8', errors='replace')
        if HAND_TABLE.search(text):
            failures.append(f'{path.relative_to(ROOT).as_posix()}: جدول دستی بانک (binCodes)؛ از bank-table.generated.ts بخوانید.')

    if failures:
        print('❌ نگهبان ۶۴: جدول بانک صفحه با سرور یکی نیست')
        for f in failures:
            print('  -', f)
        return 1
    print('✅ نگهبان ۶۴: جدول بانک صفحه همان banking.py سرور است.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
