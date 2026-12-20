#!/usr/bin/env bash
set -e

start_supervisor() {
  if ! pgrep -f "scripts/codespace-start.js" >/dev/null 2>&1; then
    cd /app
    setsid node /app/scripts/codespace-start.js </dev/null >>/tmp/ipad4-cloud-browser.log 2>&1 &
  fi
}

start_supervisor

if [ "${1:-}" = "--ensure-daemon" ]; then
  exit 0
fi

if [ $# -eq 0 ]; then
  exec sleep infinity
fi

exec "$@"
