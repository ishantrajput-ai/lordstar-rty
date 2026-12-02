import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFor, describeStep, simulate } from '../harness/knowledge.js';
import { completeIntent, precheck, postcheck, repair } from '../harness/verifier.js';
import { MilestoneTracker } from '../classifier.js';
import { EMPTY_HOUSE, HOUSE_NEED, TASKS, taskFor, emptyStatus } from '../tasks.js';
import { castle } from './blueprint.js';
import { actionsFor, toAction } from '../agents/shared.js';

const steps = (plan) => plan.map(describeStep);
const standing = (over = {}) => ({ ...EMPTY_HOUSE, ...over });

test('house plan from nothing: one table visit for the door and an axe, then all the wood in one trip, then build', () => {
  assert.deepEqual(steps(planFor('house', {})), [
    // 4 logs become planks, a 5th stays in the bag to top up a wood the table recipes run short of
    'collect(log, 5)', 'craft(planks, 16)', 'craft(crafting_table, 1)', 'place(crafting_table)',
    'craft(door, 3)', 'craft(stick, 4)', 'craft(wooden_axe, 1)',
    // 1 plank left over from the table visit: 65 more planks = 17 logs, plus 12 for the pillars, minus the spare log
    'collect(log, 28)', 'craft(planks, 68)', 'build(house)',
  ]);
});

test('house plan adapts to what stands and what is held', () => {
  // axe and door in the bag: just the wood, then build
  assert.deepEqual(steps(planFor('house', { wooden_axe: 1, oak_door: 3 })), ['collect(log, 29)', 'craft(planks, 68)', 'build(house)']);
  // all the wood ready: build at once
  assert.deepEqual(steps(planFor('house', { oak_log: 12, oak_planks: 66, oak_door: 3 })), ['build(house)']);
  // a small job left (half the house stands): no axe, it would cost more than it saves
  const half = planFor('house', { oak_door: 3 }, { house: standing({ frameLeft: 0, plankLeft: 20 }) });
  assert.deepEqual(steps(half), ['collect(log, 5)', 'craft(planks, 20)', 'build(house)']);
  // the shell stands, only the door is missing
  assert.deepEqual(steps(planFor('house', { oak_planks: 6 }, { tableNearby: true, house: standing({ frameLeft: 0, plankLeft: 0 }) })), ['craft(door, 3)', 'build(house)']);
  // finished
  assert.deepEqual(planFor('house', {}, { house: standing({ frameLeft: 0, plankLeft: 0, doorLeft: 0 }) }), []);
});

test('build precheck: needs the wood for the whole shell (logs only count for the pillars)', () => {
  const plan = planFor('house', { oak_planks: 8 });
  const few = precheck({ name: 'build', args: { item: 'house' } }, { inv: { oak_planks: 8 }, plan, house: standing() });
  assert.equal(few.ok, false);
  assert.match(few.reason, /needs 78 blocks \(12 logs for the pillars, 66 planks\) and you have 8 ready/);
  // 78 logs is not 78 blocks of wood: only 12 can be pillars
  assert.equal(precheck({ name: 'build', args: { item: 'house' } }, { inv: { oak_log: 78 }, plan: [], house: standing() }).ok, false);
  assert.equal(precheck({ name: 'build', args: { item: 'house' } }, { inv: { oak_log: 12, oak_planks: 66 }, plan: [], house: standing() }).ok, true);
  assert.equal(precheck({ name: 'build', args: { item: 'spaceship' } }, { inv: { oak_planks: 78 } }).ok, false);
  // shell done, no door in the bag: craft the door first
  const door = precheck({ name: 'build', args: { item: 'house' } }, { inv: {}, plan: [], house: standing({ frameLeft: 0, plankLeft: 0 }) });
  assert.equal(door.ok, false);
  assert.match(door.reason, /only the door is missing/);
  assert.equal(precheck({ name: 'build', args: { item: 'house' } }, { inv: { birch_door: 3 }, plan: [], house: standing({ frameLeft: 0, plankLeft: 0 }) }).ok, true);
});

