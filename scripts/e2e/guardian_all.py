import glob
import os
import sys
import subprocess

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

def run_all_guardians():
    # تفاوت با comanager: نگهبان‌های فاز ۱ تا ۵ (سناریوهای انبار) در این مخزن نیستند.
    guardians = []

    script_dir = os.path.dirname(os.path.abspath(__file__))
    backend_python = os.path.join(os.path.dirname(os.path.dirname(script_dir)), "backend", "venv", "Scripts", "python.exe")

    # نگهبان ۲۹ و همهٔ نگهبان‌های شماره‌دار (guardian_NN_*.py) خودکار افزوده می‌شوند
    # تا نگهبانِ تازه بدون ویرایش این فایل هم اجرا شود.
    guardians.append(("نگهبان 29: مرز ماژول‌ها (modularization)", "guardian_modularization.py"))
    for path in sorted(glob.glob(os.path.join(script_dir, "guardian_[0-9][0-9]_*.py"))):
        script_file = os.path.basename(path)
        guardians.append((f"نگهبان {script_file[9:11]}: {script_file[12:-3]}", script_file))

    print("=" * 70)
    print(f"🛡️ اجرای تجمیعی {len(guardians)} نگهبان (Master Guardian Verification Suite)")
    print("=" * 70)

    all_passed = True
    results = []
    env = dict(os.environ, PYTHONUTF8="1")

    for name, script_file in guardians:
        script_path = os.path.join(script_dir, script_file)
        print(f"\n▶️ ارزیابی {name} ...")
        proc = subprocess.run([backend_python, script_path], capture_output=True, text=True, encoding='utf-8', env=env)
        passed = (proc.returncode == 0)
        results.append((name, passed, proc.stdout.strip()))
        if passed:
            print(f"   ✅ تایید شد (PASSED 100%)")
        else:
            print(f"   ❌ رد شد (REJECTED)")
            print(proc.stdout)
            if proc.stderr:
                print(proc.stderr)
            all_passed = False

    print("\n" + "=" * 70)
    print("📊 خلاصه نهایی عملکرد ایجنت‌های نگهبان:")
    print("=" * 70)
    for name, passed, output in results:
        status_icon = "✅ تایید ۱۰۰٪" if passed else "❌ مردود"
        print(f" - {name}: {status_icon}")

    if all_passed:
        print(f"\n🎉 همهٔ {len(results)} نگهبان با موفقیت پاس شدند.")
    return all_passed

if __name__ == '__main__':
    ok = run_all_guardians()
    sys.exit(0 if ok else 1)
