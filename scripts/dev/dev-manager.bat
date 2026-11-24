@echo off
setlocal
chcp 65001 >nul 2>nul
title Enerhub run manager

rem Enerhub run manager for this machine (local development and the test environment behind Cloudflare).
rem Ports: backend 8100, staff panel 4400 (built) and 4500 (dev), subscriber portal 4600 (built) and 4700 (dev).
rem comanager keeps its own ports (8000, 4200, 4300) and its own tunnel, so both stacks run side by side;
rem [K] stops only Enerhub processes.
rem Tunnel: named tunnel "enerhub", config %USERPROFILE%\.cloudflared\enerhub.yml (outside git):
rem   test-panel.enerhub.ir -> localhost:4400, test.enerhub.ir -> localhost:4600.

set "ROOT_DIR=%~dp0..\.."
set "BACKEND_DIR=%ROOT_DIR%\backend"
set "FRONT_DIR=%ROOT_DIR%\frontend"
set "WH_MOD_VAL=energy"
rem KARVAR_BACKEND: "real" = the real Karvar web service (user decision, 24 Nov 2026: this test machine is
rem connected to the real service); "simulator" = the Karvar simulator. Backend and workflow scheduler
rem (status sync with key-list) both use it. Real submit-key/verify-otp/resend-otp texts a real subscriber.
set "KARVAR_VAL=real"
rem PORTAL_SMS_BACKEND=test: subscriber portal login with the fixed test code (no SMS); test machine only,
rem refused by the backend when DJANGO_ENV=production or KARVAR_BACKEND=real, so with KARVAR_VAL=real the
rem portal login stays closed until the Kavenegar sender is set up.
rem ENERGY_PORTAL_COMPANY=TST: portal registrations go to the test company TST.
set "BACKEND_CMD=set WH_MODULES=%WH_MOD_VAL%&& set KARVAR_BACKEND=%KARVAR_VAL%&& set PORTAL_SMS_BACKEND=test&& set ENERGY_PORTAL_COMPANY=TST&& .\venv\Scripts\python.exe -m daphne -b 0.0.0.0 -p 8100 config.asgi:application"
set "PANEL_BUILD_CMD=node tools/build-for-modules.js --modules=%WH_MOD_VAL% --delete-output-path=false"
set "PANEL_SERVE_CMD=set WH_FRONT_PORT=4400&& set WH_BACKEND_URL=http://127.0.0.1:8100&& node server.js"
set "PANEL_DEV_CMD=npm run start -- --port 4500"
set "PORTAL_BUILD_CMD=npm run build:portal"
set "PORTAL_SERVE_CMD=set WH_FRONT_PORT=4600&& set WH_BACKEND_URL=http://127.0.0.1:8100&& set WH_FRONT_DIST=dist/portal/browser&& node server.js"
set "TUNNEL_CMD=npx cloudflared tunnel --config %USERPROFILE%\.cloudflared\enerhub.yml run --protocol http2 enerhub"

:MENU
echo.
echo ================================================================
echo  Enerhub run manager   (modules: %WH_MOD_VAL%)
echo ================================================================
echo [1] Full Stack        : Backend 8100 + Panel 4400 + Portal 4600 + Cloudflare + Dev 4500 + workers
echo [2] Fast Dev Mode     : Backend 8100 + Panel Dev 4500
echo [3] Built Preview     : Backend 8100 + Panel 4400 + Portal 4600 (build, then serve)
echo [4] Built + Cloudflare: Backend 8100 + Panel 4400 + Portal 4600 + Cloudflare Tunnel
echo [5] Backend Only      : Backend 8100
echo [6] Panel Dev Only    : Panel Dev 4500
echo [7] Panel Serve Only  : Panel 4400 (last build, no rebuild)
echo [8] Tunnel Only       : Cloudflare Tunnel (test-panel.enerhub.ir, test.enerhub.ir)
echo [W] Workers           : GDrive sync worker + workflow scheduler, auto-restart
echo [B] Build Only        : Panel and portal build
echo [M] Database Migrate  : Backup, then apply migrations, then start backend
echo [P] Database Backup   : Full database backup (nothing is deleted)
echo [K] Stop ^& Clean      : Stop Enerhub only (ports 8100, 4400-4700, tunnel, workers)
echo [0] Exit
echo ================================================================
choice /c 12345678WBMPK0 /n /m "Select an option [1-8,W,B,M,P,K,0]: "
set OP_CHOICE=%errorlevel%

