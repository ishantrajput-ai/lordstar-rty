#!/usr/bin/env bash
# One-command live demo.  Usage: scripts/demo.sh [seed] [run-index] [time-limit-s]
# Checks the machine, starts Ollama if needed, resets the Minecraft world, starts the dashboard, opens it in your
# browser and runs the harness agent with the bot's first-person view on port 3007 (embedded in the dashboard).
# Everything runs offline.   live dashboard: http://localhost:${DASHBOARD_PORT:-4000}/classic   bot's view: http://localhost:3007
# Record the browser window with macOS screen recording (Cmd+Shift+5) while this runs.
# FORCE=1 skips the preflight gate. NO_OPEN=1 does not open a browser window.
set -euo pipefail
cd "$(dirname "$0")/.."

# find node: whatever is on PATH, else the copy our setup notes install under ~/.local/node
if ! command -v node >/dev/null 2>&1 && [ -x "$HOME/.local/node/bin/node" ]; then export PATH="$HOME/.local/node/bin:$PATH"; fi
command -v node >/dev/null 2>&1 || { echo "Node.js 22+ is required (https://nodejs.org). See README > Setup." >&2; exit 1; }

SEED="${1:-2024}"
IDX="${2:-1}"
LIMIT="${3:-300}"
PORT="${DASHBOARD_PORT:-4000}"
OLLAMA="${OLLAMA_HOST:-http://localhost:11434}"

[ -f server/server.jar ] && [ -f server/eula.txt ] || { echo "Minecraft server missing. Run: npm run get-server" >&2; exit 1; }

# the model server: start it if it is not answering
if ! curl -s -m 2 "$OLLAMA/api/tags" >/dev/null 2>&1; then
  echo "Ollama is not running; starting it..."
  if command -v open >/dev/null 2>&1 && [ -d /Applications/Ollama.app ]; then open -a Ollama; else nohup ollama serve >/tmp/ollama-serve.log 2>&1 & fi
  for _ in $(seq 1 30); do curl -s -m 2 "$OLLAMA/api/tags" >/dev/null 2>&1 && break; sleep 1; done
  curl -s -m 2 "$OLLAMA/api/tags" >/dev/null 2>&1 || { echo "Could not reach Ollama at $OLLAMA" >&2; exit 1; }
fi

echo "---- preflight ----"
if ! node eval/preflight.js; then
  if [ "${FORCE:-0}" != "1" ]; then echo "Fix the red lines above (or run with FORCE=1)." >&2; exit 1; fi
fi
echo "-------------------"

# this launcher owns the world from the reset to the end of the run
source server/lease.sh
lease_acquire
bash server/reset-world.sh "$SEED"

# the live view (bot's eyes + scoreboard) is the classic dashboard; "/" only replays recordings
source scripts/dashboard-up.sh
dashboard_up runs "$PORT"
URL="http://localhost:$PORT/classic"
if [ "${NO_OPEN:-0}" != "1" ] && command -v open >/dev/null 2>&1; then open "$URL"; else echo "Open $URL in a browser."; fi

echo "Starting the agent (harness, attempt $IDX, seed $SEED, ${LIMIT}s limit)..."
VIEWER_MODE=first node src/run.js --mode harness --seed "$SEED" --run-index "$IDX" --time-limit-s "$LIMIT" --viewer-port 3007
echo
echo "Run finished. The dashboard is still up at $URL (stop it with: pkill -f dashboard/server.js; bash server/stop.sh)"
