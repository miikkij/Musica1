@echo off
setlocal EnableExtensions
cd /d "%~dp0"

:: Starts the optional ACE Music V1 Flash service (its own install outside this repo:
:: README "ACE Music V1 Flash"). Does nothing if the acemusic program isn't found.
:: The Composer's Generate panel can start and stop it too (Start / Stop next to the
:: generator), which is how to free its GPU memory without closing anything.
::
:: Settings (config.json, or environment variables):
::   ace_music_cmd       MUSICA1_ACE_MUSIC_CMD       the acemusic program (relative: from this folder;
::                                                   missing: the next places); then PATH,
::                                                   then %USERPROFILE%\.local\bin\acemusic.exe
::   ace_music_models                                models folder (default: acemusic's own setting)
::   ace_music_out                                   songs folder (default: acemusic's own setting)
::   ace_music_url       MUSICA1_ACE_MUSIC_URL       its port (default 23765)
::   ace_music_low_vram  MUSICA1_ACE_MUSIC_LOW_VRAM  default true: ~9 GB of VRAM instead of
::                                                   ~15 GB, as fast, so it fits next to Gradio

for /f "usebackq delims=" %%L in (`powershell -NoProfile -Command ^
  "$c = @{}; try { $c = Get-Content -Raw 'config.json' | ConvertFrom-Json } catch {};" ^
  "$cmd = if ($env:MUSICA1_ACE_MUSIC_CMD) { $env:MUSICA1_ACE_MUSIC_CMD } elseif ($c.ace_music_cmd) { $c.ace_music_cmd } else { '' };" ^
  "if ($cmd -and ($cmd.Contains('/') -or $cmd.Contains('\'))) { $cmd = [IO.Path]::GetFullPath([IO.Path]::Combine((Get-Location).Path, $cmd)) };" ^
  "if ($cmd -and -not (Test-Path -LiteralPath $cmd -PathType Leaf)) { $w = Get-Command $cmd -ErrorAction SilentlyContinue; $cmd = if ($w) { $w.Source } else { '' } };" ^
  "if (-not $cmd) { $w = Get-Command acemusic -ErrorAction SilentlyContinue; if ($w) { $cmd = $w.Source } };" ^
  "if (-not $cmd) { $p = Join-Path $env:USERPROFILE '.local\bin\acemusic.exe'; if (Test-Path $p) { $cmd = $p } };" ^
  "$url = if ($env:MUSICA1_ACE_MUSIC_URL) { $env:MUSICA1_ACE_MUSIC_URL } elseif ($c.ace_music_url) { $c.ace_music_url } else { '' };" ^
  "$low = if ($env:MUSICA1_ACE_MUSIC_LOW_VRAM) { $env:MUSICA1_ACE_MUSIC_LOW_VRAM } elseif ($null -ne $c.ace_music_low_vram) { [string]$c.ace_music_low_vram } else { '1' };" ^
  "$models = if ($c.ace_music_models) { [IO.Path]::GetFullPath([IO.Path]::Combine((Get-Location).Path, $c.ace_music_models)) } else { '' };" ^
  "$out = if ($c.ace_music_out) { [IO.Path]::GetFullPath([IO.Path]::Combine((Get-Location).Path, $c.ace_music_out)) } else { '' };" ^
  "$port = if ($url) { ([Uri]$url).Port } else { '' };" ^
  "'ACE_CMD=' + $cmd; 'ACE_MODELS=' + $models; 'ACE_OUT=' + $out; 'ACE_PORT=' + $port; 'ACE_LOW=' + $low.ToLower()"`) do set "%%L"

set "ACE_ARGS="
if defined ACE_MODELS set ACE_ARGS=%ACE_ARGS% --models "%ACE_MODELS%"
if defined ACE_OUT set ACE_ARGS=%ACE_ARGS% --out "%ACE_OUT%"
if defined ACE_PORT set ACE_ARGS=%ACE_ARGS% --port %ACE_PORT%

if not defined ACE_CMD (
    echo   ACE Music is not installed - skipping.
    echo   Install it outside Musica1 ^(README: ACE Music V1 Flash^), or set ace_music_cmd in config.json.
    exit /b 0
)

:: Never let Musica1's venv leak into ACE Music's own Python environment.
set "VIRTUAL_ENV="
if /i not "%ACE_LOW%"=="0" if /i not "%ACE_LOW%"=="false" if /i not "%ACE_LOW%"=="no" if /i not "%ACE_LOW%"=="off" (
    if not defined ACEMUSIC_LOW_VRAM set "ACEMUSIC_LOW_VRAM=1"
)

echo   Starting ACE Music in the background ^(loading its models takes 1-4 min^)
:: "service start" starts a detached service and waits until it is ready; its own window
:: closes when the models are loaded. An already running service is left as it is.
start "ACE Music" /min "%ACE_CMD%" service start %ACE_ARGS%
exit /b 0