if "%OP_CHOICE%"=="1" goto DO_FULL
if "%OP_CHOICE%"=="2" goto DO_FAST
if "%OP_CHOICE%"=="3" goto DO_BUILT
if "%OP_CHOICE%"=="4" goto DO_BUILT_TUNNEL
if "%OP_CHOICE%"=="5" goto DO_BACKEND
if "%OP_CHOICE%"=="6" goto DO_PANEL_DEV
if "%OP_CHOICE%"=="7" goto DO_PANEL_SERVE
if "%OP_CHOICE%"=="8" goto DO_TUNNEL
if "%OP_CHOICE%"=="9" goto DO_WORKER
if "%OP_CHOICE%"=="10" goto DO_BUILD
if "%OP_CHOICE%"=="11" goto DO_MIGRATE
if "%OP_CHOICE%"=="12" goto DO_BACKUP
if "%OP_CHOICE%"=="13" goto DO_CLEAN
if "%OP_CHOICE%"=="14" goto :eof
goto MENU

:CHECK_VENV
if not exist "%BACKEND_DIR%\venv\Scripts\python.exe" (
    echo.
    echo [ERROR] Python virtual environment not found at "%BACKEND_DIR%\venv"
    pause
    exit /b 1
)
exit /b 0

:STOP_WORKER
rem Only Enerhub worker loops: their cmd.exe command line carries the ENERHUB_WORKER marker; /T also ends the python child.
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*ENERHUB_WORKER*' } | ForEach-Object { Write-Host ('Stopping Enerhub worker loop ' + $_.ProcessId); taskkill /T /F /PID $_.ProcessId | Out-Null }"
exit /b 0

:START_WORKER
call :STOP_WORKER
wt -w 0 new-tab -d "%BACKEND_DIR%" --title "Enerhub GDrive Worker" cmd /k "set ENERHUB_WORKER=1&& set WH_MODULES=%WH_MOD_VAL%&& for /l %%i in (1,0,2) do (.\venv\Scripts\python.exe -X utf8 manage.py run_gdrive_sync_worker --interval 5 & timeout /t 10 /nobreak >nul)"
wt -w 0 new-tab -d "%BACKEND_DIR%" --title "Enerhub Workflow Scheduler" cmd /k "set ENERHUB_WORKER=1&& set WH_MODULES=%WH_MOD_VAL%&& set KARVAR_BACKEND=%KARVAR_VAL%&& for /l %%i in (1,0,2) do (.\venv\Scripts\python.exe -X utf8 manage.py run_workflow_scheduler --interval 60 & timeout /t 10 /nobreak >nul)"
exit /b 0

:DO_FULL
call :CHECK_VENV || goto MENU
echo Launching Full Stack in a new tab...
wt -w 0 new-tab -d "%BACKEND_DIR%" --title "Enerhub backend (8100)" cmd /k "%BACKEND_CMD%" ; split-pane -V -d "%FRONT_DIR%" --title "Enerhub panel (4400)" cmd /k "%PANEL_BUILD_CMD% && %PANEL_SERVE_CMD%" ; split-pane -H -d "%FRONT_DIR%" --title "Enerhub portal (4600)" cmd /k "%PORTAL_BUILD_CMD% && %PORTAL_SERVE_CMD%" ; split-pane -H -d "%ROOT_DIR%" --title "Enerhub tunnel" cmd /k "%TUNNEL_CMD%" ; split-pane -H -d "%FRONT_DIR%" --title "Enerhub panel dev (4500)" cmd /k "%PANEL_DEV_CMD%"
call :START_WORKER
goto MENU

:DO_FAST
call :CHECK_VENV || goto MENU
wt -w 0 new-tab -d "%BACKEND_DIR%" --title "Enerhub backend (8100)" cmd /k "%BACKEND_CMD%" ; split-pane -V -d "%FRONT_DIR%" --title "Enerhub panel dev (4500)" cmd /k "%PANEL_DEV_CMD%"
goto MENU

:DO_BUILT
call :CHECK_VENV || goto MENU
wt -w 0 new-tab -d "%BACKEND_DIR%" --title "Enerhub backend (8100)" cmd /k "%BACKEND_CMD%" ; split-pane -V -d "%FRONT_DIR%" --title "Enerhub panel (4400)" cmd /k "%PANEL_BUILD_CMD% && %PANEL_SERVE_CMD%" ; split-pane -H -d "%FRONT_DIR%" --title "Enerhub portal (4600)" cmd /k "%PORTAL_BUILD_CMD% && %PORTAL_SERVE_CMD%"
goto MENU

