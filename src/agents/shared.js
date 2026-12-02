// Pieces shared by both agents, so the only difference between modes is the harness itself.
import { haltPath } from '../bot/path.js';
import { readState } from '../bot/state.js';
import { currentBlueprint, houseStatus, runSkill } from '../bot/skills.js';
import { HOUSE_NEED, HOUSE_PLAN } from '../tasks.js';
import { diffInventory } from '../events.js';
import { distance } from '../bot/state.js';

export { TASKS } from '../tasks.js';
export const GOAL_TEXT =
  'Progress as far as you can through this ladder: get logs, make planks, make a crafting table, make a wooden pickaxe, ' +
  'mine cobblestone, make a stone pickaxe, make a furnace.';

export const ACTION_SCHEMA = {
  type: 'object',
  properties: {
    thought: { type: 'string' },
    action: { type: 'string', enum: ['collect', 'craft', 'place', 'explore'] },
    block: { type: 'string' },
    item: { type: 'string' },
    count: { type: 'integer' },
    direction: { type: 'string', enum: ['north', 'south', 'east', 'west'] },
  },
  required: ['thought', 'action'],
};

export const SKILL_HELP = [
  'collect(block, count) - walk to the nearest block of that type and mine it, e.g. block "oak_log" or "stone"',
  'craft(item, count) - craft an item, e.g. "oak_planks", "crafting_table", "wooden_pickaxe"',
  'place(block) - place a block from your inventory next to you, e.g. "crafting_table"',
  'explore(direction) - walk 20 blocks north/south/east/west to find new terrain',
].join('\n');

const BUILD_HELP = `build(item) - build "house" from the wood in your inventory (${HOUSE_NEED.frame} logs + ${HOUSE_NEED.planks} planks + a door for the whole house); builds as much as your materials allow, hangs the door last, and continues the same house on the next call`;

/** Action schema and help text for a task's action set (both modes get the same). */
export function actionsFor(task) {
  const names = task?.actions || ['collect', 'craft', 'place', 'explore'];
  const schema = { ...ACTION_SCHEMA, properties: { ...ACTION_SCHEMA.properties, action: { type: 'string', enum: names } } };
  const help = names.includes('build') ? `${SKILL_HELP}\n${BUILD_HELP}` : SKILL_HELP;
  return { schema, help };
}

/** Turns the model's flat JSON reply into {name, args}. */
export function toAction(parsed) {
  if (!parsed || typeof parsed.action !== 'string') return null;
  const a = parsed.action;
  if (a === 'collect') return { name: a, args: { block: parsed.block, count: parsed.count ?? 1 } };
  if (a === 'craft') return { name: a, args: { item: parsed.item, count: parsed.count ?? 1 } };
  if (a === 'place') return { name: a, args: { block: parsed.block } };
  if (a === 'explore') return { name: a, args: { direction: parsed.direction ?? 'north' } };
  if (a === 'build') return { name: a, args: { item: parsed.item || parsed.block || 'house' } };
  return null;
}

/**
 * Execute one action, measure what REALLY changed (independent of what the skill claims),
 * log it, classify failures and track milestones. Used identically by both modes.
 */
export async function executeStep({ bot, log, classifier, tracker, step, action, latencyMs, before, handled, pre, deadline }) {
  const t0 = Date.now();
  // Not enough time left to do anything: do not start a skill that could change the world after the clock stops.
  if (deadline && deadline - Date.now() < 1000) {
    log.emit('action_result', { step, action, ok: false, error: 'deadline', duration_ms: 0, inventory_delta: {}, moved_blocks: 0 });
    return { result: { ok: false, error: 'deadline' }, after: before, inventoryDelta: {}, movedBlocks: 0, failures: [], fresh: [], house: null };
  }
  if (pre) await pre().catch(() => {});
  // A skill must not run past the run's time limit (it would hand the agent free extra time).
  const skill = runSkill(bot, action.name, action.args);
  let timer = null;
  const cutoff = deadline ? new Promise((resolve) => {
    timer = setTimeout(() => {
      haltPath(bot); // the skill itself stops at its next world change (src/bot/path.js timeUp)
      resolve({ ok: false, error: 'deadline' });
    }, Math.max(500, deadline - Date.now()));
  }) : null;
  const result = cutoff ? await Promise.race([skill, cutoff]).finally(() => clearTimeout(timer)) : await skill;
  // the player interrupted with a new instruction: say so (the skill stopped on purpose, not by failing)
  if (!result.ok && bot.lordstarInterrupt) result.error = 'interrupted';
  const doneAt = Date.now();
  await new Promise((r) => setTimeout(r, 250)); // let pickups / inventory packets settle
  const after = readState(bot);
  const inventoryDelta = diffInventory(before.inventory, after.inventory);
  const movedBlocks = Math.round(distance(before.pos, after.pos) * 10) / 10;
  const house = houseStatus(bot); // what really stands in the world (build tasks only)

  log.emit('action_result', {
    step,
    action,
    ok: result.ok,
    ...(result.error ? { error: result.error } : {}),
    duration_ms: Date.now() - t0,
    inventory_delta: inventoryDelta,
    moved_blocks: movedBlocks,
    ...(house && action.name === 'build' ? { built: { placed: house.placed, total: house.total } } : {}),
  });

  // a milestone only counts inside the time budget (the evaluator applies the same rule)
  const late = deadline && doneAt > deadline;
  // world milestones (house_walls...) belong to the task's own house, never to another structure built on request
  const world = house && currentBlueprint(bot) === HOUSE_PLAN ? house : {};
  const fresh = late ? [] : tracker.update(after.inventory, world);
  for (const name of fresh) log.emit('milestone', { step, name });

  const failures = classifier.classify({ action, result, inventoryDelta, movedBlocks, latencyMs, gotMilestone: fresh.length > 0 });
  for (const f of failures) log.emit('failure', { step, mode: f.mode, detail: f.detail, handled });

  return { result, after, inventoryDelta, movedBlocks, failures, fresh, house };
}
