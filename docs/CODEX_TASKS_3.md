# Codex round 3 — make the demo win

Setup (terminal):

```bash
cd ~/Lordstar-codex && git fetch origin && git checkout -b codex/story-and-polish origin/main
```

---

Round 2 is merged and verified against REAL runs (naive 0/2 completed, harness 2/3 completed). The UI is good.
This round turns it from "a dashboard" into "the whole demo": it must carry the *problem insight* and *results*
by itself so we never depend on slides, and it must be bulletproof on stage.
Same rules as `AGENTS.md`: you own `dashboard/` and `eval/` only, offline only, `node --test`, never present
synthetic data as real, honest numbers with n shown. Do not touch `src/` or `server/`.

## What I saw in the real-data review (fix these first)
1. **Learning-curve chart clipping:** in "Core milestones reached" only one dot is visible; runs at the top of the
   y-axis (6/6) are clipped. Give the axis headroom (0–6 with padding) and show every run as a dot with its value.
2. **Failures view hides the harness's best feature.** Actions the harness *blocked before they ran*
   (`verification` with `phase: "pre"`) never appear as failures, so the comparison undersells it. Add a card above
   the five modes: "Futile actions stopped before they cost anything", count per run for Lordstar vs naive = 0,
   plus `stuck` recoveries per run. Keep wording honest: "blocked" ≠ "failed".
3. **Recorded-vs-Live** works, but when the live run is finished it just shows "Finished run". Add a clear state machine:
   `Waiting for live run` → `LIVE` (pulsing dot) → `FINISHED · 6/6 in 162.7 s`, and on finish animate the
   scoreboard once. The viewer slot must also say "Start the agent with --viewer-port 3007" when there is no URL.

## Task A — "Story" views (keys 4 and 5)
Add two presentation views that read the real data so the numbers are never typed by hand:
- **4 · The problem** — big, simple: "AI agents are smart, but they play badly." Then the five failure modes as five
  cards in plain language, each showing the *measured* naive count per run from real data (e.g. "Believed something
  that wasn't true · 7.5 per run"). One-line caption: "Same model. Same skills. Same text state. Same goal."
- **5 · The harness + result** — left: five rows "problem → what the harness does" (verify before/after every action,
  recipe planner, stuck detector + recovery ladder, persistent notebook, code reflexes). Right: the headline result
  table from `results/summary.json` — completed core six (x/n), mean milestones, mean time-to-core, failures per run,
  actions blocked per run — Naive vs Lordstar, with "n = <runs> each · qwen3.5:9b · seed 42 · 300 s limit" always visible.
  If n < 3 for either mode, show an amber "preliminary" chip. No invented numbers; if data is missing show "—".
Keyboard: `←`/`→` move through views 1–5; `P` presenter mode applies to all views.

## Task B — Bulletproofing (stage conditions)
1. SSE drop/reconnect: show a small amber "Reconnecting…" banner, auto-reconnect with backoff, resume without duplicating events.
2. If `events.jsonl` has a half-written last line while the agent is mid-write, ignore it quietly (already partly handled —
   add a test with a truncated line).
3. A test (`dashboard/offline.test.js`) that fails if any file under `dashboard/public/` references an external
   `http(s)://` URL (except `localhost`/`127.0.0.1` for the viewer iframe).
4. `npm run dashboard` must print the URL and the exact command to start a live run with the viewer:
   `node src/run.js --mode harness --run-index 1 --viewer-port 3007`.
5. Performance: with 6 runs loaded the page must stay under ~5% CPU idle (no layout thrash, no timers faster than 250 ms
   when nothing changes).

## Task C — Contract and report
1. `eval/report.js`: also emit `results/report.json` with exactly the numbers the Story view shows, so the UI and the
   Markdown report can never disagree. Add a test that both are derived from the same function.
2. `eval/validate-events.js`: accept optional `run_start.evaluation_id` (string) and `run_start.prior_run_id` (string|null).
   I am adding them to the agent now (your earlier contract request); the learning-curve view should use them to
   prove which attempt loaded which previous notebook, and warn if `run_index > 1` but `prior_run_id` is missing.

## Definition of done
`npm test` green; with real data loaded all five views render with no console errors; the dashboard works with
0 runs, 1 run and 6 runs; README "Dashboard" section lists the five views and the presenter keys.
Push branch `codex/story-and-polish` and stop.
