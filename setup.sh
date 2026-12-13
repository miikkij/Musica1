#!/usr/bin/env bash
# Musica1 setup for macOS / Linux. Needs only uv: it brings its own Python 3.10.
cd "$(dirname "$0")"
echo
if command -v uv >/dev/null 2>&1; then
  exec uv run --no-project --python 3.10 setup_musica1.py
fi
if command -v python3 >/dev/null 2>&1; then
  exec python3 setup_musica1.py   # it explains how to install uv
fi
echo "  Neither uv nor Python was found. Install uv (it downloads Python itself):"
echo "    curl -LsSf https://astral.sh/uv/install.sh | sh"
[[ "${OSTYPE:-}" == darwin* ]] && echo "    or: brew install uv"
echo "  Then run ./setup.sh again."
exit 1
