#!/usr/bin/env bash
# Final measurement session (about 65 minutes, unattended). It WAITS until the latency-hurting apps are closed,
# lets the machine settle, then runs three batches on the same seed, one after another:
#   1. final-full         naive x3 + full harness x3 (interleaved so machine drift cannot favour one mode)
#   2. final-plan-only    harness ablation: recipe plan only (no vetoes / verification feedback / stuck recovery / notebook)
#   3. final-no-planner   harness ablation: guard without recipe knowledge or plan
# Usage: scripts/final-eval.sh [seed]     Output: runs/final-*/  and a log in /tmp/final-eval.log
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/node/bin:$PATH"
SEED="${1:-2024}"
LOG=/tmp/final-eval.log
heavy() { pgrep -if 'Google Chrome|Codex\.app|ChatGPT\.app' >/dev/null; }

echo "[$(date +%H:%M:%S)] waiting for Chrome / Codex / ChatGPT to be closed (up to 60 min)" | tee "$LOG"
waited=0
while heavy; do
  sleep 10; waited=$((waited + 10))
  if [ "$waited" -ge 3600 ]; then echo "gave up waiting: heavy apps still open" | tee -a "$LOG"; exit 2; fi
done
echo "[$(date +%H:%M:%S)] apps closed; letting the machine settle for 45 s" | tee -a "$LOG"
sleep 45
if heavy; then echo "an app was reopened during settling; aborting so the numbers stay clean" | tee -a "$LOG"; exit 3; fi
node eval/preflight.js 2>&1 | tee -a "$LOG" | head -14

# Each batch writes its own results folder; the combined comparison is published only if all three succeeded.
FAILED=0
run() {
  local name="$1"
  shift
  echo "[$(date +%H:%M:%S)] START $name" | tee -a "$LOG"
  local rc=0
  node eval/run-matrix.js "$@" --out-dir "$name" --results-dir "results/$name" >> "$LOG" 2>&1 || rc=$?
  echo "[$(date +%H:%M:%S)] END $name (exit $rc)" | tee -a "$LOG"
  [ "$rc" = 0 ] || FAILED=1
}
# a fresh set of folders for every invocation: a repeat never pulls an earlier session's runs into today's sample
S="$(date +%Y%m%dT%H%M%S)"
run "final-full-$S"        --naive 3 --harness 3 --seed "$SEED" --time-limit-s 300 --interleave
run "final-plan-only-$S"   --naive 0 --harness 3 --seed "$SEED" --time-limit-s 300 --variant plan-only
run "final-no-planner-$S"  --naive 0 --harness 3 --seed "$SEED" --time-limit-s 300 --variant no-planner
bash server/stop.sh >> "$LOG" 2>&1 || true
if [ "$FAILED" != 0 ]; then
  echo "[$(date +%H:%M:%S)] FAILED: at least one batch did not validate; results/ was NOT updated (see $LOG)" | tee -a "$LOG"
  exit 1
fi
node eval/summarize.js "runs/final-full-$S" "runs/final-plan-only-$S" "runs/final-no-planner-$S" --out results >> "$LOG" 2>&1 \
  && node eval/report.js results/summary.json >> "$LOG" 2>&1 \
  || { echo "[$(date +%H:%M:%S)] FAILED to publish the combined results" | tee -a "$LOG"; exit 1; }
echo "[$(date +%H:%M:%S)] ALL DONE: results/ holds the combined comparison of the three batches" | tee -a "$LOG"
