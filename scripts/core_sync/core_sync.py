#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
One-way core sync: comanager -> enerhub (CLAUDE.md hard rule 6).

Reads config/core-sync.json (source repository, the source commit this repository was last synced to, the
core paths, the paths removed here on purpose and the "difference from core" list) and brings the core
changes made in comanager between that commit and a newer one.

    python scripts/core_sync/core_sync.py status [--to COMMIT]     what would change; touches nothing
    python scripts/core_sync/core_sync.py apply  [--to COMMIT]     apply to the working tree; never commits
    ... [--merged PATH]    a "difference from core" file that changed in comanager and was already merged here by
                           hand; it is left untouched and no longer stops the run (repeatable)

Safety (nothing is ever overwritten blindly):
  * a changed file that is on the "difference from core" list stops the whole run before anything is written,
    until it is merged here by hand and named with --merged;
  * a changed file whose content here is not exactly the source content at the last synced commit
    (an unrecorded local change) stops the run too;
  * a changed file with uncommitted changes here stops the run;
  * files removed here on purpose are skipped and reported;
  * files added in comanager are copied and listed, so they can be reviewed (a new file may depend on a
    module that does not exist here).
After a successful apply the script updates source_commit in config/core-sync.json. Review, test and commit.
"""

import argparse
import fnmatch
import json
import pathlib
import subprocess
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
CONFIG_FILE = REPO_ROOT / 'config' / 'core-sync.json'

try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass


def git(repo, *args, binary=False, check=True):
    proc = subprocess.run(['git', '-c', 'core.quotepath=false', '-C', str(repo), *args], capture_output=True)
    if check and proc.returncode != 0:
        raise SystemExit(f"git {' '.join(args)} failed in {repo}:\n{proc.stderr.decode('utf-8', 'replace')}")
    return proc.stdout if binary else proc.stdout.decode('utf-8', 'replace')


def normalize(data: bytes) -> bytes:
    """Line endings differ between a checkout and a blob (autocrlf); compare content without them."""
    return data.replace(b'\r\n', b'\n')


def matches(path: str, patterns) -> bool:
    for pattern in patterns:
        pattern = pattern.rstrip('/')
        if path == pattern or path.startswith(pattern + '/') or fnmatch.fnmatchcase(path, pattern):
            return True
    return False


def load_config():
    config = json.loads(CONFIG_FILE.read_text(encoding='utf-8'))
    for key in ('source_repo', 'source_commit', 'core_paths', 'removed_here', 'differences'):
        if key not in config:
            raise SystemExit(f'config/core-sync.json has no "{key}"')
    return config


def blob(repo, commit, path):
    proc = subprocess.run(['git', '-C', str(repo), 'show', f'{commit}:{path}'], capture_output=True)
    return proc.stdout if proc.returncode == 0 else None


def plan(config, target, merged=()):
    source = pathlib.Path(config['source_repo'])
    base = config['source_commit']
    raw = git(source, 'diff', '--name-status', '--no-renames', base, target, '--', *config['core_paths'])
    difference_paths = [d['path'] for d in config['differences']]

    actions, skipped, conflicts, hand_merged = [], [], [], []
    for line in raw.splitlines():
        if not line.strip():
            continue
        status, path = line.split('\t', 1)
        if matches(path, config['removed_here']):
            skipped.append((status, path))
            continue
        if matches(path, difference_paths):
            if path in merged:
                hand_merged.append((status, path))
                continue
            conflicts.append((path, 'is on the "difference from core" list; merge it by hand'))
            continue
        local = REPO_ROOT / path
        if git(REPO_ROOT, 'status', '--porcelain', '--', path).strip():
            conflicts.append((path, 'has uncommitted changes here'))
            continue
        old = blob(source, base, path)
        if status == 'A':
            if local.exists():
                conflicts.append((path, 'was added in comanager but already exists here'))
                continue
        else:
            if not local.exists():
                conflicts.append((path, 'changed in comanager but is missing here and is not listed in removed_here'))
                continue
            if old is None or normalize(local.read_bytes()) != normalize(old):
                conflicts.append((path, 'differs here from the source at the last synced commit (unrecorded local change)'))
                continue
        actions.append((status, path))
    unused = sorted(set(merged) - {path for _status, path in hand_merged})
    if unused:
        raise SystemExit('--merged names a path that is not a changed "difference from core" file: ' + ', '.join(unused))
    return actions, skipped, conflicts, hand_merged


def report(actions, skipped, conflicts, hand_merged, base, target):
    print(f'core sync: {base[:8]} -> {target[:8]}')
    print(f'  to apply: {len(actions)}   skipped (removed here): {len(skipped)}   conflicts: {len(conflicts)}')
    for status, path in actions:
        print(f'  {status} {path}')
    if skipped:
        print('skipped because the path is removed here on purpose:')
        for status, path in skipped:
            print(f'  {status} {path}')
    if hand_merged:
        print('left untouched, merged here by hand (--merged):')
        for status, path in hand_merged:
            print(f'  {status} {path}')
    if conflicts:
        print('CONFLICTS (nothing is applied until these are resolved):')
        for path, why in conflicts:
            print(f'  {path}: {why}')
    added = [path for status, path in actions if status == 'A']
    if added:
        print('new files from comanager, review that none depends on a module missing here:')
        for path in added:
            print(f'  {path}')


def main():
    parser = argparse.ArgumentParser(description='One-way core sync from comanager.')
    parser.add_argument('command', choices=('status', 'apply'))
    parser.add_argument('--to', default='HEAD', help='target commit in the source repository (default: HEAD)')
    parser.add_argument('--merged', action='append', default=[], metavar='PATH',
                        help='a changed "difference from core" file already merged here by hand (repeatable)')
    args = parser.parse_args()

    config = load_config()
    source = pathlib.Path(config['source_repo'])
    if not (source / '.git').exists():
        raise SystemExit(f'source repository not found: {source}')
    base = git(source, 'rev-parse', config['source_commit']).strip()
    target = git(source, 'rev-parse', args.to).strip()
    if subprocess.run(['git', '-C', str(source), 'merge-base', '--is-ancestor', base, target]).returncode != 0:
        raise SystemExit(f'{target[:8]} does not descend from the last synced commit {base[:8]}')

    actions, skipped, conflicts, hand_merged = plan(config, target, [pathlib.PurePath(m).as_posix() for m in args.merged])
    report(actions, skipped, conflicts, hand_merged, base, target)
    if args.command == 'status':
        return 1 if conflicts else 0
    if conflicts:
        print('apply refused: resolve the conflicts first.')
        return 1

    for status, path in actions:
        local = REPO_ROOT / path
        if status == 'D':
            local.unlink()
            continue
        data = blob(source, target, path)
        if data is None:
            raise SystemExit(f'cannot read {path} at {target[:8]}')
        local.parent.mkdir(parents=True, exist_ok=True)
        local.write_bytes(data)

    config['source_commit'] = target
    CONFIG_FILE.write_text(json.dumps(config, ensure_ascii=False, indent=2) + '\n', encoding='utf-8', newline='\n')
    print(f'applied {len(actions)} file(s); source_commit is now {target[:8]}. Review, test and commit.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
