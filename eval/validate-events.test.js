import assert from 'node:assert/strict';
import test from 'node:test';
import { CORE_MILESTONES, MILESTONES, TASKS, coreFor, eventFiles, isEvent, readValidatedEvents, validateEvents } from './validate-events.js';

const event = (type, t, details) => ({ v: 1, run_id: 'naive-1-20261201T100100', t, type, ...details });
const start = event('run_start', 0, { mode: 'naive', model: 'test', seed: 42, run_index: 1, time_limit_s: 300, synthetic: true });
const end = event('run_end', 10, { reason: 'timeout', milestones_reached: 0, steps: 1, elapsed_ms: 10 });
const validate = (...events) => validateEvents(events.map(value => JSON.stringify(value)));

test('all five bundled fixtures validate', async () => {
  const files = await eventFiles(new URL('../fixtures/runs/', import.meta.url).pathname);
  assert.equal(files.length, 5);
  for (const file of files) assert.equal((await readValidatedEvents(file))[0].synthetic, true);
});

test('accepts a complete run with CRLF or no trailing newline', () => {
  assert.deepEqual(validate(start, end), { ok: true, errors: [] });
  assert.ok(validateEvents([start, end].map(value => JSON.stringify(value)).join('\r\n') + '\r\n').ok);
  assert.ok(isEvent(start));
  assert.equal(isEvent({ ...start, synthetic: 'true' }), false);
});

test('reports invalid fields, enum values, time order, duplicates and misplaced events', () => {
  const milestone = event('milestone', 9, { step: 1, name: 'log' });
  const result = validate(
    start, milestone, milestone,
    event('failure', 5, { step: '1', mode: 'other', detail: 'test', handled: true }),
    event('milestone', 5, { step: 1, name: 'diamond' }),
    end, { ...end, v: 2, run_id: 'naive-2-20261201T100100' },
  );
  assert.equal(result.ok, false);
  for (const expected of ['duplicate milestone', 'failure.step', 'failure.mode', 'milestone.name', 't decreased',
    'handled=false', 'invalid v', 'run_id differs', 'run_end must be last', 'exactly one run_end']) {
    assert.ok(result.errors.some(error => error.includes(expected)), expected);
  }
  assert.ok(validateEvents(['{', 'null']).errors.includes('line 1: invalid JSON'));
  assert.ok(validate(end, start).errors.some(error => error.includes('first event')));
});

test('accepts legacy and phased verification, and enforces the precheck verdict', () => {
  const harness = { ...start, mode: 'harness', run_id: 'harness-1-20261201T100100' };
  const verification = { ...event('verification', 10, { step: 1, verdict: 'no_effect', detail: 'blocked craft' }), run_id: harness.run_id };
  const finish = { ...end, run_id: harness.run_id };
  assert.ok(validate(harness, verification, finish).ok);
  assert.ok(validate(harness, { ...verification, phase: 'pre' }, finish).ok);
  assert.equal(isEvent({ ...verification, phase: 'pre', verdict: 'effective' }), false);
  assert.match(validate(harness, { ...verification, phase: 'draft' }, finish).errors.join(), /verification.phase/);
  assert.match(validate(harness, { ...verification, phase: 'pre', verdict: 'partial' }, finish).errors.join(), /requires verdict/);
});

test('validates optional evaluation and prior notebook fields without breaking older runs', () => {
  const evaluation = { ...start, evaluation_id: 'batch-42' };
  assert.ok(validate(start, end).ok);
  assert.ok(validate(evaluation, end).ok);
  assert.ok(isEvent({ ...evaluation, prior_run_id: null }));
  assert.ok(validate({ ...evaluation, prior_run_id: 'harness-1-20261201T100100' }, end).ok);

  const wrongEvaluation = { ...start, evaluation_id: null };
  const wrongPrior = { ...evaluation, prior_run_id: 42 };
  assert.equal(isEvent(wrongEvaluation), false);
  assert.equal(isEvent(wrongPrior), false);
  assert.match(validate(wrongEvaluation, end).errors.join(), /run_start\.evaluation_id/);
  assert.match(validate(wrongPrior, end).errors.join(), /run_start\.prior_run_id/);
});

test('requires each core milestone in a completed run, including when the total matches', () => {
  const milestones = [...CORE_MILESTONES.slice(0, -1), 'furnace'].map((name, i) =>
    event('milestone', i + 1, { step: i + 1, name }));
  const completed = { ...end, reason: 'completed', milestones_reached: milestones.length };
  assert.deepEqual(validate(start, ...milestones, completed), {
    ok: false,
    errors: ['line 8: completed run is missing core milestone events: stone_pickaxe'],
  });
});

