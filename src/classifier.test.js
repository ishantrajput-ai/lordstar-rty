import test from 'node:test';
import assert from 'node:assert/strict';
import { FailureClassifier, MilestoneTracker, CORE_SIX } from './classifier.js';

const step = (over = {}) => ({
  action: { name: 'collect', args: { block: 'oak_log', count: 1 } },
  result: { ok: true },
  inventoryDelta: {},
  movedBlocks: 0,
  latencyMs: 1000,
  gotMilestone: false,
  ...over,
});

test('milestones come from the real inventory and fire once', () => {
  const t = new MilestoneTracker();
  assert.deepEqual(t.update({ oak_log: 3 }), ['log']);
  assert.deepEqual(t.update({ oak_log: 3 }), []);
  assert.deepEqual(t.update({ oak_planks: 4 }), ['planks']);
  assert.equal(t.coreDone(), false);
});

test('core six completes only when all six are reached', () => {
  const t = new MilestoneTracker();
  t.update({ oak_log: 1, oak_planks: 1, crafting_table: 1, wooden_pickaxe: 1, cobblestone: 1 });
  assert.equal(t.coreDone(), false);
  t.update({ stone_pickaxe: 1 });
  assert.equal(t.coreDone(), true);
  assert.equal(CORE_SIX.length, 6);
});

test('ok-but-nothing-changed is a no_effect_action', () => {
  const c = new FailureClassifier();
  assert.deepEqual(c.classify(step()).map((f) => f.mode), ['no_effect_action']);
});

test('real change is not a failure', () => {
  const c = new FailureClassifier();
  assert.deepEqual(c.classify(step({ inventoryDelta: { oak_log: 1 } })), []);
});

test('missing ingredients is a perception_error', () => {
  const c = new FailureClassifier();
  const modes = c.classify(step({ result: { ok: false, error: 'missing_ingredients' } })).map((f) => f.mode);
  assert.deepEqual(modes, ['perception_error']);
});

test('same action three times with no effect adds memory_loop', () => {
  const c = new FailureClassifier();
  c.classify(step());
  c.classify(step());
  const modes = c.classify(step()).map((f) => f.mode);
  assert.ok(modes.includes('memory_loop'));
});

test('slow decisions are latency_stall; 10 flat steps are no_progress', () => {
  const c = new FailureClassifier();
  assert.ok(c.classify(step({ latencyMs: 9000, inventoryDelta: { a: 1 } })).some((f) => f.mode === 'latency_stall'));
  let last = [];
  for (let i = 0; i < 9; i++) last = c.classify(step({ inventoryDelta: { a: 1 }, action: { name: 'x', args: { i } } }));
  assert.ok(last.some((f) => f.mode === 'no_progress'));
});

test('three identical moves are a memory loop only when none of them changed anything', async () => {
  const { FailureClassifier } = await import('./classifier.js');
  const c = new FailureClassifier();
  const step = (delta) => c.classify({ action: { name: 'collect', args: { block: 'log' } }, result: { ok: true }, inventoryDelta: delta, movedBlocks: 0, latencyMs: 100 });
  step({ oak_log: 1 });
  step({ oak_log: 1 });
  assert.equal(step({}).some((f) => f.mode === 'memory_loop'), false);
  step({});
  assert.equal(step({}).some((f) => f.mode === 'memory_loop'), true);
});

test('house wood is ready only with real logs for the pillars and planks for the walls', async () => {
  const { woodReady } = await import('./classifier.js');
  assert.equal(woodReady({ oak_planks: 78 }, { frameLeft: 12, plankLeft: 66 }), false);
  assert.equal(woodReady({ oak_planks: 66, oak_log: 12 }, { frameLeft: 12, plankLeft: 66 }), true);
});
