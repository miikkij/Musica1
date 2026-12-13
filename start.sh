#!/usr/bin/env bash
# Musica1 launcher for Linux/macOS: the same as start.bat.
#   ./start.sh [--no-gradio] [--ace-music]
#     --no-gradio  Composer only (config.json "gradio_autostart": false does the same)
#     --ace-music  Composer + ACE Music V1 Flash (if `acemusic` is installed), no Gradio
# Builds the frontend only when a source is newer than dist/ (npm is needed only then),
# logs to .musica1_cache/logs/, and stops what it started on Ctrl+C.
set -u
cd "$(dirname "$0")"

NO_GRADIO=""
WANT_ACE_MUSIC=""
for arg in "$@"; do
  case "$arg" in
    --no-gradio) NO_GRADIO=1 ;;
    --ace-music) NO_GRADIO=1; WANT_ACE_MUSIC=1 ;;
    *) echo "  Unknown option: $arg"; exit 2 ;;
  esac
done

if ! command -v uv >/dev/null 2>&1; then
  echo "  [ERROR] uv not found. Run ./setup.sh first, or: curl -LsSf https://astral.sh/uv/install.sh | sh"
  exit 1
fi
if [ ! -d .venv ]; then
  echo "  [ERROR] Python environment .venv is missing. Run ./setup.sh first."
  exit 1
fi

cfg() {  # cfg <key>: prints true/false/'' for a config.json boolean
  uv run --no-project python -c "import json,sys
try: v = json.load(open('config.json')).get(sys.argv[1])
except Exception: v = None
print('' if v is None else str(v).lower())" "$1" 2>/dev/null
}
[ "$(cfg gradio_autostart)" = "false" ] && NO_GRADIO=1
[ "$(cfg ace_music_autostart)" = "true" ] && WANT_ACE_MUSIC=1

echo
if [ -n "$NO_GRADIO" ]; then echo "  Musica1: starting Composer (port 8000) without Gradio"
else echo "  Musica1: starting Gradio (port 7860) and Composer (port 8000)"; fi
echo

# --- Frontend: npm ci when the lock changed, build when a source is newer than dist ---
NEED_CI=""
[ -f composer/node_modules/.package-lock.json ] || NEED_CI=1
[ -z "$NEED_CI" ] && [ composer/package-lock.json -nt composer/node_modules/.package-lock.json ] && NEED_CI=1
NEED_BUILD=""
if [ ! -f composer/dist/index.html ]; then NEED_BUILD=1
elif [ -n "$(find composer/src composer/index.html composer/vite.config.js composer/package-lock.json -newer composer/dist/index.html -type f -print -quit 2>/dev/null)" ]; then NEED_BUILD=1; fi
if [ -n "$NEED_CI$NEED_BUILD" ]; then
  if ! command -v npm >/dev/null 2>&1; then
    echo "  [ERROR] The frontend needs a (re)build and npm was not found. Install Node.js 22.12+ from https://nodejs.org/"
    exit 1
  fi
  node composer/scripts/check-node.mjs || exit 1
  if [ -n "$NEED_CI" ]; then
    echo "  Installing frontend packages (npm ci)..."
    (cd composer && npm ci) || { echo "  [ERROR] npm ci failed - see the output above."; exit 1; }
  fi
  echo "  Building Composer frontend..."
  (cd composer && npm run build) || { echo "  [ERROR] Frontend build failed - see the output above."; exit 1; }
else
  echo "  Composer frontend is up to date."
fi

# --- Launch ---
LOGS=.musica1_cache/logs
mkdir -p "$LOGS"
PIDS=()
cleanup() { [ ${#PIDS[@]} -gt 0 ] && kill "${PIDS[@]}" 2>/dev/null; PIDS=(); }
trap 'trap - INT TERM; echo; echo "  Stopping..."; cleanup; exit 0' INT TERM

port_open() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
wait_port() {  # wait_port <port> <seconds>
  local end=$((SECONDS + $2))
  while [ $SECONDS -lt $end ]; do port_open "$1" && return 0; sleep 0.5; done
  return 1
}

if [ -z "$NO_GRADIO" ]; then
  if port_open 7860; then echo "  [WARN] Port 7860 is already in use - assuming Gradio is already running."
  else uv run python run_gradio.py >"$LOGS/gradio.log" 2>&1 & PIDS+=($!); fi
fi
if port_open 8000; then echo "  [WARN] Port 8000 is already in use - assuming Composer is already running."
else uv run python -m composer.server.app >"$LOGS/composer-console.log" 2>&1 & PIDS+=($!); fi

if [ -n "$WANT_ACE_MUSIC" ]; then
  if command -v acemusic >/dev/null 2>&1; then
    echo "  Starting ACE Music (low-VRAM mode)..."
    ACEMUSIC_LOW_VRAM=1 acemusic service start >"$LOGS/ace_music.log" 2>&1 &
  else
    echo "  [WARN] acemusic not found on PATH: start ACE Music from the Generate panel or see the README."
  fi
fi

echo "  Waiting for Composer on port 8000..."
if ! wait_port 8000 90; then
  echo "  [ERROR] Composer did not start within 90 s - see $LOGS/composer-console.log and $LOGS/composer.log"
  cleanup; exit 1
fi
echo "  Composer ready:  http://127.0.0.1:8000"
echo "  Composer log:    $LOGS/composer.log (Help > Copy diagnostics in the app)"
if [ -z "$NO_GRADIO" ]; then
  echo "  Waiting for Gradio on port 7860 (loading the model can take a few minutes)..."
  if wait_port 7860 600; then echo "  Gradio ready:    http://127.0.0.1:7860 (log: $LOGS/gradio.log)"
  else echo "  [ERROR] Gradio did not start within 10 min - see $LOGS/gradio.log. Composer still works."; fi
fi
echo
echo "  Running. Press Ctrl+C to stop."
wait
