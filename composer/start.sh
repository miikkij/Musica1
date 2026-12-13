#!/usr/bin/env bash
# Composer only (no Gradio): the root launcher with --no-gradio.
exec "$(dirname "$0")/../start.sh" --no-gradio "$@"