:DO_BUILT_TUNNEL
call :CHECK_VENV || goto MENU
wt -w 0 new-tab -d "%BACKEND_DIR%" --title "Enerhub backend (8100)" cmd /k "%BACKEND_CMD%" ; split-pane -V -d "%FRONT_DIR%" --title "Enerhub panel (4400)" cmd /k "%PANEL_BUILD_CMD% && %PANEL_SERVE_CMD%" ; split-pane -H -d "%FRONT_DIR%" --title "Enerhub portal (4600)" cmd /k "%PORTAL_BUILD_CMD% && %PORTAL_SERVE_CMD%" ; split-pane -H -d "%ROOT_DIR%" --title "Enerhub tunnel" cmd /k "%TUNNEL_CMD%"
goto MENU

:DO_BACKEND
call :CHECK_VENV || goto MENU
wt -w 0 new-tab -d "%BACKEND_DIR%" --title "Enerhub backend (8100)" cmd /k "%BACKEND_CMD%"
goto MENU

:DO_PANEL_DEV
wt -w 0 new-tab -d "%FRONT_DIR%" --title "Enerhub panel dev (4500)" cmd /k "%PANEL_DEV_CMD%"
goto MENU

:DO_PANEL_SERVE
wt -w 0 new-tab -d "%FRONT_DIR%" --title "Enerhub panel (4400)" cmd /k "%PANEL_SERVE_CMD%"
goto MENU

:DO_TUNNEL
if not exist "%USERPROFILE%\.cloudflared\enerhub.yml" (
    echo [ERROR] Tunnel config not found: "%USERPROFILE%\.cloudflared\enerhub.yml"
    pause
    goto MENU
)
wt -w 0 new-tab -d "%ROOT_DIR%" --title "Enerhub tunnel" cmd /k "%TUNNEL_CMD%"
goto MENU

:DO_WORKER
call :CHECK_VENV || goto MENU
call :START_WORKER
goto MENU

:DO_BUILD
wt -w 0 new-tab -d "%FRONT_DIR%" --title "Enerhub panel build" cmd /k "%PANEL_BUILD_CMD% && %PORTAL_BUILD_CMD%"
goto MENU

:DO_MIGRATE
call :CHECK_VENV || goto MENU
echo Taking a database backup before migrating...
call :BACKUP
if errorlevel 1 (
    echo [ERROR] Backup failed; migrations were NOT applied.
    pause
    goto MENU
)
wt -w 0 new-tab -d "%BACKEND_DIR%" --title "Enerhub migrate + backend (8100)" cmd /k "set WH_MODULES=%WH_MOD_VAL%&& .\venv\Scripts\python.exe manage.py migrate && %BACKEND_CMD%"
goto MENU

:DO_BACKUP
call :CHECK_VENV || goto MENU
call :BACKUP
if errorlevel 1 (echo [ERROR] Backup failed.) else (echo Backup finished.)
pause
goto MENU

:BACKUP
pushd "%BACKEND_DIR%"
set "WH_MODULES=%WH_MOD_VAL%"
.\venv\Scripts\python.exe -X utf8 manage.py shell -c "from accounts.backup_service import create_database_backup; m = create_database_backup(description='Dev manager backup'); print('Backup created:', m.get('filename') if isinstance(m, dict) else m)"
set "BACKUP_RC=%errorlevel%"
popd
exit /b %BACKUP_RC%

:DO_CLEAN
echo.
echo Stopping Enerhub processes on ports 8100, 4400, 4500, 4600, 4700...
for %%p in (8100 4400 4500 4600 4700) do (
    for /f "tokens=5" %%a in ('netstat -aon ^| findstr /r /c:":%%p .*LISTENING"') do (
        echo Killing PID %%a on port %%p...
        taskkill /f /pid %%a >nul 2>&1
    )
)
echo Stopping the Enerhub tunnel...
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*enerhub.yml*' -and $_.Name -ne 'powershell.exe' } | ForEach-Object { Write-Host ('Stopping tunnel process ' + $_.ProcessId); Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
call :STOP_WORKER
echo Done. comanager (8000, 4200, 4300) was not touched.
echo.
pause
goto MENU
