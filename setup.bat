@echo off
title Musica1 Setup
cd /d "%~dp0"
echo.

:: Needs only uv: it brings its own Python 3.11 (no system Python required).
where uv >nul 2>nul
if not errorlevel 1 (
    uv run --no-project --python 3.11 setup_musica1.py
    pause
    exit /b %errorlevel%
)

:: Without uv, a system Python runs the checks (they explain how to install uv).
where python >nul 2>nul
if not errorlevel 1 (
    python setup_musica1.py
    pause
    exit /b %errorlevel%
)

echo   Neither uv nor Python was found. Install uv (it downloads Python itself):
echo     winget install astral-sh.uv
echo   or: powershell -c "irm https://astral.sh/uv/install.ps1 | iex"
echo   Then run setup.bat again.
echo.
pause
exit /b 1