test('checks the terminal count against distinct logged milestones for any outcome', () => {
  const milestone = event('milestone', 1, { step: 1, name: 'log' });
  assert.deepEqual(validate(start, milestone, end), {
    ok: false,
    errors: ['line 3: run_end.milestones_reached must equal the number of distinct milestone events (expected 1, got 0)'],
  });
  assert.deepEqual(validate(start, milestone, milestone, { ...end, milestones_reached: 1 }).errors, [
    'line 3: duplicate milestone log',
  ]);
});

test('accepts all six logged core milestones even when the final one is late', () => {
  const milestones = CORE_MILESTONES.map((name, i) => event('milestone',
    i === CORE_MILESTONES.length - 1 ? 301_000 : i + 1, { step: i + 1, name }));
  const completed = { ...end, t: 301_100, elapsed_ms: 301_100, reason: 'completed', milestones_reached: milestones.length };
  assert.deepEqual(validate(start, ...milestones, completed), { ok: true, errors: [] });
});

test('accepts optional string variants on harness starts only', () => {
  const harness = { ...start, mode: 'harness', run_id: 'harness-1-20261201T100100' };
  const finish = { ...end, run_id: harness.run_id };
  assert.ok(validate(harness, finish).ok);
  for (const variant of ['no-planner', 'plan-only']) {
    const withVariant = { ...harness, variant };
    assert.ok(isEvent(withVariant));
    assert.ok(validate(withVariant, finish).ok);
  }
  const naiveVariant = { ...start, variant: 'no-planner' };
  assert.equal(isEvent(naiveVariant), false);
  assert.deepEqual(validate(naiveVariant, end).errors, ['line 1: invalid run_start.variant']);
  for (const variant of [null, 42, ['plan-only']]) {
    const invalidVariant = { ...harness, variant };
    assert.equal(isEvent(invalidVariant), false);
    assert.deepEqual(validate(invalidVariant, finish).errors, ['line 1: invalid run_start.variant']);
  }
});

const houseCore = ['log', 'planks', 'house_materials', 'house_walls', 'house_roof', 'house_door'];

test('keeps the pickaxe ladder and supports a completed house run with non-core milestones', () => {
  assert.deepEqual(TASKS, ['pickaxe', 'house']);
  assert.deepEqual(CORE_MILESTONES, ['log', 'planks', 'crafting_table', 'wooden_pickaxe', 'cobblestone', 'stone_pickaxe']);
  assert.deepEqual(MILESTONES.slice(0, 6), CORE_MILESTONES);
  assert.deepEqual(coreFor(), CORE_MILESTONES);
  assert.deepEqual(coreFor('pickaxe'), CORE_MILESTONES);
  assert.deepEqual(coreFor('house'), houseCore);
  const startHouse = { ...start, task: 'house', started_at: 1_800_000_000_000 };
  const milestones = [...houseCore, 'crafting_table', 'house_foundation']
    .map((name, i) => event('milestone', i + 1, { step: i + 1, name }));
  const completed = { ...end, reason: 'completed', milestones_reached: milestones.length };
  assert.deepEqual(validate(startHouse, ...milestones, completed), { ok: true, errors: [] });
  const pickaxe = CORE_MILESTONES.map((name, i) => event('milestone', i + 1, { step: i + 1, name }));
  const finishedPickaxe = { ...end, reason: 'completed', milestones_reached: pickaxe.length };
  assert.ok(validate(start, ...pickaxe, finishedPickaxe).ok);
  assert.ok(validate({ ...start, task: 'pickaxe' }, ...pickaxe, finishedPickaxe).ok);
});

test('accepts off-task milestones without counting them toward the selected task core', () => {
  const almostHouse = [...houseCore.slice(0, -1), 'stone_pickaxe']
    .map((name, i) => event('milestone', i + 1, { step: i + 1, name }));
  assert.ok(validate({ ...start, task: 'house' }, ...almostHouse, { ...end, milestones_reached: 6 }).ok);
  const completed = { ...end, reason: 'completed', milestones_reached: 6 };
  assert.match(validate({ ...start, task: 'house' }, ...almostHouse, completed).errors.join(), /missing core milestone events: house_door/);
  const almostPickaxe = [...CORE_MILESTONES.slice(0, -1), 'house_door']
    .map((name, i) => event('milestone', i + 1, { step: i + 1, name }));
  assert.ok(validate(start, ...almostPickaxe, { ...end, milestones_reached: 6 }).ok);
  assert.match(validate(start, ...almostPickaxe, completed).errors.join(), /missing core milestone events: stone_pickaxe/);
});

