@echo off
setlocal
chcp 65001 >nul 2>nul
title Enerhub run manager

rem Enerhub run manager for this machine (local development and the test environment).
rem Ports: backend 8100, staff panel 4400 (built) and 4500 (dev). The subscriber portal (4600/4700)
rem and the Cloudflare tunnel are added to this file when stages "h" and "v" of the bootstrap plan are built.
rem comanager keeps its own ports (8000, 4200, 4300), so both stacks run side by side.

set "ROOT_DIR=%~dp0..\.."
set "BACKEND_DIR=%ROOT_DIR%\backend"
set "FRONT_DIR=%ROOT_DIR%\frontend"
set "BACKEND_CMD=.\venv\Scripts\python.exe -m daphne -b 0.0.0.0 -p 8100 config.asgi:application"
set "PANEL_BUILD_CMD=node tools/build-for-modules.js --modules=energy --delete-output-path=false"
set "PANEL_SERVE_CMD=set WH_FRONT_PORT=4400&& set WH_BACKEND_URL=http://127.0.0.1:8100&& node server.js"
set "PANEL_DEV_CMD=npm run start -- --port 4500"

:MENU
echo.
echo  ==== Enerhub run manager ====
echo   1. Backend (8100) + staff panel built (4400)
echo   2. Backend (8100) + staff panel dev (4500)
echo   3. Backend only (8100)
echo   4. Staff panel built only (4400): build, then serve
echo   5. Staff panel dev only (4500)
echo   0. Exit
echo.
set "CHOICE="
set /p CHOICE=Choose:
if "%CHOICE%"=="1" goto DO_BUILT
if "%CHOICE%"=="2" goto DO_DEV
if "%CHOICE%"=="3" goto DO_BACKEND
if "%CHOICE%"=="4" goto DO_PANEL
if "%CHOICE%"=="5" goto DO_PANEL_DEV
if "%CHOICE%"=="0" goto :eof
goto MENU

:CHECK_VENV
if not exist "%BACKEND_DIR%\venv\Scripts\python.exe" (
    echo [ERROR] Python virtual environment not found at "%BACKEND_DIR%\venv"
    pause
    exit /b 1
)
exit /b 0

:DO_BUILT
call :CHECK_VENV || goto MENU
wt -w 0 new-tab -d "%BACKEND_DIR%" --title "Enerhub backend (8100)" cmd /k "%BACKEND_CMD%" ; split-pane -V -d "%FRONT_DIR%" --title "Enerhub panel (4400)" cmd /k "%PANEL_BUILD_CMD% && %PANEL_SERVE_CMD%"
goto MENU

:DO_DEV
call :CHECK_VENV || goto MENU
wt -w 0 new-tab -d "%BACKEND_DIR%" --title "Enerhub backend (8100)" cmd /k "%BACKEND_CMD%" ; split-pane -V -d "%FRONT_DIR%" --title "Enerhub panel dev (4500)" cmd /k "%PANEL_DEV_CMD%"
goto MENU

:DO_BACKEND
call :CHECK_VENV || goto MENU
wt -w 0 new-tab -d "%BACKEND_DIR%" --title "Enerhub backend (8100)" cmd /k "%BACKEND_CMD%"
goto MENU

:DO_PANEL
wt -w 0 new-tab -d "%FRONT_DIR%" --title "Enerhub panel (4400)" cmd /k "%PANEL_BUILD_CMD% && %PANEL_SERVE_CMD%"
goto MENU

:DO_PANEL_DEV
wt -w 0 new-tab -d "%FRONT_DIR%" --title "Enerhub panel dev (4500)" cmd /k "%PANEL_DEV_CMD%"
goto MENU
