#!/usr/bin/env bash
# Source this, then: dashboard_up <runs-dir> <port>
# Starts the dashboard for <runs-dir> on <port>, or reuses one that is already there, but only if it really is a
# Lordstar dashboard serving that same folder (asked via /api/whoami). Anything else on the port is an error.
dashboard_up() {
  local dir port want got
  dir="$1"; port="$2"
  want="$(cd "$dir" && pwd -P)"
  if lsof -ti "tcp:$port" >/dev/null 2>&1; then
    got="$(curl -s -m 2 "http://localhost:$port/api/whoami" | sed -n 's/.*"runs_dir":"\([^"]*\)".*/\1/p')"
    if [ -n "$got" ] && [ "$(cd "$got" 2>/dev/null && pwd -P)" = "$want" ]; then return 0; fi
    echo "port $port is in use by something else (not the Lordstar dashboard for $dir). Stop it or set DASHBOARD_PORT." >&2
    return 1
  fi
  nohup node dashboard/server.js --runs-dir "$dir" --port "$port" > /tmp/lordstar-dashboard.log 2>&1 &
  for _ in $(seq 1 20); do
    curl -s -m 1 "http://localhost:$port/api/whoami" | grep -q lordstar-dashboard && return 0
    sleep 0.5
  done
  echo "the dashboard did not start (see /tmp/lordstar-dashboard.log)" >&2
  return 1
}
