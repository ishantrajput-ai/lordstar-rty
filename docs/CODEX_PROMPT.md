# Prompt to paste into Codex (GPT-6.2 Astra)

Setup once (in a terminal, NOT inside this repo folder):

```bash
git clone https://github.com/ishantrajput-ai/lordstar-rty.git ~/Lordstar-codex
cd ~/Lordstar-codex && git checkout -b codex/dashboard
```
Then open `~/Lordstar-codex` in Codex and paste everything below the line.

---

You are the second engineer on **Lordstar**, a 2-day hackathon project (demo on 2 Dec 2026, 3–7 PM IST).
Read these first, fully: `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/EVENTS.md`, `fixtures/make-fixtures.js`.
Obey `AGENTS.md` strictly: you own `dashboard/` and `eval/` only; offline-only (no CDN, no remote fonts);
Node >= 20 ESM; minimal deps; tests with `node --test`; never present fixture data as real.

The agent (written by someone else) will emit `runs/<run_id>/events.jsonl` exactly as in `docs/EVENTS.md`.
Until it exists, develop against `fixtures/runs/*` (run `node fixtures/make-fixtures.js`).
Build in this order, committing after each task and running `npm test`:

## Task 1 — `eval/validate-events.js` + tests
CLI: `node eval/validate-events.js <path-to-events.jsonl | runs-dir>` → validates every line against the contract
(required common fields, enums, one run_start first, one run_end last, `t` non-decreasing, milestone names valid,
failure `mode` in the five allowed values). Export `validateEvents(lines)` returning `{ok, errors[]}`. Exit code 1 on error.

## Task 2 — `eval/summarize.js` (+ tests)
Export pure functions over parsed events: `summarizeRun(events)` → `{run_id, mode, run_index, milestones: [{name, t}],
milestones_reached, core_reached (first six), time_to_core_ms|null, steps, elapsed_ms, failures_by_mode, handled_failures,
llm_calls, avg_latency_ms}` and `compareModes(runs)` → per-mode averages. CLI writes `results/summary.json` and
`results/summary.md` (a clean markdown table: naive vs harness, milestones, time-to-core, failures by mode, learning curve
by run_index). Mark the output "SYNTHETIC" if any input run is synthetic.

## Task 3 — `dashboard/` (the demo screen — make it look premium)
`node dashboard/server.js [--runs-dir runs|fixtures/runs] [--port 4000]` — plain Node `http` server, static front-end
(vanilla JS + hand-rolled SVG charts; zero CDN). Tails `events.jsonl` files and pushes updates over **Server-Sent Events**.
Views (keyboard 1/2/3 to switch, big text, readable from 5 metres on a 1920×1080 projector, dark theme, one accent colour):
1. **Compare (default):** two columns, NAIVE vs LORDSTAR, header line "Same model · same seed · same task".
   Each column: live milestone ladder (10 steps, core six emphasised) with timestamps, live decision feed (last 8:
   source badge llm/reflex/curriculum, action, latency), counters (steps, elapsed, failures), a slot for an `<iframe>`
   of `run_start.viewer_url` (placeholder if absent). Verification / stuck / memory_write events show as small
   "harness caught X" toasts on the Lordstar side only.
2. **Failures:** horizontal bars per failure mode, naive vs harness, with counts and % handled.
3. **Learning curve:** x = run_index, y = time to core six (ms) or milestones reached; plus the notebook
   (memory_write lessons/skills) as a list.
A visible red "SYNTHETIC DATA" badge whenever any loaded run has `synthetic: true`.
Replay mode for fixtures: `?replay=20` plays a finished run at 20× speed; Space pauses.
Auto-pick the latest naive run and the latest harness run; allow choosing runs from a dropdown.
Handle missing/partial/garbled lines without crashing. Keep CPU light (16 GB machine shared with a local LLM).

## Task 4 — `eval/run-matrix.js`
`node eval/run-matrix.js --naive 3 --harness 3 --seed 42 --time-limit-s 300` runs, sequentially, for each run:
`bash server/reset-world.sh <seed>` then `node src/run.js --mode <m> --seed <seed> --run-id <id> --run-index <i>`
(CLI contract is at the bottom of `docs/EVENTS.md`; those scripts are being written by someone else — mock them
with a `--dry-run` flag that prints the commands). After all runs: validate events, then summarize.
Harness run_index must increase 1,2,3… because memory persists between them; naive runs always run_index 1..n independently.

## Definition of done
`npm test` green; `npm run fixtures && npm run dashboard` shows all three views against the fixtures with no console errors;
README gets a short "Dashboard" section. Push branch `codex/dashboard` and stop — do not touch `src/` or `server/`.
If the contract is insufficient, append to `docs/CONTRACT_REQUESTS.md` instead of changing it.
