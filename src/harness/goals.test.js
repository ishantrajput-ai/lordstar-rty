import { test } from 'node:test';
import assert from 'node:assert/strict';
import { castle, materials, maxReach, REACH_LIMIT } from '../build/blueprint.js';
import { checkReading, decideGoal, droppedStructures, fallbackParse } from './goals.js';
import { planFor, describeStep } from './knowledge.js';
import { emptyStatus } from '../tasks.js';

const key = (b) => `${b.x},${b.y},${b.z}`;

test('the castle: log towers, plank walls, an open gate, symmetric battlements, no scaffolding needed', () => {
  const plan = castle();
  const m = materials(plan);
  assert.deepEqual([m.frame, m.planks, m.doors], [16, 42, 0]);
  const at = new Set(plan.blocks.map(key));
  for (const g of plan.windows) assert.equal(at.has(key(g)), false, 'the gate stays open');
  for (const b of plan.blocks) assert.ok(at.has(key({ ...b, x: plan.width - 1 - b.x })), `${key(b)} has no mirror block`);
  const placed = new Set();
  for (const b of plan.blocks) {
    const ok = b.y === 0 || placed.has(key({ ...b, y: b.y - 1 })) || [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => placed.has(key({ ...b, x: b.x + dx, z: b.z + dz })));
    assert.ok(ok, `${key(b)} has no support`);
    placed.add(key(b));
  }
  assert.ok(maxReach(plan) <= REACH_LIMIT);
});

test('the harness turns the asked design into one that can be built, and says why', () => {
  const big = decideGoal({ kind: 'structure', structure: 'castle', size: 11, wall_height: 6 }, 'build a huge castle', { secondsLeft: 900 });
  assert.equal(big.accepted, true);
  assert.ok(maxReach(big.goal.plan) <= REACH_LIMIT);
  assert.ok(big.notes.some((n) => /in reach/.test(n)));
  // little time left: battlements go first
  const rushed = decideGoal({ kind: 'structure', structure: 'castle', size: 5 }, 'castle', { secondsLeft: 110 });
  assert.equal(rushed.goal.plan.design.battlements, false);
  assert.ok(rushed.notes.some((n) => /time left/.test(n)));
  assert.match(rushed.reply, /logs for the towers/);
  // wood already in the bag makes the same castle fit in the same time
  const stocked = decideGoal({ kind: 'structure', structure: 'castle', size: 5 }, 'castle', { inventory: { oak_log: 20, oak_planks: 40 }, secondsLeft: 110 });
  assert.equal(stocked.goal.plan.design.battlements, true);
});

test('things it cannot do are refused plainly, and the current goal carries on', () => {
  const no = decideGoal({ kind: 'structure', structure: 'other' }, 'build a spaceship', {});
  assert.equal(no.accepted, false);
  assert.match(no.reply, /can't do "build a spaceship"/);
  assert.match(decideGoal({ kind: 'unclear' }, 'ek spaceship bana do', { current: 'a small castle 5x5' }).reply, /Still on: a small castle 5x5\./);
  const item = decideGoal({ kind: 'item', item: 'stone pickaxe' }, 'make a stone pickaxe', {});
  assert.deepEqual(item.goal, { type: 'item', item: 'stone_pickaxe' });
});

test('if the model does not answer, the words still count (English and Hinglish)', () => {
  assert.equal(fallbackParse('ghar chodo, chota sa castle banao').structure, 'castle');
  assert.equal(fallbackParse('build a big castle').size, 7);
  assert.equal(fallbackParse('make a wooden pickaxe').item, 'wooden_pickaxe');
  assert.equal(fallbackParse('dance').kind, 'unclear');
});

test('switching to a castle reuses the wood in the bag: no door, no second axe, only the missing logs', () => {
  const plan = castle();
  const inv = { oak_log: 10, oak_planks: 20, wooden_axe: 1, oak_door: 3 };
  const steps = planFor('house', inv, { tableNearby: true, house: emptyStatus(plan) }).map(describeStep);
  assert.ok(!steps.some((s) => /door|axe/.test(s)), steps.join(' | '));
  // 16 tower logs + 42 planks: 20 planks held, 6 of the 10 logs become 24 planks, 4 logs stay for towers, 12 to chop
  assert.deepEqual(steps, ['craft(planks, 24)', 'collect(log, 12)', 'build(castle)']);
});

test('the word reading ignores what the player is dropping (English and Hinglish)', () => {
  const s = (t) => fallbackParse(t).structure;
  assert.equal(s('ghar chhodo, chota sa castle banao'), 'castle');
  assert.equal(s('castle chhodo, ghar banao'), 'house');
  assert.equal(s('forget the house, build a small castle'), 'castle');
  assert.equal(s('forget the castle, build the house'), 'house');
  assert.equal(s('build a castle instead of the house'), 'castle');
  assert.equal(s('qila rehne do, wapas ghar banao'), 'house');
  assert.equal(fallbackParse('bada castle banao').size, 7);
  assert.equal(fallbackParse('build a spaceship').kind, 'unclear');
});

test('the harness overrules a model reading that keeps what the player is cancelling (seen live on 2 Dec)', () => {
  const text = 'castle rehne do, wapas ghar banao';
  assert.deepEqual([...droppedStructures(text)], ['castle']);
  const r = checkReading({ kind: 'structure', structure: 'castle', size: 5, thought: 'build the castle first' }, text);
  assert.equal(r.reading.structure, 'house');
  assert.match(r.overruled, /dropping the castle/);
  // a correct reading is left alone, including the model's own design choices
  const ok = checkReading({ kind: 'structure', structure: 'castle', size: 7, wall_height: 4 }, 'forget the house, build a big castle');
  assert.equal(ok.overruled, null);
  assert.equal(ok.reading.wall_height, 4);
  // no answer from the model: the words decide; "unclear" but the words name a structure: the words decide
  assert.equal(checkReading(null, 'qila banao').reading.structure, 'castle');
  assert.equal(checkReading({ kind: 'unclear' }, 'ghar banao').reading.structure, 'house');
  // a refusal stays a refusal
  assert.equal(checkReading({ kind: 'structure', structure: 'other' }, 'build a spaceship').reading.structure, 'other');
});

test('going back to the house means the task\'s own house, so its milestones count again', async () => {
  const { HOUSE_PLAN } = await import('../tasks.js');
  const d = decideGoal({ kind: 'structure', structure: 'house' }, 'castle rehne do, wapas ghar banao', {});
  assert.equal(d.goal.plan, HOUSE_PLAN);
});

test('a cancel with nothing instead goes back to the task; "stop building the castle" is a cancel too', () => {
  assert.equal(fallbackParse('stop building the castle, build the house').structure, 'house');
  const only = checkReading({ kind: 'structure', structure: 'castle' }, 'cancel the castle');
  assert.equal(only.reading.kind, 'cancel');
  const d = decideGoal(only.reading, 'cancel the castle', { original: 'the 5x5 cottage' });
  assert.equal(d.cancel, true);
  assert.match(d.reply, /Back to: the 5x5 cottage/);
  assert.equal(checkReading({ kind: 'unclear' }, 'castle rehne do').reading.kind, 'cancel');
});
