#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
آزمون خودکار run_tasks_agy_v2.py با agy ساختگی (fake_agy_v2.py) روی مخزن‌های git موقتی؛ مخزن اصلی دست نمی‌خورد.
تأیید می‌کند که تغییر خودکار مدل رخ نمی‌دهد و همیشه مدل انتخاب‌شده در چت مدیر به کار می‌رود.
اجرا:  python -X utf8 scripts/automation/tests/test_run_tasks_agy_v2.py [-v] [-k NAME]
"""

import http.server
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import run_tasks_agy_v2 as R  # noqa: E402

FAKE = HERE / "fake_agy_v2.cmd"
PY = sys.executable
PATCHED = {
    "STALL_TIMEOUT_SECONDS": 6,
    "RESUME_DELAY_SECONDS": 0,
    "LAUNCH_STAGGER_SECONDS": 0,
    "RAM_RESERVE_MB": 0,
    "RAM_PER_AGENT_MB": 0,
    "DEFAULT_QUOTA_WAIT_SECONDS": 0.15,
    "QUOTA_POLL_STEP_SECONDS": 0.02,
    "QUOTA_PROBE_INTERVAL_SECONDS": 0.04,
    "QUOTA_WAIT_MAX_SINGLE_SECONDS": 10 * 60,
    "DEFAULT_MAX_QUOTA_RETRIES": 10,
}
ISOLATED_ENV_KEYS = (
    "ANTIGRAVITY_APP_DATA_DIR",
    "ANTIGRAVITY_CONVERSATION_ID",
    "ANTIGRAVITY_LS_ADDRESS",
    "ANTIGRAVITY_CSRF_TOKEN",
)


def git(cwd: Path, *args) -> str:
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8",
                          check=True).stdout.strip()


def write(path: Path, text: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def py(code: str) -> str:
    return f'"{PY}" -c "{code}"'


def put(path: str, text: str) -> str:
    return py(f"import pathlib; p=pathlib.Path('{path}'); p.parent.mkdir(parents=True, exist_ok=True); "
              f"p.write_text('{text}')")


def commit(message: str, path: str) -> str:
    return f'git add {path} && git commit -qm "{message}"'


def exists_check(path: str) -> str:
    return py(f"import os,sys; sys.exit(0 if os.path.exists('{path}') else 1)")


def content_check(path: str, text: str) -> str:
    return py(f"import sys; sys.exit(0 if open('{path}').read().strip()=='{text}' else 1)")


def task(title: str, *, group="", scope="", model="", fallback="", verify=(), merged=(), run=(), fix=(),
         main=(), resume=(), quota_resume=(), first="", sleep=0, quota_models="", quota_turns=0) -> str:
    lines = [title, "", "<!-- runner"]
    if group:
        lines.append(f"parallel: {group}")
    if model:
        lines.append(f"model: {model}")
    if fallback:
        lines.append(f"fallback: {fallback}")
    if scope:
        lines.append(f'verify: "{PY}" scripts/automation/verify_tools.py scope --base {{base}} --allow {scope}')
    lines += [f"verify: {v}" for v in verify] + [f"verify-merged: {v}" for v in merged] + ["-->", ""]
    lines += [f"FAKE-RUN: {c}" for c in run] + [f"FAKE-FIX: {c}" for c in fix]
    lines += [f"FAKE-MAIN: {c}" for c in main] + [f"FAKE-ON-RESUME: {c}" for c in resume]
    lines += [f"FAKE-ON-QUOTA-RESUME: {c}" for c in quota_resume]
    if first:
        lines.append(f"FAKE-FIRST: {first}")
    if sleep:
        lines.append(f"FAKE-SLEEP: {sleep}")
    if quota_models:
        lines.append(f"FAKE-QUOTA-MODELS: {quota_models}")
    if quota_turns:
        lines.append(f"FAKE-QUOTA-TURNS: {quota_turns}")
    return "\n".join(lines) + "\n"


def _force_remove(func, path, _exc):
    os.chmod(path, stat.S_IWRITE)
    func(path)


class RunnerV2Case(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="agyrun2-"))
        self.repo, self.state, self.wt_root = self.tmp / "repo", self.tmp / "state", self.tmp / "wt"
        self.app_dir = self.tmp / "app_data"
        self.repo.mkdir()
        self.state.mkdir()
        self.app_dir.mkdir()
        git(self.repo, "init", "-q", "-b", "main")
        git(self.repo, "config", "user.email", "runner-test@example.invalid")
        git(self.repo, "config", "user.name", "runner test")
        git(self.repo, "config", "core.autocrlf", "false")
        write(self.repo / ".gitignore", "scratch/\nnode_modules/\nvenv/\n.env\n")
        write(self.repo / "a" / "x.txt", "one\n")
        write(self.repo / "b" / ".keep", "")
        write(self.repo / "notes.txt", "base\n")
        write(self.repo / "frontend" / ".keep", "")
        write(self.repo / "backend" / ".keep", "")
        write(self.repo / "tasks.md", "# Queue\n")
        tools = self.repo / "scripts" / "automation"
        tools.mkdir(parents=True)
        shutil.copy2(HERE.parent / "verify_tools.py", tools / "verify_tools.py")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-qm", "base")
        write(self.repo / "frontend" / "node_modules" / "marker.txt", "front deps\n")
        write(self.repo / "backend" / "venv" / "marker.txt", "backend venv\n")
        write(self.repo / "backend" / ".env", "SECRET=test\n")

        self.saved_env = {k: os.environ.get(k) for k in ISOLATED_ENV_KEYS}
        os.environ.update(
            FAKE_AGY_STATE=str(self.state),
            FAKE_AGY_PYTHON=PY,
            FAKE_AGY_MAIN=str(self.repo),
            ANTIGRAVITY_APP_DATA_DIR=str(self.app_dir),
            ANTIGRAVITY_CONVERSATION_ID="mgr-conv-1",
        )
        os.environ.pop("ANTIGRAVITY_LS_ADDRESS", None)
        os.environ.pop("ANTIGRAVITY_CSRF_TOKEN", None)
        os.environ.pop("FAKE_AGY_MODELS", None)
        self.write_manager_transcript("mgr-conv-1", [{"type": "PLANNER_RESPONSE", "model": "gemini-3.8-flash-high"}])

        self.saved = {k: getattr(R, k) for k in PATCHED}
        for k, v in PATCHED.items():
            setattr(R, k, v)
        self.out = io.StringIO()
        R._log_stream = self.out
        R._throttle = R.Throttle()
        R._quota = R.QuotaManager()
        R._stop_event.clear()

    def tearDown(self):
        for k, v in self.saved.items():
            setattr(R, k, v)
        for k, v in self.saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        if R._log_file:
            R._log_file.close()
            R._log_file = None
        R._log_stream = sys.stdout
        os.environ.pop("FAKE_AGY_MODELS", None)
        if os.environ.get("KEEP_TMP"):
            print(f"kept {self.tmp}")
            return
        for wt in self.wt_root.glob("*/*"):
            R.remove_links(wt)
        shutil.rmtree(self.tmp, onexc=_force_remove)

    # ------------------------------------------------------------ helpers

    def transcript_path(self, conv_id: str) -> Path:
        return self.app_dir / "brain" / conv_id / ".system_generated" / "logs" / "transcript.jsonl"

    def write_manager_transcript(self, conv_id: str, entries: list[dict]):
        p = self.transcript_path(conv_id)
        write(p, "\n".join(json.dumps(e, ensure_ascii=False) for e in entries) + "\n")

    def queue(self, *blocks: str, commit_tasks=True):
        write(self.repo / "tasks.md", "# Queue\n\n===\n" + "\n===\n".join(blocks))
        if commit_tasks:
            git(self.repo, "add", "tasks.md")
            git(self.repo, "commit", "-qm", "queue")

    def runq(self, *extra) -> int:
        return R.main([
            "--tasks", str(self.repo / "tasks.md"),
            "--project", str(self.repo),
            "--agy", str(FAKE),
            "--worktree-root", str(self.wt_root),
            "--task-delay", "0",
            *extra,
        ])

    def log(self) -> str:
        return self.out.getvalue()

    def turns(self) -> list[dict]:
        path = self.state / "turns.jsonl"
        return [json.loads(ln) for ln in path.read_text(encoding="utf-8").splitlines()] if path.exists() else []

    def tasks_text(self) -> str:
        return (self.repo / "tasks.md").read_text(encoding="utf-8")

    def history_text(self) -> str:
        return (self.repo / "tasks_history.md").read_text(encoding="utf-8")

    def status(self) -> dict:
        return json.loads((self.repo / "scratch" / "logs" / "runner" / "status.json").read_text(encoding="utf-8"))

    def assert_clean_shared_dirs(self):
        self.assertEqual((self.repo / "frontend" / "node_modules" / "marker.txt").read_text(), "front deps\n")
        self.assertEqual((self.repo / "backend" / "venv" / "marker.txt").read_text(), "backend venv\n")

    # ------------------------------------------------------------ unit (v1 + manager-model detection)

    def test_scope_parsing_and_overlap(self):
        t = R.Task("t", "t", verifies=['python scripts/automation/verify_tools.py scope --base {base} --allow '
                                       'frontend/src/app/a/* frontend/x.ts --min-files 1'])
        self.assertEqual(R.task_scope(t), ["frontend/src/app/a/*", "frontend/x.ts"])
        self.assertFalse(R.scopes_overlap(["front/a/*"], ["front/b/*"]))
        self.assertTrue(R.scopes_overlap(["front/a*"], ["front/ab/x.ts"]))
        self.assertTrue(R.scopes_overlap(["front/*"], ["front/b/c.ts"]))
        self.assertIn("no `verify", R.group_blocker([t, R.Task("u", "u")]))

    def test_throttle_lowers_and_recovers(self):
        th = R.Throttle()
        th.active = 4
        th.note("connection forcibly closed")
        self.assertEqual(th.limit(10), 10)
        th.note("RESOURCE_EXHAUSTED: quota exceeded")
        self.assertEqual(th.limit(10), 3)
        th.until = 0
        self.assertEqual(th.limit(10), 4)

    def test_heavy_commands_run_one_at_a_time(self):
        cmd = py("import time; time.sleep(1.5)") + " && echo ng build"
        logs = self.tmp / "logs"
        threads = [threading.Thread(target=R.run_command, args=(cmd, logs / f"h{i}.log", self.tmp)) for i in range(2)]
        started = time.time()
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertGreaterEqual(time.time() - started, 3.0)

    def test_leftover_link_keeps_worktree(self):
        R.configure(self.repo, self.wt_root)
        path, branch = self.wt_root / "run" / "task-01", "runner/run/task-01"
        self.assertEqual(R.create_worktree(path, branch, git(self.repo, "rev-parse", "HEAD")), "")
        self.assertTrue(R.is_link(path / "frontend" / "node_modules"))
        (path / "scratch").mkdir()
        R.make_link(self.repo / "b", path / "scratch" / "leftover")
        R.remove_worktree(path, branch)
        self.assertTrue(path.exists())
        self.assertTrue((self.repo / "b" / ".keep").exists())
        self.assert_clean_shared_dirs()
        subprocess.run(["cmd", "/c", "rmdir", str(path / "scratch" / "leftover")], check=True)
        R.remove_worktree(path, branch)
        self.assertFalse(path.exists())
        self.assertEqual(git(self.repo, "branch", "--list", "runner/*"), "")
        self.assert_clean_shared_dirs()

    def test_parse_retry_after_seconds(self):
        self.assertAlmostEqual(R.parse_retry_after_seconds("Please try again in 1h 30m."), 5400.0)
        self.assertAlmostEqual(R.parse_retry_after_seconds("retry after 45s"), 45.0)
        self.assertAlmostEqual(R.parse_retry_after_seconds("Retry-After: 12"), 12.0)
        self.assertAlmostEqual(R.parse_retry_after_seconds("Quota resets in 20m 5s"), 1205.0)
        ref = datetime(2026, 11, 26, 10, 0, 0, tzinfo=timezone.utc)
        target = (ref + timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ")
        self.assertAlmostEqual(R.parse_retry_after_seconds(f"resets at {target}", now_dt=ref), 600.0)
        self.assertIsNone(R.parse_retry_after_seconds("HTTP 429 RESOURCE_EXHAUSTED"))

    def test_detect_manager_model_from_transcript_planner_and_settings_change(self):
        label_map = {"gemini 3.8 flash (high)": "gemini-3.8-flash-high", "fake other": "fake-other"}
        self.write_manager_transcript("mgr-conv-1", [
            {"type": "PLANNER_RESPONSE", "model": "gemini-3.8-flash-high"},
            {
                "type": "USER_INPUT",
                "content": "<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from Gemini 3.8 Flash (High) to Fake Other. No need to comment.\n</USER_SETTINGS_CHANGE>",
            },
        ])
        slug, _ = R.detect_manager_model(label_map, ["gemini-3.8-flash-high", "fake-other"])
        self.assertEqual(slug, "fake-other")

        # Label with version dot (e.g. 3.8) is also parsed completely
        self.write_manager_transcript("mgr-conv-1", [
            {"type": "PLANNER_RESPONSE", "model": "fake-other"},
            {
                "type": "USER_INPUT",
                "content": "<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from Fake Other to Gemini 3.8 Flash (High). No need to comment.\n</USER_SETTINGS_CHANGE>",
            },
        ])
        slug2, _ = R.detect_manager_model(label_map, ["gemini-3.8-flash-high", "fake-other"])
        self.assertEqual(slug2, "gemini-3.8-flash-high")

    def test_detect_manager_model_from_state_and_local_ls(self):
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                if self.headers.get("x-codeium-csrf-token") != "tok123":
                    self.send_response(403)
                    self.end_headers()
                    return
                body = json.dumps({
                    "userStatus": {
                        "cascadeModelConfigData": {
                            "clientModelConfigs": [
                                {"modelId": "fake-other", "modelOrAlias": {"model": "MODEL_PLACEHOLDER_M999"}},
                            ]
                        }
                    }
                }).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_args):
                pass

        srv = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            os.environ["ANTIGRAVITY_LS_ADDRESS"] = f"127.0.0.1:{srv.server_port}"
            os.environ["ANTIGRAVITY_CSRF_TOKEN"] = "tok123"
            # Make antigravity_state.pbtxt strictly newer than transcript.jsonl
            time.sleep(0.05)
            write(self.app_dir / "antigravity_state.pbtxt", "last_selected_agent_model:  MODEL_PLACEHOLDER_M999\n")
            slug, src = R.detect_manager_model({}, ["gemini-3.8-flash-high", "fake-other"])
            self.assertEqual(slug, "fake-other")
            self.assertIn("antigravity_state", src)
        finally:
            srv.shutdown()
            srv.server_close()

    def test_manager_model_missing_stops_without_silent_fallback(self):
        os.environ.pop("ANTIGRAVITY_CONVERSATION_ID", None)
        shutil.rmtree(self.app_dir / "brain")
        self.queue(task("Should not run", run=[put("a/x.txt", "bad")]))
        self.assertEqual(self.runq(), 1)
        self.assertEqual(self.status()["state"], "stopped")
        self.assertIn("cannot detect manager chat model", self.status()["reason"])
        self.assertEqual(self.turns(), [])

    def test_quota_wait_interruptible_via_stop_event(self):
        qm = R.QuotaManager(base_wait_seconds=30.0, max_total_wait_seconds=60.0)
        qm.note_quota_error("m1", "quota exceeded")
        stop = threading.Event()
        threading.Timer(0.1, stop.set).start()
        t0 = time.time()
        ok, waited = qm.wait_until_ready("m1", stop_event=stop)
        self.assertFalse(ok)
        self.assertLess(time.time() - t0, 1.5)
        self.assertLess(waited, 1.5)

    # ------------------------------------------------------------ sequential + parallel (v1 parity)

    def test_sequential_task_runs_in_project(self):
        self.queue(task("Seq task", verify=[content_check("a/x.txt", "two")],
                        run=[put("a/x.txt", "two"), commit("seq: a", "a")]))
        self.assertEqual(self.runq(), 0, self.log())
        self.assertIn("[DONE] Seq task", self.tasks_text())
        self.assertEqual(Path(self.turns()[0]["cwd"]).resolve(), self.repo.resolve())
        self.assertEqual(self.turns()[0]["model"], "gemini-3.8-flash-high")
        self.assertFalse(self.wt_root.exists())

    def test_parallel_group_runs_concurrently_and_merges(self):
        write(self.repo / "notes.txt", "uncommitted user work\n")
        self.queue(
            task("Task A", group="g", scope="a/*", sleep=3,
                 verify=[exists_check("frontend/node_modules/marker.txt"),
                         exists_check("backend/venv/marker.txt"), exists_check("backend/.env")],
                 merged=[exists_check("b/y.txt")],
                 run=[put("a/x.txt", "A"), commit("task a", "a")]),
            task("Task B", group="g", scope="b/*", sleep=3,
                 run=[put("b/y.txt", "B"), commit("task b", "b")]),
            commit_tasks=False)
        self.assertEqual(self.runq(), 0, self.log())
        text = self.tasks_text()
        self.assertIn("[DONE] Task A", text)
        self.assertIn("[DONE] Task B", text)
        self.assertEqual((self.repo / "a" / "x.txt").read_text(), "A")
        self.assertEqual((self.repo / "b" / "y.txt").read_text(), "B")
        self.assertEqual(git(self.repo, "log", "-3", "--format=%s").splitlines()[:2], ["task b", "task a"])
        self.assertEqual((self.repo / "notes.txt").read_text(), "uncommitted user work\n")
        t1, t2 = self.turns()
        self.assertLess(max(t1["start"], t2["start"]), min(t1["end"], t2["end"]), "agents did not overlap")
        for t in (t1, t2):
            self.assertNotEqual(Path(t["cwd"]).resolve(), self.repo.resolve())
        self.assertEqual(list(self.wt_root.glob("*/*")), [])
        self.assertEqual(git(self.repo, "branch", "--list", "runner/*"), "")
        self.assert_clean_shared_dirs()
        self.assertEqual(self.status()["state"], "finished")

    def test_fix_round_and_uncommitted_work_in_worktree(self):
        self.queue(
            task("Task A", group="g", scope="a/*", verify=[content_check("a/x.txt", "good")],
                 run=[put("a/x.txt", "bad"), commit("a bad", "a")], fix=[put("a/x.txt", "good"), commit("a fix", "a")]),
            task("Task B", group="g", scope="b/*", verify=[exists_check("b/y.txt")],
                 run=[put("b/y.txt", "B"), commit("b", "b/y.txt"), put("b/z.txt", "left uncommitted")],
                 fix=[commit("b commit", "b")]))
        self.assertEqual(self.runq(), 0, self.log())
        self.assertIn("the worktree has uncommitted changes", self.log())
        self.assertEqual([t["kind"] for t in self.turns()].count("fix"), 2)
        self.assertEqual((self.repo / "a" / "x.txt").read_text(), "good")
        self.assertTrue((self.repo / "b" / "y.txt").exists())
        self.assertTrue((self.repo / "b" / "z.txt").exists())
        self.assertEqual(git(self.repo, "status", "--porcelain", "--untracked-files=no"), "M tasks.md")

    def test_error_and_stall_are_resumed_in_worktree(self):
        self.queue(
            task("Task A", group="g", scope="a/*", first="error-before",
                 resume=[put("a/x.txt", "A"), commit("a", "a")]),
            task("Task B", group="g", scope="b/*", first="stall",
                 resume=[put("b/y.txt", "B"), commit("b", "b")]))
        self.assertEqual(self.runq(), 0, self.log())
        self.assertIn("STALLED", self.log())
        self.assertEqual(sorted(t["kind"] for t in self.turns()), ["first", "resume", "resume"])
        self.assertTrue((self.repo / "b" / "y.txt").exists())

    def test_overlapping_scopes_run_sequentially(self):
        self.queue(
            task("Task A", group="g", scope="a/*", run=[put("a/x.txt", "A"), commit("a", "a")]),
            task("Task B", group="g", scope="a/sub/*", run=[put("a/sub/y.txt", "B"), commit("b", "a/sub")]))
        self.assertEqual(self.runq(), 0, self.log())
        self.assertIn("runs sequentially: scopes of", self.log())
        for t in self.turns():
            self.assertEqual(Path(t["cwd"]).resolve(), self.repo.resolve())

    def test_merge_conflict_aborts_and_keeps_worktree(self):
        write(self.repo / "notes.txt", "uncommitted user work\n")
        self.queue(
            task("Task A", group="g", scope="a/*", run=[put("a/x.txt", "A"), commit("a", "a")],
                 main=[put("a/x.txt", "main"), "git add a/x.txt", 'git commit -qm "main edit"']),
            task("Task B", group="g", scope="b/*", run=[put("b/y.txt", "B"), commit("b", "b")]),
            commit_tasks=False)
        self.assertEqual(self.runq(), 1, self.log())
        self.assertIn("cherry-pick aborted", self.status()["reason"])
        self.assertNotIn("[DONE] Task A", self.tasks_text())
        self.assertIn("[DONE] Task B", self.tasks_text())
        self.assertEqual((self.repo / "a" / "x.txt").read_text(), "main")
        self.assertEqual((self.repo / "notes.txt").read_text(), "uncommitted user work\n")
        self.assertNotEqual(subprocess.run(["git", "rev-parse", "-q", "--verify", "CHERRY_PICK_HEAD"],
                                           cwd=self.repo, capture_output=True).returncode, 0)
        kept = list(self.wt_root.glob("*/task-01"))
        self.assertEqual(len(kept), 1)
        self.assertEqual((kept[0] / "a" / "x.txt").read_text(), "A")
        self.assert_clean_shared_dirs()

    def test_dirty_project_file_blocks_merge(self):
        self.queue(
            task("Task A", group="g", scope="a/*", run=[put("a/x.txt", "A"), commit("a", "a")]),
            task("Task B", group="g", scope="b/*", run=[put("b/y.txt", "B"), commit("b", "b")]))
        write(self.repo / "a" / "x.txt", "user edit, not committed\n")
        self.assertEqual(self.runq(), 1, self.log())
        self.assertIn("uncommitted changes in files this task changed", self.status()["reason"])
        self.assertEqual((self.repo / "a" / "x.txt").read_text(), "user edit, not committed\n")
        self.assertIn("[DONE] Task B", self.tasks_text())

    def test_rename_of_dirty_file_blocks_merge_before_any_pick(self):
        write(self.repo / "b" / "old.txt", "old\n")
        git(self.repo, "add", "b/old.txt")
        git(self.repo, "commit", "-qm", "old file")
        self.queue(
            task("Task A", group="g", scope="a/* b/*",
                 run=[put("a/x.txt", "A"), commit("a", "a"), 'git mv b/old.txt b/new.txt && git commit -qm "mv"']),
            task("Task C", group="g", scope="c/*", run=[put("c/z.txt", "C"), commit("c", "c")]))
        write(self.repo / "b" / "old.txt", "user edit\n")
        self.assertEqual(self.runq(), 1, self.log())
        self.assertIn("uncommitted changes in files this task changed", self.status()["reason"])
        self.assertEqual((self.repo / "a" / "x.txt").read_text(), "one\n")
        self.assertEqual((self.repo / "b" / "old.txt").read_text(), "user edit\n")
        self.assertFalse(R.cherry_pick_in_progress())
        self.assertIn("[DONE] Task C", self.tasks_text())

    def test_failed_task_keeps_worktree_then_resume_merges_it(self):
        self.queue(
            task("Task A", group="g", scope="a/*", verify=[content_check("a/x.txt", "good")],
                 run=[put("a/x.txt", "bad"), commit("a bad", "a")],
                 resume=[put("a/x.txt", "good"), commit("a good", "a")]),
            task("Task B", group="g", scope="b/*", run=[put("b/y.txt", "B"), commit("b", "b")]))
        self.assertEqual(self.runq(), 1, self.log())
        st = self.status()
        self.assertIn("verify still failing", st["reason"])
        self.assertIn("--worktree", st["reason"])
        self.assertIn("[DONE] Task B", self.tasks_text())
        self.assertNotIn("[DONE] Task A", self.tasks_text())
        wt = next(self.wt_root.glob("*/task-01"))
        conv = next(t["conv"] for t in self.turns() if Path(t["cwd"]).resolve() == wt.resolve())
        base = st["reason"].split("--base ")[1].split()[0]

        self.out.truncate(0)
        self.assertEqual(self.runq("--resume", conv, "--base", base, "--worktree", str(wt), "--nudge"), 0, self.log())
        self.assertIn("[DONE] Task A", self.tasks_text())
        self.assertEqual((self.repo / "a" / "x.txt").read_text(), "good")
        self.assertFalse(wt.exists())
        self.assert_clean_shared_dirs()

    # ------------------------------------------------------------ v2 manager-locked & quota wait tests

    def test_ignores_task_model_and_fallback_directives_locked_to_manager(self):
        self.queue(task(
            "Locked model task",
            model="fake-other",
            fallback="fake-third",
            verify=[content_check("a/x.txt", "locked-ok")],
            run=[put("a/x.txt", "locked-ok"), commit("locked", "a")],
        ))
        self.assertEqual(self.runq(), 0, self.log())
        self.assertIn("ignoring task model/fallback directive", self.log())
        self.assertEqual([t["model"] for t in self.turns()], ["gemini-3.8-flash-high"])
        self.assertIn("[DONE] Locked model task", self.tasks_text())

    def test_manager_model_follows_user_change_between_tasks(self):
        t_path = str(self.transcript_path("mgr-conv-1")).replace("\\", "/")
        update_mgr_code = (
            f"import json, pathlib; p=pathlib.Path(r'{t_path}'); "
            "p.write_text(json.dumps({'type':'PLANNER_RESPONSE','model':'fake-other'})+'\\n', encoding='utf-8')"
        )
        self.queue(
            task("Task 1", run=[py(update_mgr_code), put("a/x.txt", "t1"), commit("t1", "a")]),
            task("Task 2", run=[put("b/y.txt", "t2"), commit("t2", "b")]),
            commit_tasks=False,
        )
        self.assertEqual(self.runq(), 0, self.log())
        turns = self.turns()
        self.assertEqual([t["model"] for t in turns], ["gemini-3.8-flash-high", "fake-other"])
        self.assertIn("Manager chat model updated: gemini-3.8-flash-high -> fake-other", self.log())

    def test_quota_never_switches_model_waits_and_resumes_same_model(self):
        observed_states = []
        orig_write_status = R.write_status

        def spy_status(state: str, **extra):
            observed_states.append((state, dict(extra)))
            return orig_write_status(state, **extra)

        R.write_status = spy_status
        try:
            self.queue(task(
                "Wait on same model",
                quota_turns=2,
                verify=[content_check("a/x.txt", "after-wait-same-model")],
                quota_resume=[put("a/x.txt", "after-wait-same-model"), commit("waited same model", "a")],
            ))
            rc = self.runq("--quota-wait-seconds", "0.1", "--quota-max-wait-minutes", "1")
        finally:
            R.write_status = orig_write_status

        self.assertEqual(rc, 0, self.log())
        self.assertIn("[DONE] Wait on same model", self.tasks_text())
        turns = self.turns()
        self.assertEqual(len(turns), 3)
        self.assertEqual([t["model"] for t in turns], ["gemini-3.8-flash-high"] * 3)
        self.assertEqual(len({t["conv"] for t in turns}), 1)
        waiting = [e for s, e in observed_states if s == "waiting_quota"]
        self.assertTrue(waiting, f"expected waiting_quota status, got: {[s for s, _ in observed_states]}")
        self.assertEqual(waiting[0]["waiting_model"], "gemini-3.8-flash-high")
        self.assertIn("resume_at", waiting[0])
        hist = self.history_text()
        self.assertIn("`gemini-3.8-flash-high`", hist)
        self.assertIn("**Quota waits:** 2", hist)

    def test_quota_verify_gate_accepts_completed_work_without_wait(self):
        self.queue(task(
            "Gate quota task",
            first="quota-after",
            verify=[content_check("a/x.txt", "done-before-quota")],
            run=[put("a/x.txt", "done-before-quota"), commit("done before quota", "a")],
        ))
        self.assertEqual(self.runq(), 0, self.log())
        self.assertIn("[DONE] Gate quota task", self.tasks_text())
        self.assertEqual(len(self.turns()), 1)
        self.assertIn("accepted after ERROR", self.history_text())

    def test_quota_max_wait_budget_stops_cleanly(self):
        self.queue(task("Always quota", quota_turns=10))
        rc = self.runq("--quota-wait-seconds", "0.25", "--quota-max-wait-minutes", "0.002")
        self.assertEqual(rc, 1, self.log())
        st = self.status()
        self.assertEqual(st["state"], "stopped")
        self.assertIn("QUOTA_TIMEOUT", st["reason"])
        self.assertEqual(self.turns()[0]["model"], "gemini-3.8-flash-high")

    def test_reload_tasks_picks_up_appended_tasks(self):
        append_code = (
            "import pathlib; p=pathlib.Path('tasks.md'); "
            "p.write_text(p.read_text(encoding='utf-8') + "
            "'\\n===\\nAppended Task\\n\\nFAKE-RUN: echo appended > b/appended.txt\\n', encoding='utf-8')"
        )
        self.queue(
            task("Initial Task", run=[py(append_code), put("a/x.txt", "first-done"), commit("t1", "a")]),
            commit_tasks=False,
        )
        self.assertEqual(self.runq("--reload-tasks"), 0, self.log())
        text = self.tasks_text()
        self.assertIn("[DONE] Initial Task", text)
        self.assertIn("[DONE] Appended Task", text)
        self.assertEqual(self.status()["done"], 2)

    def test_parallel_group_quota_waits_and_resumes_same_model(self):
        self.queue(
            task("Task A", group="g", scope="a/*", quota_turns=1,
                 verify=[content_check("a/x.txt", "A-waited")],
                 quota_resume=[put("a/x.txt", "A-waited"), commit("task a waited", "a")]),
            task("Task B", group="g", scope="b/*",
                 verify=[content_check("b/y.txt", "B-ok")],
                 run=[put("b/y.txt", "B-ok"), commit("task b ok", "b")]),
        )
        self.assertEqual(self.runq("--quota-wait-seconds", "0.1"), 0, self.log())
        self.assertIn("[DONE] Task A", self.tasks_text())
        self.assertIn("[DONE] Task B", self.tasks_text())
        self.assertEqual((self.repo / "a" / "x.txt").read_text(), "A-waited")
        self.assertEqual((self.repo / "b" / "y.txt").read_text(), "B-ok")
        for t in self.turns():
            self.assertEqual(t["model"], "gemini-3.8-flash-high")

    def test_quota_single_wait_capped_at_max_single_seconds(self):
        orig_cap = R.QUOTA_WAIT_MAX_SINGLE_SECONDS
        R.QUOTA_WAIT_MAX_SINGLE_SECONDS = 12
        try:
            qm = R.QuotaManager()
            cd = qm.note_quota_error("m1", "429: Resets in 3h20m0s")
            self.assertLessEqual(cd, 12.0)
            self.assertLessEqual(qm.remaining("m1"), 12.0)
        finally:
            R.QUOTA_WAIT_MAX_SINGLE_SECONDS = orig_cap

    def test_quota_wait_wakes_early_when_ls_quota_recovers(self):
        import json as _json
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        state = {"calls": 0}

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                _ = self.rfile.read(int(self.headers.get("Content-Length", "0") or "0"))
                state["calls"] += 1
                frac = 0.0 if state["calls"] <= 1 else 0.95
                body = _json.dumps({
                    "userStatus": {
                        "cascadeModelConfigData": {
                            "clientModelConfigs": [
                                {"modelId": "gemini-3.8-flash-high", "quotaInfo": {"remainingFraction": frac}}
                            ]
                        }
                    }
                }).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        prev_addr = os.environ.get("ANTIGRAVITY_LS_ADDRESS")
        prev_csrf = os.environ.get("ANTIGRAVITY_CSRF_TOKEN")
        try:
            os.environ["ANTIGRAVITY_LS_ADDRESS"] = f"127.0.0.1:{srv.server_port}"
            os.environ["ANTIGRAVITY_CSRF_TOKEN"] = "test-csrf"
            self.queue(task(
                "Wake on quota recovery",
                quota_turns=1,
                verify=[content_check("a/x.txt", "woke-early")],
                quota_resume=[put("a/x.txt", "woke-early"), commit("woke early", "a")],
            ))
            t0 = time.time()
            rc = self.runq("--quota-wait-seconds", "30", "--quota-max-wait-minutes", "2")
            elapsed = time.time() - t0
        finally:
            srv.shutdown()
            srv.server_close()
            if prev_addr is None:
                os.environ.pop("ANTIGRAVITY_LS_ADDRESS", None)
            else:
                os.environ["ANTIGRAVITY_LS_ADDRESS"] = prev_addr
            if prev_csrf is None:
                os.environ.pop("ANTIGRAVITY_CSRF_TOKEN", None)
            else:
                os.environ["ANTIGRAVITY_CSRF_TOKEN"] = prev_csrf

        self.assertEqual(rc, 0, self.log())
        self.assertIn("[DONE] Wake on quota recovery", self.tasks_text())
        self.assertLess(elapsed, 6.0)
        self.assertGreaterEqual(state["calls"], 2)

    def test_quota_wait_wakes_and_switches_when_manager_model_changes(self):
        events = []
        current_mgr_model = ["model-a"]

        class FakeEngine:
            def __init__(self, model: str, conv: str = "conv-1"):
                self.agy = "fake-agy"
                self.model = model
                self.workdir = None
                self.tag = "test"
                self.conversation_id = conv
                self.steps_total = 0
                self.tokens_total = 0

            def alive(self) -> bool:
                return True

            def close(self) -> None:
                pass

            def send(self, _prompt: str):
                events.append(self.model)
                if self.model == "model-a":
                    return R.TurnResult("ERROR", error="429 Resets in 3h0m0s")
                return R.TurnResult("SUCCESS", response="done")

        orig_carry = R._carry_engine
        R._carry_engine = lambda _agy, model, _wd, _tag, conv, _prev: FakeEngine(model, conv)
        R._quota.note_success("model-a")
        R._quota.note_success("model-b")
        try:
            def on_wait(model: str, _sec: float):
                current_mgr_model[0] = "model-b"

            t0 = time.time()
            res, final_eng = R.run_resilient_turn(
                FakeEngine("model-a"),
                "do work",
                on_quota_wait=on_wait,
                detect_model_fn=lambda: current_mgr_model[0],
            )
            elapsed = time.time() - t0
        finally:
            R._carry_engine = orig_carry
            R._quota.note_success("model-a")
            R._quota.note_success("model-b")

        self.assertEqual(res.status, "SUCCESS")
        self.assertEqual(final_eng.model, "model-b")
        self.assertEqual(events, ["model-a", "model-b"])
        self.assertLess(elapsed, 3.0)


if __name__ == "__main__":
    unittest.main()
