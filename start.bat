@echo off
setlocal EnableExtensions
title Musica1
cd /d "%~dp0"

:: Usage: start.bat [--no-gradio] [--ace-music]
::   --no-gradio  Composer only, without the Gradio app and its Foundation model
::                (config.json "gradio_autostart": false does the same every time)
::   --ace-music  Composer + ACE Music V1 Flash, without Gradio (start_ace_music_only.bat)
set "NO_GRADIO="
set "WANT_ACE_MUSIC="
:parse_args
if "%~1"=="" goto :args_done
if /i "%~1"=="--no-gradio" set "NO_GRADIO=1"
if /i "%~1"=="--ace-music" (
    set "NO_GRADIO=1"
    set "WANT_ACE_MUSIC=1"
)
shift
goto :parse_args
:args_done
powershell -NoProfile -Command "try { if ((Get-Content -Raw 'config.json' | ConvertFrom-Json).gradio_autostart -eq $false) { exit 0 } } catch {}; exit 1"
if not errorlevel 1 set "NO_GRADIO=1"
powershell -NoProfile -Command "try { if ((Get-Content -Raw 'config.json' | ConvertFrom-Json).ace_music_autostart) { exit 0 } } catch {}; exit 1"
if not errorlevel 1 set "WANT_ACE_MUSIC=1"

echo.
if defined NO_GRADIO (
    echo   Musica1: starting Composer ^(port 8000^) without Gradio
) else (
    echo   Musica1: starting Gradio ^(port 7860^) and Composer ^(port 8000^)
)
echo.

:: --- Prerequisites --------------------------------------------------------
where uv >nul 2>nul
if errorlevel 1 (
    echo   [ERROR] uv not found. Run setup.bat first, or see https://docs.astral.sh/uv/
    goto :fail
)
if not exist ".venv\" (
    echo   [ERROR] Python environment .venv is missing. Run setup.bat first.
    goto :fail
)

:: --- Frontend packages: npm ci if missing or package-lock.json changed -------
set "NEED_CI="
if not exist "composer\node_modules\.package-lock.json" set "NEED_CI=1"
if not defined NEED_CI (
    powershell -NoProfile -Command "if ((Get-Item 'composer\package-lock.json').LastWriteTime -gt (Get-Item 'composer\node_modules\.package-lock.json').LastWriteTime) { exit 1 }"
    if errorlevel 1 set "NEED_CI=1"
)
if defined NEED_CI call :need_npm || goto :fail
if defined NEED_CI (
    echo   Installing frontend packages ^(npm ci^)...
    pushd composer
    call npm ci
    if errorlevel 1 (
        popd
        echo   [ERROR] npm ci failed - see the output above.
        goto :fail
    )
    popd
)

:: --- Frontend build: rebuild if any source is newer than dist\index.html ----
set "NEED_BUILD="
powershell -NoProfile -Command "$d = 'composer\dist\index.html'; if (-not (Test-Path $d)) { exit 1 }; $t = (Get-Item $d).LastWriteTime; $src = @(Get-ChildItem 'composer\src' -Recurse -File) + @(Get-Item 'composer\index.html', 'composer\vite.config.js', 'composer\package-lock.json' -ErrorAction SilentlyContinue); if ($src | Where-Object { $_.LastWriteTime -gt $t }) { exit 1 }"
if errorlevel 1 set "NEED_BUILD=1"
if defined NEED_BUILD call :need_npm || goto :fail
if defined NEED_BUILD (
    echo   Building Composer frontend...
    pushd composer
    call npm run build
    if errorlevel 1 (
        popd
        echo   [ERROR] Frontend build failed - see the output above.
        goto :fail
    )
    popd
) else (
    echo   Composer frontend is up to date.
)

:: --- Launch (skip a service whose port is already taken) -------------------
if defined NO_GRADIO goto :skip_gradio
call :port_open 7860
if errorlevel 1 (
    start "Gradio - Audio Generator" /D "%~dp0" cmd /k uv run python run_gradio.py
) else (
    echo   [WARN] Port 7860 is already in use - assuming Gradio is already running.
)
:skip_gradio
call :port_open 8000
if errorlevel 1 (
    start "Composer - Multi-Track DAW" /D "%~dp0" cmd /k uv run python -m composer.server.app
) else (
    echo   [WARN] Port 8000 is already in use - assuming Composer is already running.
)

:: --- Optional ACE-Step API (config.json "ace_step_autostart": true) -------
powershell -NoProfile -Command "try { if ((Get-Content -Raw 'config.json' | ConvertFrom-Json).ace_step_autostart) { exit 0 } } catch {}; exit 1"
if not errorlevel 1 call "%~dp0start_ace_step.bat"

:: --- Optional ACE Music V1 Flash ("ace_music_autostart": true, or --ace-music) -
if defined WANT_ACE_MUSIC call "%~dp0start_ace_music.bat"

:: --- Wait until both answer ------------------------------------------------
echo   Waiting for Composer on port 8000...
call :wait_port 8000 90
if errorlevel 1 (
    echo   [ERROR] Composer did not start within 90 s - check the "Composer" window or .musica1_cache\logs\composer.log.
    goto :fail
)
echo   Composer ready:  http://127.0.0.1:8000
echo   Composer log:    .musica1_cache\logs\composer.log ^(Help ^> Copy diagnostics in the app^)
if defined NO_GRADIO (
    echo.
    echo   Gradio was not started ^(loops and one-shots need it; ACE Music and the
    echo   rest of the Composer work without it^). Close the Composer window to stop it.
    echo   Press any key to close this window.
    pause >nul
    exit /b 0
)
echo   Waiting for Gradio on port 7860 ^(loading the model can take a few minutes^)...
call :wait_port 7860 600
if errorlevel 1 (
    echo   [ERROR] Gradio did not start within 10 min - check the "Gradio" window for errors.
    echo           Composer still works for arranging existing clips.
    goto :fail
)
echo   Gradio ready:    http://127.0.0.1:7860
echo.
echo   Both services are running. Close their windows to stop them.
echo   Press any key to close this window.
pause >nul
exit /b 0

:: --- Helpers ---------------------------------------------------------------
:: npm and Node.js 22.12+ are needed only to install or build the frontend.
:need_npm
where npm >nul 2>nul
if errorlevel 1 (
    echo   [ERROR] The frontend needs a ^(re^)build and npm was not found. Install Node.js 22.12+ from https://nodejs.org/
    exit /b 1
)
:: Node.js 22.12+ (Vite 8 / Vitest 5); the script prints what to do otherwise.
node "composer\scripts\check-node.mjs"
exit /b %errorlevel%

:: errorlevel 0 if something listens on 127.0.0.1:%1
:port_open
powershell -NoProfile -Command "$c = New-Object Net.Sockets.TcpClient; try { if ($c.ConnectAsync('127.0.0.1', %1).Wait(400) -and $c.Connected) { exit 0 } } catch {} finally { $c.Close() }; exit 1"
exit /b %errorlevel%

:: errorlevel 0 once 127.0.0.1:%1 accepts connections, 1 after %2 seconds
:wait_port
powershell -NoProfile -Command "$deadline = (Get-Date).AddSeconds(%2); while ((Get-Date) -lt $deadline) { $c = New-Object Net.Sockets.TcpClient; try { if ($c.ConnectAsync('127.0.0.1', %1).Wait(500) -and $c.Connected) { exit 0 } } catch {} finally { $c.Close() }; Start-Sleep -Milliseconds 500 }; exit 1"
exit /b %errorlevel%

:fail
echo.
echo   Press any key to close.
pause >nul
exit /b 1
