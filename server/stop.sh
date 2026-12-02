#!/usr/bin/env bash
# Stops the server started by reset-world.sh and WAITS until it has really exited (so a following reset
# never deletes a world a live Java process is still writing). Exits non-zero if it cannot stop it; the PID file
# is then kept, so nothing downstream mistakes a live server for a stopped one.
# Ownership: the PID must be a Java process running server.jar FROM THIS DIRECTORY (another checkout's server,
# or an unrelated process that reused the PID, is never touched).
cd "$(dirname "$0")"
HERE="$(pwd -P)"

ours() {
  local pid="$1" cwd
  ps -p "$pid" -o command= 2>/dev/null | grep -q 'server.jar' || return 1
  cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1)"
  [ -n "$cwd" ] && [ "$(cd "$cwd" 2>/dev/null && pwd -P)" = "$HERE" ]
}

if [ -f server.pid ]; then
  pid="$(cat server.pid)"
  if kill -0 "$pid" 2>/dev/null; then
    if ours "$pid"; then
      echo "stopping server $pid"
      kill "$pid"
      for _ in $(seq 1 40); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
      if kill -0 "$pid" 2>/dev/null; then
        echo "server did not exit in time; forcing" >&2
        kill -9 "$pid" 2>/dev/null || true
        sleep 3
      fi
      if kill -0 "$pid" 2>/dev/null; then echo "could not stop server $pid" >&2; exit 1; fi
    else
      echo "pid $pid is not this checkout's server; leaving it alone" >&2
    fi
  fi
  rm -f server.pid
fi
exit 0