test('build postcheck trusts the world, not the skill', () => {
  const s = { inventory: {} };
  assert.equal(postcheck({ name: 'build', args: { item: 'house' } }, s, s, { ok: true }, 0, { before: 0, after: 0, total: 79 }).verdict, 'no_effect');
  assert.equal(postcheck({ name: 'build', args: { item: 'house' } }, s, s, { ok: false, error: 'incomplete' }, 0, { before: 0, after: 40, total: 79 }).verdict, 'partial');
  assert.equal(postcheck({ name: 'build', args: { item: 'house' } }, s, s, { ok: true }, 0, { before: 40, after: 79, total: 79 }).verdict, 'effective');
  // a build call without house info must not throw (it used to reach dead code with undefined variables)
  assert.equal(postcheck({ name: 'build', args: { item: 'house' } }, s, s, { ok: false, error: 'no_space' }, 0).verdict, 'no_effect');
});

test('house milestones come from the world; the pickaxe task is unchanged', () => {
  const t = new MilestoneTracker(TASKS.house.core);
  assert.deepEqual(t.update({ oak_log: 2 }, standing()), ['log']);
  assert.deepEqual(t.update({ oak_log: 12, oak_planks: 66 }, standing()), ['planks', 'house_materials']);
  assert.deepEqual(t.update({}, standing({ frameLeft: 0, plankLeft: 0, walls: true, foundation: true })), ['house_foundation', 'house_walls']);
  t.update({}, standing({ frameLeft: 0, plankLeft: 0, walls: true, roof: true }));
  assert.equal(t.coreDone(), false); // no door yet
  t.update({}, standing({ frameLeft: 0, plankLeft: 0, doorLeft: 0, walls: true, roof: true, door: true }));
  assert.equal(t.coreDone(), true);
  const p = new MilestoneTracker();
  p.update({ oak_planks: 200 });
  assert.equal(p.reached.has('house_materials'), false);
  assert.throws(() => taskFor('castle'));
  assert.deepEqual(TASKS.house.core, ['log', 'planks', 'house_materials', 'house_walls', 'house_roof', 'house_door']);
});

test('only the house task offers build; the model reply maps to an action', () => {
  assert.deepEqual(actionsFor(TASKS.pickaxe).schema.properties.action.enum, ['collect', 'craft', 'place', 'explore']);
  assert.ok(actionsFor(TASKS.house).schema.properties.action.enum.includes('build'));
  assert.match(actionsFor(TASKS.house).help, /build\(item\)/);
  assert.deepEqual(toAction({ action: 'build', item: 'house' }), { name: 'build', args: { item: 'house' } });
  assert.match(TASKS.house.goalText, new RegExp(`${HOUSE_NEED.frame} logs for the pillars, ${HOUSE_NEED.planks} planks`));
});

test('action repair: wood species, too-small counts, axe first, pillar logs kept whole', () => {
  const plan = planFor('stone_pickaxe', { birch_log: 2 });
  const fix = repair({ name: 'craft', args: { item: 'oak_planks', count: 4 } }, { inv: { birch_log: 2 }, plan });
  assert.equal(fix.action.args.item, 'planks');
  assert.match(fix.note, /oak_planks -> planks/);
  assert.ok(fix.action.args.count <= 8);
  assert.equal(repair({ name: 'collect', args: { block: 'log', count: 1 } }, { inv: {}, plan: planFor('stone_pickaxe', {}) }).action.args.count, 3);
  assert.equal(repair({ name: 'collect', args: { block: 'log', count: 3 } }, { inv: {}, plan: planFor('stone_pickaxe', {}) }), null);
  assert.equal(repair({ name: 'explore', args: { direction: 'north' } }, { inv: {}, plan: [] }), null);
  // the model wants to chop all 30 logs by hand: the harness makes it 5, the axe comes first
  const axe = repair({ name: 'collect', args: { block: 'oak_log', count: 30 } }, { inv: {}, plan: planFor('house', {}) });
  assert.equal(axe.action.args.count, 5);
  assert.match(axe.note, /axe first/);
  // with the axe in hand, one trip for all the wood (cap 32)
  const trip = repair({ name: 'collect', args: { block: 'log', count: 5 } }, { inv: { wooden_axe: 1, oak_door: 3 }, plan: planFor('house', { wooden_axe: 1, oak_door: 3 }) });
  assert.equal(trip.action.args.count, 29);
  // crafting every log into planks would eat the pillar logs: keep 12 whole
  const inv = { oak_log: 29, wooden_axe: 1, oak_door: 3 };
  const keep = repair({ name: 'craft', args: { item: 'oak_planks', count: 116 } }, { inv, plan: planFor('house', inv) });
  assert.equal(keep.action.args.count, 68);
  assert.match(keep.note, /pillars/);
});

