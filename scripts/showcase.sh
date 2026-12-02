#!/usr/bin/env bash
# Record the comparison, one run at a time (no two agents share the machine):
#   1) LLM only  2) LLM + Lordstar harness — same seed, a freshly generated world for each, the bot's view recorded.
# Then open http://localhost:4000 to watch both side by side.
# Usage: scripts/showcase.sh [task=pickaxe|house] [seed=2024] [time-limit-s]
# SAY="ghar chhodo, chota sa castle banao" SAY_AT=25 : tell BOTH agents the same thing at the same second of their run
# (a fair test of the mid-game change: the model alone gets the words too, as text).
set -euo pipefail
cd "$(dirname "$0")/.."
if ! command -v node >/dev/null 2>&1 && [ -x "$HOME/.local/node/bin/node" ]; then export PATH="$HOME/.local/node/bin:$PATH"; fi

TASK="${1:-pickaxe}"
SEED="${2:-2024}"
LIMIT="${3:-$([ "$TASK" = house ] && echo 420 || echo 300)}"
OUT="runs/showcase"
mkdir -p "$OUT"
PORT="${DASHBOARD_PORT:-4000}"

curl -s -m 2 -f "${OLLAMA_HOST:-http://localhost:11434}/api/tags" | grep -q '"qwen3.5:9b"' || { echo "Ollama is not running or the model qwen3.5:9b is missing (open the Ollama app)." >&2; exit 1; }

# this launcher owns the world from the first reset to the end of the second run
source server/lease.sh
lease_acquire

# A pair is only "done" when BOTH runs finished and saved a complete video; otherwise say which one failed.
IDS=()
for MODE in naive harness; do
  echo "==== ${MODE}: resetting world (seed ${SEED}) ===="
  bash server/reset-world.sh "$SEED"
  echo "==== ${MODE}: running (${TASK}, ${LIMIT}s limit, recording) ===="
  before="$(ls -1 "$OUT" 2>/dev/null | grep "^${MODE}-" || true)"
  SAY_PID=""
  if [ -n "${SAY:-}" ]; then
    # wait for THIS run's log to start (t = 0), then SAY_AT seconds of run time, then say it, but only while this
    # run is still playing (the sender is also killed when the run exits, so it can never reach the next agent)
    ( new=""
      for _ in $(seq 1 240); do
        new="$(comm -13 <(echo "$before") <(ls -1 "$OUT" 2>/dev/null | grep "^${MODE}-" || true) | tail -1)"
        [ -n "$new" ] && grep -q run_start "$OUT/$new/events.jsonl" 2>/dev/null && break
        sleep 0.5
      done
      [ -n "$new" ] || exit 0
      sleep "${SAY_AT:-25}"
      grep -q '"type":"run_end"' "$OUT/$new/events.jsonl" && { echo "the ${MODE} run ended before SAY_AT; nothing said" >&2; exit 0; }
      node scripts/say.js "$SAY" || true ) &
    SAY_PID=$!
  fi
  VIEWER_MODE=first node src/run.js --mode "$MODE" --task "$TASK" --seed "$SEED" --run-index 1 \
    --time-limit-s "$LIMIT" --viewer-port 3007 --record --runs-dir "$OUT"
  [ -n "$SAY_PID" ] && { kill "$SAY_PID" 2>/dev/null || true; wait "$SAY_PID" 2>/dev/null || true; }
  id="$(comm -13 <(echo "$before") <(ls -1 "$OUT" | grep "^${MODE}-") | tail -1)"
  [ -n "$id" ] || { echo "the ${MODE} run left no run folder in $OUT" >&2; exit 1; }
  tail -1 "$OUT/$id/events.jsonl" | grep -q '"type":"run_end"' || { echo "the ${MODE} run $id did not finish its log" >&2; exit 1; }
  grep -q '"reason":"aborted"' <(tail -1 "$OUT/$id/events.jsonl") && { echo "the ${MODE} run $id aborted (infrastructure problem); record again" >&2; exit 1; }
  [ -s "$OUT/$id/view.webm" ] && [ -f "$OUT/$id/view.json" ] && ! grep -q '"incomplete"' "$OUT/$id/view.json" \
    || { echo "the ${MODE} run $id has no complete video; record again" >&2; exit 1; }
  # a SAY pair is only fair if each run heard the instruction exactly once
  if [ -n "${SAY:-}" ] && [ "$(grep -c '"type":"instruction"' "$OUT/$id/events.jsonl")" != 1 ]; then
    echo "the ${MODE} run $id did not hear the instruction exactly once; record again (or raise the time limit / lower SAY_AT)" >&2; exit 1
  fi
  IDS+=("$id")
done

source scripts/dashboard-up.sh
dashboard_up "$OUT" "$PORT"
URL="http://localhost:$PORT/?task=$TASK"
echo "Done: ${IDS[0]} vs ${IDS[1]}. Watch both side by side: $URL"
command -v open >/dev/null 2>&1 && open "$URL" || true
