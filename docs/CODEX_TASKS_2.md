# Codex round 2 — paste this into Codex

Setup (terminal):

```bash
cd ~/Lordstar-codex && git fetch origin && git checkout -b codex/demo-ui origin/main
```

---

Round 1 (validator, summarizer, dashboard, matrix runner) is merged into `main` — nice work. The real agent now exists,
so we move from fixtures to **real runs** and from "works" to "wins the demo". Re-read `AGENTS.md` and `docs/EVENTS.md`
(it changed: `verification.phase`, stuck signals/recoveries, `decision.source`). Same rules: you own `dashboard/` and `eval/`
only, offline only, `node --test`, never present synthetic data as real.

## Hard facts about the real data (so the UI is designed for reality, not fixtures)
- A machine can only run ONE Minecraft run at a time (16 GB RAM, local 9B model), so naive vs harness are **separate
  runs**, not simultaneous. The demo is: left = **recorded** naive run replayed at real speed (clearly labelled
  "Recorded run"), right = **live** harness run. Both must work from the same `events.jsonl` model.
- Real harness decisions take ~1.5 s; actions take 1–40 s; a run is ≤ 300 s.
- Real runs have `synthetic: false`. Show the red SYNTHETIC badge only for `true`.
- Real data is in `runs/`; example real data is NOT committed, so make the UI degrade gracefully with 0, 1 or many runs.

## Task A — Demo screen (highest value)
1. **Compare view = "Recorded vs Live"**: left column is a replay of a chosen finished naive run (use `?replay=1` real
   speed by default, selectable 1×/5×/20×), right column follows the newest harness run live (SSE). A big centre header:
   `NAIVE  3/6`  vs  `LORDSTAR  6/6` milestones (core six), with elapsed timers for both, in a tabular-nums font.
2. **"Harness caught it" feed** on the right: show every `verification` with `phase: "pre"` as a prominent card
   ("Blocked craft(wooden_pickaxe): needs a crafting table nearby — saved a wasted action"), every `stuck` event as
   ("Stuck: repeat_no_effect → forbid_and_hint"), and the next `reflex`/`curriculum` decision with a coloured source badge.
   This is the money shot for judges: make it readable from 5 metres.
3. **Notebook panel**: live list of `memory_write` events grouped by kind (lessons / skills / facts).
4. **Minecraft viewer slot**: embed `run_start.viewer_url` (an `<iframe>` at http://localhost:3007) when present; show a
   neat placeholder when not. The iframe must not break if the viewer is down.
5. **Presenter mode**: press `P` to hide dropdowns/debug and go full-bleed; press `F` for fullscreen; `R` restarts the replay.

## Task B — Failure insight view (the "problem insight" third of the score)
Rework the Failures view so the five modes are explained in plain language with the measured counts and percentages,
naive vs harness, and the "handled" share. Use these labels:
`perception_error` = "Believed something that wasn't true", `memory_loop` = "Forgot it already tried this",
`latency_stall` = "Thought too long; the world moved on", `no_effect_action` = "Assumed it worked; nothing changed",
`no_progress` = "Busy, but not getting anywhere". Add a one-line takeaway computed from the data
(e.g. "Naive wasted 14 of 19 steps; harness 3 of 17"). If there are fewer than 3 real runs per mode, show "n = <runs>" clearly.

## Task C — Learning curve with real data
Learning-curve view: x = harness `run_index` (1,2,3…), y = time to core six (or milestones reached if it never finished),
one dot per real run, plus the lessons/skills/facts learned in each run (from `memory_write`) as a list under the chart.
Never draw a line from fewer than 2 points. Label the axis honestly ("same world seed, memory carried between runs").

## Task D — Results / eval
1. `eval/summarize.js`: when real (non-synthetic) runs exist, **exclude synthetic runs** from `results/summary.*`
   (and say how many were excluded). Add per-mode: `avg_decision_latency_ms`, `pre_blocks` (count of `phase:"pre"`),
   `stuck_events`, `llm_vs_code_decisions` (share of `source` = llm / reflex / curriculum).
2. `eval/run-matrix.js`: add `--viewer-port <n>` pass-through to `src/run.js`, and `--out-dir` so a matrix writes into
   its own folder under `runs/` (the dashboard should still pick it up).
3. Add `eval/report.js` that renders `results/report.md`: a clean two-column table (naive vs harness) that can be pasted
   into slides, with "n = X runs each" and the model name and seed at the top.

## Definition of done
`npm test` green; dashboard works with (a) no runs, (b) fixtures only, (c) one real naive + one real harness run;
no console errors; README "Dashboard" section updated with presenter keys. Push branch `codex/demo-ui` and stop.
Do not touch `src/` or `server/`. If the contract is insufficient, append to `docs/CONTRACT_REQUESTS.md`.