test('intent completion follows the plan order at the table (door before axe), never gathers', () => {
  const inv = { oak_planks: 16 };
  const plan = planFor('house', inv);
  const chain = completeIntent({ name: 'craft', args: { item: 'wooden_axe' } }, { inv, plan });
  assert.deepEqual(chain.map(describeStep), ['craft(crafting_table, 1)', 'place(crafting_table)', 'craft(door, 3)', 'craft(stick, 4)', 'craft(wooden_axe, 1)']);
  // without a plan: from the recipes
  const pick = completeIntent({ name: 'craft', args: { item: 'wooden_pickaxe' } }, { inv: { oak_planks: 5 }, tableNearby: true });
  assert.deepEqual(pick.map((s) => `${s.name}:${s.args.item || s.args.block}`), ['craft:stick', 'craft:wooden_pickaxe']);
  assert.deepEqual(completeIntent({ name: 'craft', args: { item: 'stone_pickaxe' } }, { inv: { cobblestone: 3, stick: 2, crafting_table: 1 } }).map((s) => s.name), ['place', 'craft']);
  assert.equal(completeIntent({ name: 'craft', args: { item: 'stone_pickaxe' } }, { inv: { stick: 2, crafting_table: 1 } }), null);
  assert.deepEqual(completeIntent({ name: 'place', args: { block: 'crafting_table' } }, { inv: { oak_planks: 4 } }).map((s) => s.name), ['craft', 'place']);
  assert.equal(completeIntent({ name: 'craft', args: { item: 'stick' } }, { inv: { oak_planks: 2 } }), null);
});

test('postcheck trusts the inventory over the skill answer; planks repair caps at what the logs make', () => {
  const v = postcheck({ name: 'craft', args: { item: 'oak_planks', count: 72 } }, { inventory: { oak_log: 16 } }, { inventory: { oak_log: 3, oak_planks: 52 } }, { ok: false, error: 'missing_ingredients' }, 0);
  assert.equal(v.verdict, 'partial');
  assert.equal(repair({ name: 'craft', args: { item: 'oak_planks', count: 72 } }, { inv: { oak_log: 13, birch_log: 5 }, plan: [] }), null);
  assert.equal(repair({ name: 'craft', args: { item: 'oak_planks', count: 90 } }, { inv: { oak_log: 13, birch_log: 5 }, plan: [] }).action.args.count, 72);
});

test('simulate predicts each step of the house plan, so the next decision can be made while the body works', () => {
  let state = { inv: {}, tableNearby: false, house: standing() };
  const plan = planFor('house', {});
  for (const step of plan) {
    const next = simulate(step, state.inv, state);
    assert.ok(next, `could not predict ${describeStep(step)}`);
    state = next;
  }
  assert.equal(state.house.door, true);
  assert.deepEqual(planFor('house', state.inv, { tableNearby: state.tableNearby, house: state.house }), []);
  assert.equal(state.inv.wooden_axe, 1);
  assert.equal(state.inv.oak_door, 2); // one door hung, two spare
  // a craft that needs a table we do not have is not predictable
  assert.equal(simulate({ name: 'craft', args: { item: 'door' } }, { oak_planks: 6 }, { tableNearby: false }), null);
});

test('placing a table that is not crafted yet ends with placing it, also on the plan path', async () => {
  const inv = { oak_log: 2 };
  const plan = planFor('stone_pickaxe', inv);
  const chain = completeIntent({ name: 'place', args: { block: 'crafting_table' } }, { inv, plan });
  assert.equal(chain.at(-1).name, 'place');
  assert.equal(chain.filter((s) => s.name === 'place').length, 1);
});

