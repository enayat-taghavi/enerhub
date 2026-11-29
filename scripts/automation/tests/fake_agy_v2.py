#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
agy ساختگی نسخهٔ ۲ برای آزمون run_tasks_agy_v2.py:
علاوه بر قابلیت‌های fake_agy.py، خطای سهمیه به تفکیک مدل، تغییر مدل، رد ادامهٔ چت بین دو مدل و شمارندهٔ نوبت را شبیه‌سازی می‌کند.

    FAKE-RUN: <فرمان>                در نوبت اول در cwd اجرا می‌شود
    FAKE-FIX: <فرمان>                در نوبت بعد از پیام «Verification failed»
    FAKE-ON-RESUME: <فرمان>          در نوبت بعد از پیام ادامهٔ runner
    FAKE-ON-QUOTA-RESUME: <فرمان>    در نوبت بعد از پیام ادامهٔ سهمیه
    FAKE-ON-HANDOFF: <فرمان>         در چت تازهٔ تحویل بین دو مدل
    FAKE-MAIN: <فرمان>               در نوبت اول در پوشهٔ FAKE_AGY_MAIN
    FAKE-SLEEP: <ثانیه>              پیش از result هر نوبت
    FAKE-FIRST: error-before | error-after | quota | quota-after | stall | exit
    FAKE-QUOTA-MODELS: m1, m2        این مدل‌ها همیشه خطای سهمیه می‌دهند
    FAKE-QUOTA-TURNS: N              N نوبت اول با خطای سهمیه و پیام retry after 1s شکست می‌خورند
    FAKE-REJECT-CROSS-MODEL-CONV: 1  اگر --conversation با مدل دیگری صدا زده شود خطا می‌دهد
"""

import json
import os
import re
import subprocess
import sys
import time
import uuid
from pathlib import Path

STATE = Path(os.environ.get("FAKE_AGY_STATE", "."))


def emit(event: dict):
    sys.stdout.write(json.dumps(event) + "\n")
    sys.stdout.flush()


def directives(text: str, key: str) -> list[str]:
    prefix = f"FAKE-{key}:"
    return [ln.strip()[len(prefix):].strip() for ln in text.splitlines() if ln.strip().startswith(prefix)]


def run_all(commands: list, cwd: str, step: list):
    for cmd in commands:
        r = subprocess.run(cmd, shell=True, cwd=cwd, capture_output=True, text=True)
        step[0] += 1
        emit({"event": "step_update", "step_update": {
            "step_index": step[0], "step_type": "tool", "state": "DONE",
            "tool_info": {"name": "run_command", "parameters": {"CommandLine": cmd},
                          **({"error": {"message": r.stderr[-200:]}} if r.returncode else {})}}})


def next_quota_turn() -> int:
    counter_file = STATE / "quota_turns.json"
    data = json.loads(counter_file.read_text(encoding="utf-8")) if counter_file.exists() else {"count": 0}
    data["count"] += 1
    counter_file.write_text(json.dumps(data), encoding="utf-8")
    return data["count"]


def main() -> int:
    args = sys.argv[1:]
    if "--version" in args:
        print("fake-agy 0.0.2")
        return 0
    if args[:1] == ["models"]:
        custom = os.environ.get("FAKE_AGY_MODELS", "").strip()
        if custom:
            print(custom.replace("\\n", "\n"))
        else:
            print("gemini-3.8-flash-high\tGemini 3.8 Flash (High)\nfake-other\tFake Other\nfake-third\tFake Third")
        return 0

    model = args[args.index("--model") + 1] if "--model" in args else ""
    has_conv_arg = "--conversation" in args
    conv = args[args.index("--conversation") + 1] if has_conv_arg else f"fake-{uuid.uuid4().hex[:10]}"
    state_file = STATE / f"{conv}.json"
    state = json.loads(state_file.read_text(encoding="utf-8")) if state_file.exists() else {"turns": 0, "task": "", "model": model}
    emit({"event": "init", "conversation_id": conv, "cwd": os.getcwd()})
    step = [state.get("steps", 0)]

    for line in sys.stdin:
        if not line.strip():
            continue
        text = json.loads(line)["message"]["content"]
        state["turns"] += 1
        first = state["turns"] == 1
        if first:
            state["task"] = text
            state["model"] = model
        task = state["task"]
        if first:
            kind = "handoff" if "[RUNNER] Hand-off" in text else "first"
        elif "Verification failed" in text:
            kind = "fix"
        elif "reached its quota or rate limit" in text:
            kind = "quota_resume"
        elif "previous turn ended" in text:
            kind = "resume"
        else:
            kind = "other"

        started = time.time()
        mode = (directives(task, "FIRST") or [""])[0] if first else ""
        quota_models = {m for raw in directives(task, "QUOTA-MODELS") for m in re.split(r"[\s,]+", raw) if m}
        quota_turns = int((directives(task, "QUOTA-TURNS") or ["0"])[0])
        reject_cross = bool(directives(task, "REJECT-CROSS-MODEL-CONV"))

        status, error = "SUCCESS", ""
        if reject_cross and has_conv_arg and state.get("model") and model != state.get("model"):
            status, error = "ERROR", f"conversation {conv} belongs to model {state.get('model')}, cannot use {model}"
        elif mode == "stall":
            state_file.write_text(json.dumps(state), encoding="utf-8")
            time.sleep(600)
        elif mode == "exit":
            state_file.write_text(json.dumps(state), encoding="utf-8")
            return 3
        elif model in quota_models:
            status, error = "ERROR", f"RESOURCE_EXHAUSTED: quota exceeded for {model} (fake)"
        elif quota_turns > 0 and next_quota_turn() <= quota_turns:
            status, error = "ERROR", "RESOURCE_EXHAUSTED: quota exceeded; retry after 1s (fake)"
        else:
            if first and mode not in ("error-before", "quota"):
                if kind == "handoff" and directives(task, "ON-HANDOFF"):
                    run_all(directives(task, "ON-HANDOFF"), os.getcwd(), step)
                else:
                    run_all(directives(task, "RUN"), os.getcwd(), step)
                    if os.environ.get("FAKE_AGY_MAIN"):
                        run_all(directives(task, "MAIN"), os.environ["FAKE_AGY_MAIN"], step)
            elif kind == "fix":
                run_all(directives(task, "FIX"), os.getcwd(), step)
            elif kind == "quota_resume":
                run_all(directives(task, "ON-QUOTA-RESUME") or directives(task, "ON-RESUME"), os.getcwd(), step)
            elif kind == "resume":
                run_all(directives(task, "ON-RESUME"), os.getcwd(), step)

            if mode in ("error-before", "error-after"):
                status, error = "ERROR", "connection forcibly closed (fake)"
            elif mode in ("quota", "quota-after"):
                status, error = "ERROR", "RESOURCE_EXHAUSTED: quota exceeded (fake)"

        for value in directives(task, "SLEEP"):
            time.sleep(float(value))

        state["steps"] = step[0]
        state_file.write_text(json.dumps(state), encoding="utf-8")
        with open(STATE / "turns.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps({"conv": conv, "cwd": os.getcwd(), "kind": kind, "model": model,
                                "status": status, "start": started, "end": time.time()}) + "\n")
        emit({"event": "result", "result": {"status": status, "response": f"fake reply {state['turns']}",
                                            "error": error, "conversation_id": conv,
                                            "usage": {"total_tokens": 100 * state["turns"]}}})
    return 0


if __name__ == "__main__":
    sys.exit(main())
