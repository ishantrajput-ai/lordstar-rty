import { test } from 'node:test';
import assert from 'node:assert/strict';
import { castle, materials, maxReach, REACH_LIMIT } from '../build/blueprint.js';
import { decideGoal, fallbackParse } from './goals.js';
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
