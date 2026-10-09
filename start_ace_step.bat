@echo off
setlocal EnableExtensions
title Musica1 - ACE-Step API
cd /d "%~dp0"

:: Starts the optional ACE-Step 1.5 API server (a separate install, own venv,
:: outside this repo) on the port from config.json "ace_step_url" (default 8011).
:: Does nothing if ACE-Step isn't installed. See README "Optional generators".
::
:: Settings (config.json, or environment variables):
::   ace_step_dir        MUSICA1_ACE_STEP_DIR   default ..\ACE-Step-1.5
::   ace_step_url        MUSICA1_ACE_STEP_URL   default http://127.0.0.1:8011
::   ace_step_base_model                        default acestep-v15-base (slot 2,
::                       needed by Add part / Extract; set ACE_STEP_NO_BASE=1 to skip
::                       it and save ~5 GB of VRAM)
::   ACESTEP_* variables you set yourself are passed through (e.g. ACESTEP_OFFLOAD_TO_CPU=true).

for /f "usebackq delims=" %%L in (`powershell -NoProfile -Command ^
  "$c = @{}; try { $c = Get-Content -Raw 'config.json' | ConvertFrom-Json } catch {};" ^
  "$dir = if ($env:MUSICA1_ACE_STEP_DIR) { $env:MUSICA1_ACE_STEP_DIR } elseif ($c.ace_step_dir) { $c.ace_step_dir } else { '..\ACE-Step-1.5' };" ^
  "$url = if ($env:MUSICA1_ACE_STEP_URL) { $env:MUSICA1_ACE_STEP_URL } elseif ($c.ace_step_url) { $c.ace_step_url } else { 'http://127.0.0.1:8011' };" ^
  "$base = if ($c.ace_step_base_model) { $c.ace_step_base_model } else { 'acestep-v15-base' };" ^
  "'ACE_DIR=' + [IO.Path]::GetFullPath((Join-Path (Get-Location) $dir)); 'ACE_PORT=' + ([Uri]$url).Port; 'ACE_BASE=' + $base"`) do set "%%L"

if not exist "%ACE_DIR%\pyproject.toml" (
    echo   ACE-Step is not installed at %ACE_DIR% - skipping.
    echo   Install it outside Musica1 ^(README: Optional generators^), or set ace_step_dir in config.json.
    exit /b 0
)
where uv >nul 2>nul
if errorlevel 1 (
    echo   [ERROR] uv not found; ACE-Step is started with "uv run".
    exit /b 1
)

call :port_open %ACE_PORT%
if not errorlevel 1 (
    echo   [WARN] Port %ACE_PORT% is already in use - assuming ACE-Step is running.
    echo          If another program uses it, change ace_step_url in config.json.
    exit /b 0
)

:: Never let Musica1's venv leak into ACE-Step's own environment.
set "VIRTUAL_ENV="
if not defined ACESTEP_CONFIG_PATH set "ACESTEP_CONFIG_PATH=acestep-v15-turbo"
if not defined ACE_STEP_NO_BASE if not defined ACESTEP_CONFIG_PATH2 set "ACESTEP_CONFIG_PATH2=%ACE_BASE%"
:: Load models at startup (the base slot only loads then) and keep the 5Hz LM off:
:: Musica1 sends exact BPM/key/duration and doesn't use LM "thinking".
if not defined ACESTEP_NO_INIT set "ACESTEP_NO_INIT=false"
if not defined ACESTEP_INIT_LLM set "ACESTEP_INIT_LLM=false"
:: Keep idle DiT models in system RAM: two models plus Gradio on one 24 GB GPU otherwise
:: spill into shared memory and crawl (seen live: 40 s per step, then a 600 s timeout).
if not defined ACESTEP_OFFLOAD_TO_CPU set "ACESTEP_OFFLOAD_TO_CPU=true"

echo   Starting ACE-Step API on port %ACE_PORT% from %ACE_DIR%
echo   Models: %ACESTEP_CONFIG_PATH% %ACESTEP_CONFIG_PATH2% (loading takes a minute)
start "ACE-Step API" /D "%ACE_DIR%" cmd /k uv run acestep-api --host 127.0.0.1 --port %ACE_PORT%
exit /b 0

:port_open
powershell -NoProfile -Command "$c = New-Object Net.Sockets.TcpClient; try { if ($c.ConnectAsync('127.0.0.1', %1).Wait(400) -and $c.Connected) { exit 0 } } catch {} finally { $c.Close() }; exit 1"
exit /b %errorlevel%
