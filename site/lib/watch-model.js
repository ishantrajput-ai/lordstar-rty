// Pure functions behind watch.html: what each side shows at run time `t` (ms since run_start).
// No DOM here, so it is unit-tested in dashboard/watch.test.js.

export const CORE = ['log', 'planks', 'crafting_table', 'wooden_pickaxe', 'cobblestone', 'stone_pickaxe'];
export const HOUSE_CORE = ['log', 'planks', 'house_materials', 'house_walls', 'house_roof', 'house_door'];
export const CORE_LABEL = {
  log: 'Wood', planks: 'Planks', crafting_table: 'Table', wooden_pickaxe: 'Wood pickaxe', cobblestone: 'Stone', stone_pickaxe: 'Stone pickaxe',
  house_materials: 'All wood', house_foundation: 'Foundation', house_walls: 'Walls', house_roof: 'Roof', house_door: 'Door',
};
export const coreFor = (start) => (start?.task === 'house' ? HOUSE_CORE : CORE);
export const goalFor = (start) => (start?.task === 'house' ? 'a wooden cottage' : 'stone pickaxe');
export const FAILURE_LABEL = {
  perception_error: 'Believed something untrue',
  memory_loop: 'Repeated a failed move',
  latency_stall: 'Froze while thinking',
  no_effect_action: 'Did nothing, thought it worked',
  no_progress: 'Busy, no progress',
};
const STAMP_MS = 2600;
const INSTRUCTION_MS = 12000; // what the player said and the agent's answer stay up long enough to read

/** "a small castle 5x5: ..." -> "Castle built"; "the 5x5 cottage" -> "House built"; an item -> "Goal done". */
export function doneLabel(goal = '') {
  if (/castle/i.test(goal)) return 'Castle built';
  if (/cottage|house/i.test(goal)) return 'House built';
  return 'Goal done';
}

export function sideLabel(start) {
  if (!start) return '';
  if (start.mode === 'naive') return 'LLM only';
  if (start.variant) return `LLM + partial harness (${start.variant})`;
  return 'LLM + Lordstar harness';
}

export function actionText(action) {
  if (!action) return '';
  const a = action.args || {};
  const what = a.item || a.block || a.direction || '';
  const n = a.count && a.count > 1 ? ` ×${a.count}` : '';
  return `${action.name} ${String(what).replaceAll('_', ' ')}${n}`.trim();
}

