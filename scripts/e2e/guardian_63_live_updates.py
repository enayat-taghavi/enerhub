#!/usr/bin/env python
"""
ایجنت نگهبان ۶۳ — تغییر زنده در همهٔ صفحه‌ها (طرح Documents/Live_Updates، ۴.۴)
(Guardian 63 — every refresh button belongs to a live page; no live event to the global channel)

بندها:
  ۱. هر دکمهٔ `appAction="refresh"` که «تلاش دوباره» پس از خطا نیست باید ورودی `live` داشته باشد
     (صفحه زنده تازه می‌شود و دکمه فقط هنگام قطع اتصال دیده می‌شود)، یا قالبش در فهرست مجاز با دلیل باشد.
  ۲. کامپوننتی که دکمهٔ `live` دارد باید واقعاً زنده باشد: یکی از ابزارهای زنده را در ts خودش صدا بزند
     (watchLiveList، watchLiveDoc، applyLocalRowChanges، documentChanges$، notifications$، liveRefresh$،
     changed$ مخزن محلی، یا events$ سرویس زنده).
  ۳. هیچ رشتهٔ `global_notifications` در کد غیرآزمونی backend/modules (رویداد ماژول فقط به کانال شرکت)،
     مگر فایل در فهرست مجاز با دلیل.
  ۴. ورودی کهنهٔ فهرست مجاز (فایلی که دیگر آن مورد را ندارد) هم شکست است.
  ۵. zone.js در polyfills ساخت angular.json، نه import در main.ts (وگرنه تراکنش Dexie مخزن محلی می‌شکند).

فهرست مجاز: scripts/e2e/live_updates_allowlist.json
  {"refresh_buttons": {"<مسیر html نسبت به frontend/src/app>": "دلیل"},
   "global_group": {"<مسیر py نسبت به backend>": "دلیل"}}

اجرا:  python scripts/e2e/guardian_63_live_updates.py [--json]
"""

import argparse
import ast
import json
import pathlib
import re
import sys

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

ROOT = pathlib.Path(__file__).resolve().parents[2]
APP = ROOT / 'frontend' / 'src' / 'app'
BACKEND = ROOT / 'backend'
ALLOWLIST = ROOT / 'scripts' / 'e2e' / 'live_updates_allowlist.json'

BUTTON_RE = re.compile(r'<button\b[^>]*?appAction="refresh"[^>]*>', re.S)
CLICK_RE = re.compile(r'\(click\)="([^"]*)"')
LIVE_ATTR_RE = re.compile(r'(?:\s|^)(?:live|\[live\]="[^"]*")(?=[\s>/]|$)')
RETRY_LABELS = ('تلاش دوباره', 'تلاش مجدد')
LIVE_MARKERS = (
    'watchLiveList', 'watchLiveDoc', 'applyLocalRowChanges', 'documentChanges$', 'notifications$',
    'liveRefresh$', 'changed$', 'events$',
)


def _rel(path, base):
    return path.relative_to(base).as_posix()


def is_retry(tag):
    click = CLICK_RE.search(tag)
    handler = click.group(1) if click else ''
    return any(label in tag for label in RETRY_LABELS) or 'retry' in handler.lower()


def scan_frontend():
    """[(html rel, tag_line, handler, has_live)] for every non-retry refresh button."""
    out = []
    for html in sorted(APP.rglob('*.html')):
        if 'showcase' in html.parts:
            continue
        text = html.read_text(encoding='utf-8', errors='replace')
        for m in BUTTON_RE.finditer(text):
            tag = m.group(0)
            if is_retry(tag):
                continue
            click = CLICK_RE.search(tag)
            line = text.count('\n', 0, m.start()) + 1
            out.append((_rel(html, APP), line, click.group(1) if click else '', bool(LIVE_ATTR_RE.search(tag))))
    return out


def component_is_live(html_rel):
    ts = (APP / html_rel).with_suffix('.ts')
    if not ts.exists():
        alt = (APP / html_rel.replace('.component.html', '.component.ts'))
        ts = alt if alt.exists() else ts
    if not ts.exists():
        return False
    src = ts.read_text(encoding='utf-8', errors='replace')
    return any(marker in src for marker in LIVE_MARKERS)


def _docstring_nodes(tree):
    ids = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            body = getattr(node, 'body', [])
            if body and isinstance(body[0], ast.Expr) and isinstance(getattr(body[0], 'value', None), ast.Constant):
                ids.add(id(body[0].value))
    return ids


def scan_backend_global():
    """{py rel: [lines]} where the string 'global_notifications' is used as code in backend/modules."""
    hits = {}
    for py in sorted((BACKEND / 'modules').rglob('*.py')):
        rel = _rel(py, BACKEND)
        name = py.name
        if 'migrations' in py.parts or name.startswith('test') or 'tests' in py.parts or name == 'phase_guardian_approval.py':
            continue
        text = py.read_text(encoding='utf-8', errors='replace')
        if 'global_notifications' not in text:
            continue
        try:
            tree = ast.parse(text)
        except SyntaxError:
            continue
        docs = _docstring_nodes(tree)
        # `assert not any(group == 'global_notifications' …)` نگهبان خود کد است، نه ارسال
        for a in ast.walk(tree):
            if isinstance(a, ast.Assert):
                docs.update(id(n) for n in ast.walk(a) if isinstance(n, ast.Constant))
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and node.value == 'global_notifications' and id(node) not in docs:
                hits.setdefault(rel, []).append(node.lineno)
    return hits


