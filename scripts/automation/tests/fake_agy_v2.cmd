@echo off
rem Fake agy v2 for test_run_tasks_agy_v2.py; interpreter from FAKE_AGY_PYTHON
"%FAKE_AGY_PYTHON%" -X utf8 "%~dp0fake_agy_v2.py" %*
