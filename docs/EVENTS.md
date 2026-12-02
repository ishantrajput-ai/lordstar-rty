# Events contract (v1)

This is the **only** interface between the agent (`src/`) and everything that
reads its output (`dashboard/`, `eval/`). Change it only via `docs/CONTRACT_REQUESTS.md`.

Every run writes **one JSON object per line** to `runs/<run_id>/events.jsonl`.
Fixtures (synthetic, for development only) live in `fixtures/runs/<run_id>/events.jsonl`.

`run_id` format: `<mode>-<run_index>-<YYYYMMDDTHHMMSS>` e.g. `harness-2-20261201T101500`.

## Common fields (every event)

| field    | type   | notes |
|----------|--------|-------|
| `v`      | int    | always `1` |
| `run_id` | string | matches the folder name |
| `t`      | int    | milliseconds since `run_start` (monotonic, non-decreasing) |
| `type`   | string | one of the types below |

## Event types

### `run_start` (exactly one, first line)
`mode` ("naive" | "harness"), `model` (string), `seed` (int), `run_index` (int ≥ 1,
which attempt this is for the learning curve), `time_limit_s` (int),
`viewer_url` (string, optional), `synthetic` (bool, **true for fixtures only**),
`evaluation_id` (string, optional), `prior_run_id` (string|null, harness only: which run's notebook this attempt loaded),
`variant` (string, optional: ablation name `no-planner` (guard without recipe knowledge) or `plan-only` (recipe plan without vetoes, verification feedback, stuck recovery or notebook); absent = the full harness, and always absent for naive),
`started_at` (int, optional: wall-clock epoch ms of `t = 0`; used to sync a recorded `view.webm`, see `view.json` in the run folder),
`task` (string, optional: `pickaxe` (default when absent) or `house`).

### `state` (once per step)
`step` (int), `pos` {x,y,z}, `health` (0-20), `food` (0-20),
`inventory` { item: count }, `nearby_blocks` { block: count within radius }.

### `decision`
`step`, `source` ("llm" | "reflex" | "curriculum"), `goal` (string),
`action` { name, args }, `latency_ms` (int, time spent deciding), `reason` (short string, optional).
Harness only, optional: `repaired` { from: {name,args}, note } when the harness fixed a detail of the model's move
(wood species, a count smaller than the plan needs) or completed its intent from the inventory (sticks before a
pickaxe, placing the table first); `think_ahead` (true) when the move was decided while the previous action was
still running, from its predicted outcome, and the real outcome matched (`latency_ms` is then only the time the bot
actually waited).

### `action_result`
`step`, `action` { name, args }, `ok` (bool, did the call return without error),
`error` (string, optional), `duration_ms`, `inventory_delta` { item: ±n },
`moved_blocks` (number, distance actually travelled).

### `verification` (harness mode only)
`step`, `verdict` ("effective" | "no_effect" | "partial"), `detail` (string),
`phase` ("pre" | "post", optional).
- `phase: "pre"` — the harness **blocked an action before it ran** (e.g. crafting without ingredients,
  mining stone without a pickaxe). `verdict` is always `no_effect`; no game time was wasted. Show these
  prominently: "Harness blocked X".
- `phase: "post"` — the real inventory/position was compared with what the action should have done.

### `failure`
`step`, `mode`, `detail`, `handled` (bool).
`mode` is exactly one of the five failure modes:

| mode               | meaning |
|--------------------|---------|
| `perception_error` | agent's belief about the world disagreed with the real state |
| `memory_loop`      | same action/state repeated (forgot it already tried this) |
| `latency_stall`    | decision took too long (> 8000 ms) so the world moved on |
| `no_effect_action` | action "succeeded" but changed nothing (no inventory/position change) |
| `no_progress`      | 10+ steps with no new milestone |

**Both modes emit `failure` events** — a passive classifier watches the naive agent
so the comparison is fair. `handled` is `false` in naive mode and `true` when the
harness detected it and acted on it.

### `stuck` (harness mode only)
`step`, `signal` (string, what triggered it), `recovery` (string, what the harness did).
Current values — `signal`: `repeat_no_effect` | `idle_4_steps` | `position_frozen`;
`recovery`: `forbid_and_hint` (ban the repeated action, tell the model) → `explore_reflex` (code walks
to new terrain) → `follow_plan` (code executes the recipe plan, no LLM). Recovery escalates on repeats.

`decision.source` in harness mode: `llm` (model chose, harness approved), `reflex` (code recovery),
`curriculum` (harness took the recipe-plan step because the model stalled or kept proposing blocked actions).

### `memory_write` (harness mode only)
`kind` ("lesson" | "skill" | "fact"), `text` (string), `step`.

### `milestone`
`name` (see list), `step`. Emitted once per milestone, the first time it is true.

Milestones in order: `log`, `planks`, `crafting_table`, `wooden_pickaxe`,
`cobblestone`, `stone_pickaxe`, `furnace`, `iron_ore`, `iron_ingot`, `iron_pickaxe`.
House task (`run_start.task = "house"`, a 5x5 cottage: 12 log pillars, 66 planks, a door; 79 blocks), core six:
`log`, `planks`, `house_materials` (the wood for the whole shell in the bag: planks, plus logs for the pillars),
`house_walls` (frame and walls stand), `house_roof` (the pyramid roof stands), `house_door` (the door hangs: the
house is complete). `house_foundation` (the bottom layer stands) is also emitted but is not core. The world ones are
judged from the real blocks, never from the agent. `action_result.built` `{placed, total}` (optional, `build` only).
The **core six** (the demo goal) are the first six; the rest are stretch.

### `instruction` (optional, any time after run_start)
The player told the agent something mid-run (`npm run say -- "..."` or the in-game chat). `step`, `text`, `from`
(`console` | `chat:<name>`), `accepted` (bool), `goal` (optional: what it became, e.g. "a small castle 5x5: ..."),
`reply` (the agent's answer), `notes` (optional: what the harness changed in the asked design and why), `plan` (optional:
the first plan steps), `model` (optional: the model's own reading, or null when it did not answer), `latency_ms`.
In the harness an accepted instruction replaces the goal: the run ends `completed` when that goal is done (a structure
verified block by block, or the item in the inventory). The model proposes the reading (English or Hinglish: "chota sa
castle banao", "castle rehne do, wapas ghar banao"); the harness checks it against the words and overrules a reading that
keeps what the player is cancelling (`notes` then starts with "reading corrected: ..."). In naive mode the text is only
passed to the model, and the event has `accepted: false` (nothing turns it into a new goal). A refused request leaves
the goal as it was and says so in `reply`.

### `run_end` (exactly one, last line)
`reason` ("completed" | "timeout" | "died" | "aborted"), `milestones_reached` (int),
`steps` (int), `elapsed_ms` (int).

## Agent CLI contract

```
node src/run.js --mode naive|harness --seed <int> --run-id <id>
                [--run-index <n>] [--time-limit-s 300]
                [--runs-dir runs] [--memory-dir memory] [--viewer-port 3007]
```
Exit code 0 even on timeout/death. Last stdout line is a JSON summary
`{"run_id":..., "reason":..., "milestones_reached":..., "elapsed_ms":...}`.

`server/reset-world.sh <seed>` resets the Minecraft world to a fixed seed.
