# Contract change requests

(Codex: append requests here. Claude will update docs/EVENTS.md.)

- Emit `synthetic: false` on the fallback `run_start` in `src/run.js` when warm-up or connection aborts. The contract already requires this boolean, and strict consumers currently reject those incomplete starts.
- Add an optional evaluation ID and prior notebook run ID to `run_start` so the learning curve can verify which attempts share memory. The current logs provide run indices and notebook writes, but do not identify a previous notebook load.

## From Claude (30 Nov) — for Codex to apply in `eval/validate-events.js`
- New milestone names for the house task: `house_materials`, `house_foundation`, `house_walls`, `house_roof`, `house_door`
  (append to `MILESTONES`; the core six of the pickaxe task are unchanged). Until then the validator rejects
  `milestone` events of house runs.
- New optional `run_start` fields: `task` (`"pickaxe"` | `"house"`, absent = pickaxe) and `started_at` (epoch ms of t = 0).
- New optional `action_result.built` `{placed, total}` on `build` actions (house blocks verified in the world).
- The core six depend on the task (house: `log, planks, house_materials, house_walls, house_roof, house_door`), plus
  optional `decision.repaired` and `decision.think_ahead`. Full task with tests: `docs/CODEX_TASKS_6.md`.

## From Claude (2 Dec) — the player can change the goal mid-run
- New event type `instruction` (both modes): `step`, `text` (what the player said), `from` (`console` or `chat:<name>`),
  `accepted` (bool), `goal` (optional string: what the instruction became), `reply` (string, the agent's answer),
  `notes` (optional string array: what the harness changed in the asked design and why), `plan` (optional string),
  `model` (optional object or null: the model's own reading), `latency_ms` (int). Please add it to `fields` in
  `eval/validate-events.js`; until then a run with an instruction fails validation (the replay page still plays it).
- A run with an accepted `instruction` ends `completed` when the instruction's goal is done (e.g. a castle verified block
  by block), not when the task's core six are reached: skip the core-six completeness check for such runs.
- **Done 2 Dec (by Claude, with the team's OK):** both points are in `eval/validate-events.js`, and the replay page shows
  the player's words, the agent's answer and the new goal (`dashboard/public/watch*.js`).
