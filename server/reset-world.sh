#!/usr/bin/env bash
# Usage: server/reset-world.sh <seed>
# Stops any running server, wipes the world, regenerates it from <seed>, starts the server
# in the background and returns once it is accepting players. Needs server/eula.txt (eula=true).
# Safety: the world is only deleted after the old Java process is confirmed gone and port 25565 is free.
set -euo pipefail
cd "$(dirname "$0")"
SEED="${1:-42}"

# prerequisites first, before touching anything that is running
if ! grep -q '^eula=true' eula.txt 2>/dev/null; then
  echo "eula.txt missing or not accepted (see https://aka.ms/MinecraftEULA)" >&2
  exit 1
fi
[ -f server.jar ] || { echo "server.jar missing" >&2; exit 1; }

# the world belongs to whichever launcher holds the lease (server/lease.sh): never wipe someone else's world
if [ -f .lease/pid ]; then
  owner="$(cat .lease/pid)"
  if kill -0 "$owner" 2>/dev/null && [ "$owner" != "${LORDSTAR_LEASE_PID:-}" ]; then
    echo "the world is leased to another Lordstar launcher (pid $owner); refusing to reset it" >&2
    exit 1
  fi
fi

# Stop the old server and make sure nothing holds the game port, before every deletion (also on retries).
stop_and_check() {
  if ! ./stop.sh >/dev/null; then
    echo "the old server could not be stopped; refusing to delete the world" >&2
    exit 1
  fi
  if lsof -ti tcp:25565 >/dev/null 2>&1; then
    echo "port 25565 is held by another process ($(lsof -ti tcp:25565 | head -1)); refusing to continue" >&2
    exit 1
  fi
}
stop_and_check

sed "s/__SEED__/${SEED}/" server.properties.template > server.properties

# World generation occasionally crashes a worker thread ("Missing Palette entry") and the server hangs at the
# spawn area. Detect that (or a timeout), wipe and try again, up to three times.
for attempt in 1 2 3; do
  [ "$attempt" = 1 ] || stop_and_check
  rm -rf world logs
  : > server.out
  nohup java -Xms512M -Xmx1G -jar server.jar nogui > server.out 2>&1 &
  echo $! > server.pid
  for _ in $(seq 1 120); do
    if grep -q 'Done (' server.out 2>/dev/null; then echo "server ready (seed ${SEED}, pid $(cat server.pid))"; exit 0; fi
    kill -0 "$(cat server.pid)" 2>/dev/null || break
    grep -q 'Caught exception in thread' server.out 2>/dev/null && break
    sleep 1
  done
  echo "server start attempt ${attempt} failed:" >&2
  grep -m1 -A1 'Caught exception' server.out >&2 || tail -5 server.out >&2
done
echo "server did not start after 3 attempts" >&2
./stop.sh >/dev/null || echo "and it could not be stopped: see server/server.pid" >&2
exit 1