def zone_polyfill_problems():
    """
    بند ۵: zone.js باید در polyfills ساخت angular.json باشد، نه import در main.ts. بی آن، ساخت async/await بومی
    می‌دهد، تراکنش Dexie زیر zone.js زود commit می‌شود (PrematureCommitError) و مخزن محلی هیچ تغییری را خبر نمی‌دهد.
    """
    problems = []
    cfg = json.loads((ROOT / 'frontend' / 'angular.json').read_text(encoding='utf-8'))
    for name, project in cfg.get('projects', {}).items():
        opts = project.get('architect', {}).get('build', {}).get('options', {})
        if 'zone.js' not in (opts.get('polyfills') or []):
            problems.append(f'angular.json: projects.{name}.architect.build.options.polyfills بی zone.js')
    main_ts = ROOT / 'frontend' / 'src' / 'main.ts'
    if re.search(r"^\s*import\s+['\"]zone\.js['\"]", main_ts.read_text(encoding='utf-8'), re.M):
        problems.append('frontend/src/main.ts: zone.js را import می‌کند (باید فقط در polyfills باشد)')
    return problems


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--json', action='store_true')
    args = ap.parse_args()

    allow = {'refresh_buttons': {}, 'global_group': {}}
    if ALLOWLIST.exists():
        allow.update(json.loads(ALLOWLIST.read_text(encoding='utf-8')))
    allowed_buttons = allow.get('refresh_buttons', {})
    allowed_global = allow.get('global_group', {})

    buttons = scan_frontend()
    not_live = [(f, l, h) for f, l, h, live in buttons if not live and f not in allowed_buttons]
    fake_live = sorted({f for f, _, _, live in buttons if live and not component_is_live(f)})
    files_with_plain = {f for f, _, _, live in buttons if not live}
    stale_buttons = sorted(f for f in allowed_buttons if f not in files_with_plain)

    global_hits = scan_backend_global()
    bad_global = {f: ls for f, ls in global_hits.items() if f not in allowed_global}
    stale_global = sorted(f for f in allowed_global if f not in global_hits)

    if args.json:
        print(json.dumps({'not_live': not_live, 'fake_live': fake_live, 'stale_buttons': stale_buttons,
                          'global': bad_global, 'stale_global': stale_global}, ensure_ascii=False, indent=1))

    print('=' * 74)
    print('🛡️ ایجنت نگهبان ۶۳: تغییر زنده در همهٔ صفحه‌ها')
    print('=' * 74)
    ok = True
    live_count = sum(1 for *_, live in buttons if live)
    if not_live:
        ok = False
        print(f'❌ بند ۱: دکمهٔ تازه‌سازی بی `live` در صفحهٔ نازنده ({len(not_live)}):')
        for f, l, h in not_live:
            print(f'     {f}:{l}  ({h})')
    else:
        print(f'✅ بند ۱: همهٔ {len(buttons)} دکمهٔ تازه‌سازی زنده‌اند ({live_count}) یا در فهرست مجازند.')
    if fake_live:
        ok = False
        print(f'❌ بند ۲: دکمهٔ `live` در کامپوننتی که به هیچ رویداد زنده‌ای گوش نمی‌دهد ({len(fake_live)}): {fake_live}')
    else:
        print('✅ بند ۲: هر کامپوننت دارای دکمهٔ `live` واقعاً زنده است.')
    if bad_global:
        ok = False
        print(f'❌ بند ۳: کانال سراسری در کد ماژول‌ها ({len(bad_global)}): {bad_global}')
    else:
        print('✅ بند ۳: رویدادهای ماژول‌ها به کانال سراسری نمی‌روند (جز فهرست مجاز).')
    if stale_buttons or stale_global:
        ok = False
        print(f'❌ بند ۴: ورودی کهنهٔ فهرست مجاز: {stale_buttons + stale_global}')
    else:
        print('✅ بند ۴: فهرست مجاز کهنه نیست.')
    zone_problems = zone_polyfill_problems()
    if zone_problems:
        ok = False
        print(f'❌ بند ۵: zone.js در جای درست نیست (تراکنش‌های مخزن محلی می‌شکنند): {zone_problems}')
    else:
        print('✅ بند ۵: zone.js در polyfills ساخت است (async/await برای zone و Dexie پایین‌آورده می‌شود).')
    print('=' * 74)
    print('✨ نگهبان ۶۳ تایید شد (PASS)' if ok else '❌ نگهبان ۶۳ شکست خورد')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