/** Everything the panel needs at time t. `events` must be in file order. */
export function frameAt(events, t) {
  const start = events[0]?.type === 'run_start' ? events[0] : null;
  const end = events.find((e) => e.type === 'run_end') || null;
  const core = coreFor(start);
  const out = {
    core,
    goal: goalFor(start),
    taskGoal: start ? goalFor(start) : null,
    label: sideLabel(start),
    mode: start?.mode,
    reached: [],
    instruction: null,
    unmet: null,
    decision: null,
    thinking: false,
    stamp: null,
    caught: 0,
    mistakes: 0,
    step: 0,
    ended: end && t >= end.t ? end : null,
    durationMs: end ? end.t : events.at(-1)?.t ?? 0,
  };
  // a milestone counts only inside the time budget (the evaluator's rule): a late one is never shown as reached
  const budgetMs = start?.time_limit_s ? start.time_limit_s * 1000 : Infinity;
  let lastStateStep = 0;
  for (const e of events) {
    if (e.t > t) break;
    if (e.type === 'state') {
      lastStateStep = e.step;
      out.step = e.step;
    } else if (e.type === 'decision') {
      out.decision = e;
      if (e.repaired) {
        out.caught++;
        out.stamp = { kind: 'repaired', title: 'Harness repaired the move', detail: e.repaired.note, t: e.t };
      }
    } else if (e.type === 'action_result' && e.built) {
      out.built = e.built;
    } else if (e.type === 'milestone' && core.includes(e.name) && e.t <= budgetMs && !out.reached.includes(e.name)) {
      out.reached.push(e.name);
      out.stamp = { kind: 'milestone', title: CORE_LABEL[e.name], t: e.t };
    } else if (e.type === 'failure') {
      out.mistakes++;
      if (start?.mode === 'naive') out.stamp = { kind: 'mistake', title: FAILURE_LABEL[e.mode] || e.mode, detail: e.detail, t: e.t };
    } else if (e.type === 'verification' && e.phase === 'pre') {
      out.caught++;
      out.stamp = { kind: 'blocked', title: 'Harness blocked it', detail: e.detail, t: e.t };
    } else if (e.type === 'instruction') {
      // the player changed the goal mid-run: the new goal replaces the task's (the header and the finish say so)
      if (e.accepted) {
        out.instruction = e;
        if (e.goal) out.goal = e.goal;
        out.unmet = null;
        out.built = null; // the old structure's block count is not the new goal's score
      } else {
        out.unmet = e.text; // what the player asked for and this agent did not take on (shown at the finish)
      }
      out.stamp = { kind: e.accepted ? 'instruction' : 'refused', title: `Player: “${e.text}”`, detail: e.reply, t: e.t, long: true };
    } else if (e.type === 'stuck') {
      out.caught++;
      out.stamp = { kind: 'stuck', title: 'Stuck detected', detail: `${e.signal.replaceAll('_', ' ')} → ${e.recovery.replaceAll('_', ' ')}`, t: e.t };
    }
  }
  // the result: won only by finishing all six in time; every other ending is named for what it was
  // (after an accepted instruction, "completed" means the player's new goal is done: verified in the world by the agent)
  out.won = Boolean(out.ended && out.ended.reason === 'completed' && (out.instruction || core.every((m) => out.reached.includes(m))));
  out.wonLabel = !out.won ? null : out.instruction ? doneLabel(out.instruction.goal) : core.includes('house_roof') ? 'House built' : 'Stone pickaxe';
  out.outcome = !out.ended ? null : out.won ? 'won' : { timeout: 'Time up', died: 'Died', aborted: 'Stopped (setup problem)' }[out.ended.reason] || 'Ended';
  // thinking = a new step has started but its decision has not arrived yet
  out.thinking = !out.ended && lastStateStep > 0 && (!out.decision || out.decision.step < lastStateStep);
  // the task's ladder no longer describes the goal once the player switched to another structure or item
  const g = out.instruction?.goal || '';
  const sameAsTask = core.includes('house_roof') ? /cottage|house/i.test(g) : /stone pickaxe/i.test(g);
  out.ladderStale = Boolean(out.instruction && !sameAsTask);
  if (out.stamp && t - out.stamp.t > (out.stamp.long ? INSTRUCTION_MS : STAMP_MS)) out.stamp = null;
  return out;
}

export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Default pairing: the newest full-harness run on the right and the newest naive run OF THE SAME TASK on the left
 * (a pickaxe run is never compared with a house run). `task` narrows it (e.g. ?task=house).
 */
export function defaultPair(runs, task = null) {
  const newest = (pred) => runs.filter(pred).sort((a, b) => (b.started_at || 0) - (a.started_at || 0))[0] || null;
  const taskOf = (r) => r.task || 'pickaxe';
  const right = newest((r) => r.mode === 'harness' && !r.variant && (!task || taskOf(r) === task));
  const want = task || (right && taskOf(right));
  // the naive side must match the harness side's setup (task, seed, model, time limit); only if no such run exists
  // does it fall back to the newest naive run of the same task, and the page then says the setups differ
  const left = (right && newest((r) => r.mode === 'naive' && matchInfo(r, right).same))
    || newest((r) => r.mode === 'naive' && (!want || taskOf(r) === want));
  return { left: left?.id || null, right: right?.id || null };
}

/** Do two recorded runs share the setup the page claims ("same model, same world, same goal")? */
export function matchInfo(a, b) {
  if (!a || !b) return { same: false, diffs: ['a side is missing'] };
  const diffs = [];
  if ((a.task || 'pickaxe') !== (b.task || 'pickaxe')) diffs.push('task');
  if (a.seed !== b.seed) diffs.push('world seed');
  if ((a.model ?? null) !== (b.model ?? null)) diffs.push('model');
  if ((a.time_limit_s ?? null) !== (b.time_limit_s ?? null)) diffs.push('time limit');
  return { same: diffs.length === 0, diffs };
}