test('after run_end nothing more is written; a step with no time left changes nothing and earns no milestone', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { EventLog } = await import('../events.js');
  const { executeStep } = await import('../agents/shared.js');
  const { timeUp } = await import('../bot/path.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-'));
  const log = new EventLog({ runsDir: dir, runId: 'harness-1-20261201T000000' });
  log.emit('run_start', { mode: 'harness' });
  log.emit('run_end', { reason: 'timeout' });
  assert.equal(log.emit('state', { step: 9 }), null);
  assert.equal(fs.readFileSync(log.file, 'utf8').trim().split('\n').length, 2);

  const out = [];
  const tracker = new MilestoneTracker();
  const res = await executeStep({ bot: {}, log: { emit: (type, f) => out.push({ type, ...f }) }, classifier: null, tracker, step: 1, action: { name: 'collect', args: { block: 'log', count: 3 } }, latencyMs: 0, before: { inventory: {}, pos: { x: 0, y: 0, z: 0 } }, handled: true, deadline: Date.now() + 200 });
  assert.equal(res.result.error, 'deadline');
  assert.equal(out[0].type, 'action_result');
  assert.equal(tracker.reached.size, 0);
  assert.equal(timeUp({ lordstarDeadline: Date.now() - 1 }), true);
  assert.equal(timeUp({ lordstarStop: true }), true);
  assert.equal(timeUp({ lordstarDeadline: Date.now() + 5000 }), false);
});

test('the table is carried to the stone, not placed before walking away to mine', () => {
  // wooden pickaxe made, table picked back up: the plan mines stone first, then places the table
  const inv = { wooden_pickaxe: 1, crafting_table: 1, stick: 2 };
  const plan = planFor('stone_pickaxe', inv, { tableNearby: false });
  assert.equal(plan[0].name, 'collect');
  const v = precheck({ name: 'place', args: { block: 'crafting_table' } }, { inv, plan });
  assert.equal(v.ok, false);
  assert.match(v.reason, /carry the crafting table/);
  // with the stone in hand, placing it now is right
  const inv2 = { ...inv, cobblestone: 3 };
  assert.equal(precheck({ name: 'place', args: { block: 'crafting_table' } }, { inv: inv2, plan: planFor('stone_pickaxe', inv2) }).ok, true);
  // at the start (logs first, crafting at the trees) placing the table is never blocked by this rule
  const start = { oak_planks: 8, crafting_table: 1 };
  assert.equal(precheck({ name: 'place', args: { block: 'crafting_table' } }, { inv: start, plan: planFor('stone_pickaxe', start) }).ok, true);
});

test('after a switch to the castle, "chop 26 logs by hand" becomes "make the axe first" (seen live on 2 Dec)', () => {
  const inv = { oak_log: 1, oak_planks: 6, oak_door: 3 };
  const plan = planFor('house', inv, { tableNearby: true, house: emptyStatus(castle()) });
  assert.deepEqual(steps(plan).slice(0, 3), ['craft(stick, 4)', 'craft(wooden_axe, 1)', 'collect(log, 26)']);
  const fix = repair({ name: 'collect', args: { block: 'oak_log', count: 26 } }, { inv, plan });
  assert.deepEqual(fix.action, { name: 'craft', args: { item: 'wooden_axe', count: 1 } });
  // the axe still needs its sticks: intent completion follows the plan's own order
  const chain = completeIntent(fix.action, { inv, tableNearby: true, plan });
  assert.deepEqual(chain.map(describeStep), ['craft(stick, 4)', 'craft(wooden_axe, 1)']);
  // with an axe in the bag, nothing to repair
  assert.equal(repair({ name: 'collect', args: { block: 'log', count: 26 } }, { inv: { ...inv, wooden_axe: 1 }, plan: planFor('house', { ...inv, wooden_axe: 1 }, { tableNearby: true, house: emptyStatus(castle()) }) }), null);
});
