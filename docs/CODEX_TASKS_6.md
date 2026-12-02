# Codex round 6 — the house task in `eval/` and the classic dashboard

Setup (terminal):

```bash
cd ~/Lordstar-codex && git fetch origin && git checkout -b codex/house-task origin/main
```

---

Lordstar now has a second task: `--task house`, a 5x5 cottage the bot builds (12 log pillars, 66 planks, 3 windows, a
pyramid roof, a door; 79 blocks, each read back from the world). The contract is already in `docs/EVENTS.md` (read the
`milestone` and `run_start` sections first). Today `eval/validate-events.js` rejects every house run, and `eval/summarize.js`
would score a house run against the pickaxe ladder. This round makes `eval/` task-aware. Same rules as `AGENTS.md`: you own
`dashboard/` and `eval/`; do not touch `src/` or `server/`. Offline only, `node --test`, fixtures say `synthetic: true`.

Note: `dashboard/public/watch*.js`, `watch.css`, `watch.html`, `dashboard/watch.test.js` and the `/api/recorded`,
`/api/run/<id>/events`, `/api/run/<id>/video` routes in `dashboard/server.js` were added by Claude on the user's request
(the side-by-side video compare page at `/`). They are yours now; keep their tests green.

## What is new in the event log (all optional, absent on pickaxe runs)
- `run_start.task`: `"pickaxe"` (also when absent) or `"house"`. `run_start.started_at`: epoch ms of t = 0.
- Milestone names for the house task: `house_materials`, `house_foundation`, `house_walls`, `house_roof`, `house_door`.
- The **core six depend on the task**:
  - pickaxe: `log, planks, crafting_table, wooden_pickaxe, cobblestone, stone_pickaxe` (unchanged)
  - house: `log, planks, house_materials, house_walls, house_roof, house_door`
  A house run also emits non-core milestones (`crafting_table`, `house_foundation`), so `milestones_reached` can be 8.
- `action_result.built`: `{placed, total}` (integers, `placed <= total`) on `build` actions.
- `decision.repaired`: `{from: action, note: string}` (the harness fixed a detail of the model's move).
  `decision.think_ahead`: `true` when the decision was asked while the previous action was still running.

## Task A — Validator (`eval/validate-events.js`)
1. Append the five house names to `MILESTONES` (keep the pickaxe order first so `MILESTONES.slice(0, 6)` still means the
   pickaxe core for old callers). Export `TASKS = ['pickaxe', 'house']` and `coreFor(task)` returning the core six above
   (`undefined`/absent task = pickaxe). Keep exporting `CORE_MILESTONES` (= pickaxe core) for compatibility.
2. `run_start`: validate `task` as optional `oneOf(TASKS)` and `started_at` as optional non-negative integer.
3. The "completed run must contain all core milestone events" check uses `coreFor(start.task)`.
4. A house milestone in a pickaxe run (or the reverse) is still a valid event, but must not count towards the other task's core.
5. Validate the optional `action_result.built`, `decision.repaired` and `decision.think_ahead` shapes when present.
6. Tests with hand-made fixtures: a valid completed house run; a completed house run missing `house_door` (rejected);
   a pickaxe run unchanged by all of this; bad `task` value (rejected); `built.placed > built.total` (rejected).

## Task B — Summaries and reports (`eval/summarize.js`, `eval/report.js`, `eval/run-matrix.js`)
1. `summarize` reads `run_start.task` and scores each run against `coreFor(task)`: core reached, time to core, late
   completion. Never average a house run with a pickaxe run: group results by task first (then by mode/variant).
2. `report.md` / `report.json`: one table per task, the task name in each heading ("Stone pickaxe" / "Cottage"), and `n`
   per row as today. The pitch numbers (`eval/pitch-numbers.js`) stay pickaxe-only unless a house batch is passed in.
3. `run-matrix.js`: a `--task <pickaxe|house>` option, passed to every child (`src/run.js --task ...`), part of the
   suggested batch folder name, printed by `--dry-run`. Default `pickaxe`. The house task needs `--time-limit-s 420`.

## Task C — Classic dashboard (`/classic`)
The classic views assume the pickaxe ladder. Either show a house run with its own six rungs (labels: Wood, Planks,
All wood, Walls, Roof, Door; and `built.placed/built.total` blocks), or leave house runs out of its pickers with a one-line
note. Do not change `/` (the compare page) beyond keeping its tests green.

## Done when
`npm test` is green, `node eval/validate-events.js runs/showcase` (on a machine that has those runs) reports every house
run valid, and a summary of a mixed folder prints separate pickaxe and cottage tables. Push the branch and tell the user.
