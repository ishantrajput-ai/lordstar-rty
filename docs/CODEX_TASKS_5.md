# Codex round 5 — measurement hygiene, matrix safety, demo-day preflight

Setup (terminal):

```bash
cd ~/Lordstar-codex && git fetch origin && git checkout -b codex/hygiene-and-preflight origin/main
```

---

Your adversarial review (`docs/REVIEW_FINDINGS.md`) was excellent and is merged. I am fixing the `src/`/`server/` items myself
(viewer-port crash, reset-world safety, exclusive log creation). This round is the part of your review that lives in
`eval/` and `dashboard/`, plus demo-day tooling. Same rules as `AGENTS.md`: you own `dashboard/` and `eval/` (and may edit
`docs/PITCH.md`); do not touch `src/` or `server/`. Offline only, `node --test`, never present synthetic data as real, always show n.

## Real data you can use now
`runs/` on my machine has several real batches (seed 42 and seed 2024). They are NOT committed. Write your tests against small
hand-made event fixtures; verify against real data only if you have it locally.

## Task A — Measurement hygiene (your findings 3, 9, 10, 11, 13)
1. **In-budget rule, both modes:** in `eval/summarize.js` count a milestone only if `event.t <= time_limit_s * 1000`.
   A core-six that completes after the budget is reported separately as "late (excluded)", never as a completion. Apply to
   Naive and Lordstar identically. Show the late count in `report.md`/`report.json` when it is non-zero.
2. **Validator:** a run with `reason: "completed"` must contain all six core milestone events, and `milestones_reached` must equal
   the number of distinct milestone events. Add tests with a crafted log where they disagree.
3. **Honest labels** everywhere (dashboard + report): "Actions blocked" → "Bad proposals vetoed" ; "Stuck events" → "Stuck detections";
   add "Unique flagged steps" (distinct step numbers with at least one `failure`) next to the raw failure count.
   Add a footnote wherever `handled` is shown: "handled = the harness detected it; this does not prove it recovered".
4. Keep `decision.source` mix labelled "Source of the final move" (not "LLM calls").

## Task B — Matrix runner safety (finding 5, 14)
1. Validate each child run **immediately** after it exits; if invalid, record it as an infrastructure failure and continue.
2. Watchdog: kill a child that runs longer than `time_limit_s + 180` seconds; record it as infrastructure failure.
3. Exit non-zero if any child was invalid or killed. Write `results/*` only after the whole batch validated, and include the
   batch folder name as `batch` in `report.json`; show it on the Results view and in `report.md`.
4. `--interleave` option: run order naive, harness, naive, harness… (harness attempt numbers still 1..n in order, because
   the notebook carries between them). Default stays naive-first.
5. `--variant <name>` option: pass `--variant <name>` to **harness children only** (the agent flag lands in `src/` soon).
   Put the variant in the batch folder name suggestion in the usage text.
6. `--dry-run` must print all of this.

## Task C — Ablation reporting (new, small)
`run_start.variant` (optional string) is now in `docs/EVENTS.md`. Teach the validator to accept it, `summarize` to group by
`variant` (absent = "full"), and the "harness + result" view to show an **Ablation table** only when runs with a variant
exist: rows = Naive, full Lordstar, each variant; columns = core six reached (x/n), mean core milestones (x/6), mean time to core
six. Show an amber "preliminary" chip when any row has n < 3. Never invent a variant row.

## Task D — Demo-day preflight (`npm run preflight`)
Create `eval/preflight.js` (+ tests for the pure check functions) that prints a green/red checklist and exits non-zero on any red:
- Node >= 20; `java -version` >= 17; `ollama` reachable at `OLLAMA_HOST` and `OLLAMA_MODEL` listed in `/api/tags`.
- Ports free: 25565 (unless our own server is already running), 3007, 4000.
- `server/server.jar` and `server/eula.txt` exist; free disk > 2 GB.
- Memory: parse `vm_stat`/`sysctl vm.swapusage` on macOS; **amber** if swap used > 3 GB, red if > 5 GB (with the advice
  "quit heavy apps: swap makes the 9B model 2-3x slower").
- **Silent-mode check:** list running apps that hurt latency (`Codex`, `ChatGPT`, `Google Chrome` with many helpers, Slack, Zoom,
  Spotify, Docker) and print "quit these before the live run". Amber, not red.
- Optional `--latency`: one timed Ollama call with a ~200-token prompt; green < 2.5 s, amber 2.5–4 s, red > 4 s.
- Print the exact three commands to start the server, the agent (with `--viewer-port 3007`) and the dashboard.
Keep it dependency-free and read-only.

## Task E — Pitch honesty pass (`docs/PITCH.md`)
After my final batch lands I will give you the numbers. For now restructure so numbers are filled from `results/report.json`
(a small `eval/pitch-numbers.js` that prints the sentences with real values would be ideal). Also:
1. Replace any claim that memory makes runs faster. Our data does not support it. What we can say, if the data shows it, is
   "later attempts proposed fewer blocked moves" — compute that from `verification` with `phase: "pre"` per attempt.
2. Add a "What we would do with more time" list: ablations (planner alone, no verifier, no notebook), new held-out seeds,
   larger model, iron tools.
3. Make the fairness answer list the asymmetries from your finding 8 in plain words.

## Definition of done
`npm test` green; `npm run preflight` works on this Mac; `node eval/run-matrix.js --dry-run --interleave --variant no-planner`
prints the plan; dashboard still works with 0, 1 and 6 runs. Push `codex/hygiene-and-preflight` and stop.