test('validates optional task and epoch-millisecond metadata', () => {
  assert.ok(isEvent({ ...start, task: 'house', started_at: 0 }));
  for (const invalidTask of ['castle', null, 1]) {
    const invalid = { ...start, task: invalidTask };
    assert.equal(isEvent(invalid), false);
    assert.deepEqual(validate(invalid, end).errors, ['line 1: invalid run_start.task']);
  }
  for (const invalidStartedAt of [-1, 1.5, '1234']) {
    const invalid = { ...start, started_at: invalidStartedAt };
    assert.equal(isEvent(invalid), false);
    assert.deepEqual(validate(invalid, end).errors, ['line 1: invalid run_start.started_at']);
  }
});

test('validates optional build progress on build action results', () => {
  const build = event('action_result', 5, {
    step: 1, action: { name: 'build', args: {} }, ok: true,
    duration_ms: 3, inventory_delta: {}, moved_blocks: 1,
  });
  assert.ok(validate(start, { ...build, built: { placed: 79, total: 79 } }, end).ok);
  for (const badBuilt of [{ placed: 80, total: 79 }, { placed: 1 }, { placed: -1, total: 79 }, { placed: 1.5, total: 79 }]) {
    const invalid = { ...build, built: badBuilt };
    assert.equal(isEvent(invalid), false);
    assert.deepEqual(validate(start, invalid, end).errors, ['line 2: invalid action_result.built']);
  }
  const misplaced = { ...build, action: { name: 'collect', args: {} }, built: { placed: 1, total: 79 } };
  assert.equal(isEvent(misplaced), false);
  assert.deepEqual(validate(start, misplaced, end).errors, ['line 2: invalid action_result.built']);
});

test('validates optional repaired and think-ahead decision metadata for harness', () => {
  const harness = { ...start, mode: 'harness', run_id: 'harness-1-20261201T100100' };
  const finish = { ...end, run_id: harness.run_id };
  const decision = event('decision', 3, {
    run_id: harness.run_id, step: 1, source: 'llm', goal: 'house', latency_ms: 0,
    action: { name: 'craft', args: { item: 'birch_planks' } },
    repaired: { from: { name: 'craft', args: { item: 'oak_planks' } }, note: 'Use the wood available' },
    think_ahead: true,
  });
  assert.ok(isEvent(decision));
  assert.ok(validate(harness, decision, finish).ok);
  const brokenRepair = { ...decision, repaired: { from: { name: 'craft' }, note: true } };
  assert.equal(isEvent(brokenRepair), false);
  assert.deepEqual(validate(harness, brokenRepair, finish).errors, ['line 2: invalid decision.repaired']);
  const brokenThinkAhead = { ...decision, think_ahead: false };
  assert.equal(isEvent(brokenThinkAhead), false);
  assert.deepEqual(validate(harness, brokenThinkAhead, finish).errors, ['line 2: invalid decision.think_ahead']);
  assert.match(validate(start, { ...decision, run_id: start.run_id }, end).errors.join(), /require harness mode/);
});

test('an accepted instruction replaces the goal: the run may complete without the task core six', () => {
  const s = { ...start, run_id: 'harness-1-20261202T100000', mode: 'harness', task: 'house' };
  const said = { v: 1, run_id: s.run_id, t: 10, type: 'instruction', step: 3, text: 'chota sa castle banao', from: 'console', accepted: true, goal: 'a small castle 5x5', reply: 'Building a castle.', notes: [], plan: 'build(castle)', model: null, latency_ms: 2900 };
  const done = { v: 1, run_id: s.run_id, t: 20, type: 'run_end', reason: 'completed', milestones_reached: 0, steps: 3, elapsed_ms: 20 };
  assert.ok(validate(s, said, done).ok);
  // without the instruction (or with a refused one) a completed house run still needs its core six
  assert.equal(validate(s, done).ok, false);
  assert.equal(validate(s, { ...said, accepted: false }, done).ok, false);
  assert.equal(validate(s, { ...said, from: 'somewhere' }, done).ok, false);
});

test('a naive run cannot use an instruction to skip its milestones', () => {
  const said = event('instruction', 5, { step: 1, text: 'build a castle', from: 'console', accepted: true, reply: 'x', latency_ms: 0 });
  const done = event('run_end', 10, { reason: 'completed', milestones_reached: 0, steps: 1, elapsed_ms: 10 });
  const r = validate(start, said, done);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /naive instructions must have accepted=false/.test(e)));
});
