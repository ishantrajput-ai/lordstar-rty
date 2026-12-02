import assert from 'node:assert/strict';
import test from 'node:test';
import { createReplay, demoRuns, failureStats, inBudgetMilestone, learningSeries, projectRun, sortedRuns, viewerUrl } from './public/model.js';

test('projects milestone timestamps, replay boundaries, decision limit and intervention history', () => {
  const events = [{ type: 'run_start', t: 0 }];
  for (let step = 1; step <= 10; step++) events.push({ type: 'decision', t: step, step });
  events.push(
    { type: 'milestone', name: 'log', t: 12, step: 10 },
    { type: 'failure', mode: 'memory_loop', handled: true, t: 13, step: 10 },
    { type: 'verification', t: 14, phase: 'pre', step: 10 },
    { type: 'memory_write', kind: 'skill', t: 15, step: 10 },
    { type: 'memory_write', kind: 'fact', t: 16, step: 10 },
    { type: 'stuck', t: 17, step: 10 },
    { type: 'decision', source: 'reflex', t: 18, step: 11 },
    { type: 'verification', phase: 'post', t: 19, step: 11 },
    { type: 'milestone', name: 'planks', t: 20, step: 11 },
    { type: 'run_end', t: 25, steps: 11, elapsed_ms: 25 },
  );
  const core = ['log', 'planks'];
  const replay = projectRun(events, 14, core);
  assert.equal(replay.milestones.get('log'), 12);
  assert.equal(replay.timeToCore, null);
  assert.equal(replay.decisions.length, 8);
  assert.equal(replay.decisions[0].step, 3);
  assert.equal(replay.interventions.length, 1);
  assert.equal(replay.notebook.length, 0);
  const complete = projectRun(events, Infinity, core);
  assert.equal(complete.elapsed, 25);
  assert.equal(complete.timeToCore, 20);
  assert.deepEqual(complete.failures.get('memory_loop'), { count: 1, handled: 1 });
  assert.deepEqual(complete.notebook.map(event => event.kind), ['skill', 'fact']);
  assert.deepEqual(complete.interventions.map(event => event.type), ['verification', 'stuck', 'decision']);
});

test('scores boundary milestones and excludes late milestones in both replay and live projections', () => {
  const onTime = { type: 'milestone', name: 'log', t: 300_000 };
  const late = { type: 'milestone', name: 'planks', t: 300_001 };
  assert.equal(inBudgetMilestone(onTime, 300), true);
  assert.equal(inBudgetMilestone(late, 300), false);
  for (const mode of ['naive', 'harness']) {
    const events = [{ type: 'run_start', mode, t: 0, time_limit_s: 300 }, onTime, late];
    const replay = projectRun(events, 300_000, ['log', 'planks']);
    assert.deepEqual([...replay.milestones], [['log', 300_000]]);
    assert.equal(replay.lateMilestones.size, 0);
    const live = projectRun(events, Infinity, ['log', 'planks']);
    assert.deepEqual([...live.milestones], [['log', 300_000]]);
    assert.deepEqual([...live.lateMilestones], [['planks', 300_001]]);
    assert.equal(live.timeToCore, null);
  }
});

test('selects newest run by timestamp and permits only loopback Minecraft viewers', () => {
  const recent = { events: [{ run_id: 'naive-1-20261202T100100', mode: 'naive', run_index: 1 }] };
  const old = { events: [{ run_id: 'naive-9-20261201T100100', mode: 'naive', run_index: 9 }] };
  assert.deepEqual(sortedRuns(new Map([[1, old], [2, recent]]), 'naive'), [recent, old]);
  assert.equal(viewerUrl('http://localhost:3007/'), 'http://localhost:3007/');
  assert.equal(viewerUrl('http://[::1]:3007'), 'http://[::1]:3007/');
  assert.equal(viewerUrl('https://example.org/viewer'), null);
  assert.equal(viewerUrl('javascript:alert(1)'), null);
});

test('keeps unfinished naive logs out of replay and follows newly arriving real harness runs', () => {
  const run = (mode, index, synthetic, complete) => ({
    events: [
      { type: 'run_start', mode, run_index: index, run_id: `${mode}-${index}-20261201T10000${index}`, synthetic },
      ...(complete ? [{ type: 'run_end', t: 100_000 }] : []),
    ],
  });
  const demo = (...entries) => demoRuns(new Map(entries.map(entry => [entry.events[0].run_id, entry])));
  assert.deepEqual(demo(), { recordings: [], live: undefined });
  const fixtures = [run('naive', 3, true, true), run('harness', 3, true, true)];
  assert.deepEqual(demo(...fixtures), { recordings: [fixtures[0]], live: fixtures[1] });
  const recording = run('naive', 1, false, true);
  const live = run('harness', 1, false, false);
  const next = run('harness', 2, false, false);
  assert.deepEqual(demo(recording, run('naive', 2, false, false), live, ...fixtures), { recordings: [recording], live });
  assert.equal(demo(recording, live, next).live, next);
  const replay = createReplay(0);
  replay.use(recording, 100);
  replay.use(demo(recording, live, next).recordings[0], 200);
  assert.equal(replay.time(1100), 1000);
  replay.setSpeed(5, 1100);
  assert.equal(replay.time(2100), 6000);
  replay.toggle(2100);
  assert.equal(replay.time(3000), 6000);
  replay.restart(4000);
  assert.equal(replay.time(5000), 5000);
  assert.equal(replay.time(99_000), 100_000);
});

test('cottage runs stay out of classic recordings, failure totals and learning curves', () => {
  const entry = (mode, index, task, synthetic) => {
    const id = `${mode}-${index}-20261201T100100`;
    return [id, { events: [
      { type: 'run_start', run_id: id, mode, run_index: index, model: 'local', time_limit_s: 300, t: 0, task, synthetic },
      { type: 'run_end', t: 10, elapsed_ms: 10, steps: 1 },
    ] }];
  };
  const recording = entry('naive', 1, 'pickaxe', false);
  const live = entry('harness', 1, undefined, false);
  const cottage = [entry('naive', 2, 'house', false), entry('harness', 2, 'house', false)];
  const runs = new Map([recording, live, ...cottage]);
  assert.deepEqual(demoRuns(runs), { recordings: [recording[1]], live: live[1] });
  assert.deepEqual(learningSeries(runs, ['log']).flatMap(group => group.points.map(point => point.id)), [live[0]]);
  assert.deepEqual(failureStats([...runs.values()], []).modes.map(mode => mode.runs), [1, 1]);
  assert.deepEqual(demoRuns(new Map(cottage)), { recordings: [], live: undefined });
});

test('failure stats use finished real runs and count overlapping failures once per step', () => {
  const a = { type: 'failure', mode: 'memory_loop', step: 1, handled: false };
  const b = { type: 'failure', mode: 'no_progress', step: 1, handled: false };
  const run = (mode, synthetic, events, steps) => ({ events: [
    { type: 'run_start', mode, synthetic },
    ...events,
    ...(steps === undefined ? [] : [{ type: 'run_end', steps }]),
  ] });
  const modes = ['memory_loop', 'no_progress'];
  const fixture = run('naive', true, [a], 1);
  const variant = run('harness', false, [b], 1);
  variant.events[0].variant = 'no-planner';
  assert.equal(failureStats([fixture], modes).synthetic, true);
  assert.equal(failureStats([fixture, run('harness', false, [a])], modes).modes[0].runs, 0);
  const stats = failureStats([
    fixture, run('naive', false, [a, b], 3), run('naive', false, [a], 2),
    run('harness', false, [{ ...a, handled: true }], 1), variant,
  ], modes);
  assert.equal(stats.synthetic, false);
  const [naive, harness] = stats.modes;
  assert.deepEqual([naive.runs, naive.flagged, naive.steps, naive.total], [2, 2, 5, 3]);
  assert.equal(harness.runs, 1);
  assert.equal(harness.failures.no_progress.count, 0);
  assert.deepEqual(harness.failures.memory_loop, { count: 1, handled: 1 });
});

test('learning series includes each finished real harness attempt, with time or core progress and all notes', () => {
  const core = ['log', 'planks'];
  const makeRun = (id, index, changes = {}, events = [], complete = true) => ({
    events: [
      { type: 'run_start', mode: 'harness', synthetic: false, model: 'local', seed: 42, time_limit_s: 300,
        run_id: id, run_index: index, t: 0, ...changes },
      ...events,
      ...(complete ? [{ type: 'run_end', t: 40, elapsed_ms: 40, steps: 1 }] : []),
    ],
  });
  const log = { type: 'milestone', name: 'log', t: 10 };
  const planks = { type: 'milestone', name: 'planks', t: 20 };
  const notes = ['lesson', 'skill', 'fact'].map(kind => ({ type: 'memory_write', kind, text: kind, t: 30 }));
  const runs = [
    makeRun('harness-1-20261201T100001', 1, {}, [log, ...notes]),
    makeRun('harness-2-20261201T100002', 2, {}, [log, planks]),
    makeRun('harness-3-20261201T100003', 3, {}, [log, planks], false),
    makeRun('harness-1-20261201T100004', 1, { seed: 7 }, [log, planks]),
    makeRun('harness-2-20261201T100005', 2, { synthetic: true }, [log, planks]),
    makeRun('harness-1-20261201T100006', 1, {}, [log, planks]),
  ];
  const groups = learningSeries(new Map(runs.map(run => [run.events[0].run_id, run])), core);
  assert.deepEqual(groups.map(group => [group.seed, group.points.map(p => [p.index, p.time, p.milestones])]), [
    [42, [[1, null, 1], [2, 20, 2]]],
    [7, [[1, 20, 2]]],
    [42, [[1, 20, 2]]],
  ]);
  assert.deepEqual(groups[0].points[0].notes, notes);
  assert.equal(groups[0].points[0].time, null);
  assert.equal(groups[0].points[0].timeLimitS, 300);
  assert.equal(groups[0].points[1].verifiedPriorRunId, null);
  assert.match(groups[0].points[1].warning, /No prior notebook run was recorded/);
});

test('learning series verifies explicit earlier notebook sources in the same evaluation and setup', () => {
  const runs = new Map();
  const addRun = (index, timestamp, evaluationId, priorRunId, seed = 42, variant) => {
    const id = `harness-${index}-20261201T10000${timestamp}`;
    runs.set(id, { events: [
      { type: 'run_start', mode: 'harness', synthetic: false, model: 'local', seed, time_limit_s: 300,
        run_id: id, run_index: index, evaluation_id: evaluationId, prior_run_id: priorRunId, variant },
      { type: 'run_end', t: 40, elapsed_ms: 40, steps: 1 },
    ] });
    return id;
  };
  const earlier = addRun(1, 1, 'batch', null);
  const later = addRun(3, 2, 'batch', earlier);
  const otherBatch = addRun(2, 3, 'another batch', earlier);
  const otherSeed = addRun(2, 4, 'batch', earlier, 9);
  const unavailable = addRun(4, 5, 'batch', 'harness-3-20261201T000000');
  const variant = addRun(5, 6, 'batch', later, 42, 'no-planner');
  const groups = learningSeries(runs, ['log']);
  assert.deepEqual(groups[0].points.map(point => point.id), [earlier, later, unavailable]);
  assert.deepEqual(groups.find(group => group.variant === 'no-planner').points.map(point => point.id), [variant]);
  const points = new Map(groups.flatMap(group => group.points.map(point => [point.id, point])));
  assert.equal(points.get(earlier).warning, null);
  assert.equal(points.get(later).priorRunId, earlier);
  assert.equal(points.get(later).verifiedPriorRunId, earlier);
  assert.equal(points.get(later).warning, null);
  for (const id of [otherBatch, otherSeed, unavailable, variant]) {
    assert.equal(points.get(id).verifiedPriorRunId, null);
    assert.match(points.get(id).warning, /Prior notebook run/);
  }
});

test('the live column never shows an ablation variant as Lordstar', async () => {
  const { demoRuns } = await import('./public/model.js');
  const run = (id, variant) => ({ events: [{ type: 'run_start', run_id: id, mode: 'harness', run_index: 1, synthetic: false, ...(variant ? { variant } : {}) }] });
  const runs = new Map([
    ['harness-1-20261130T080000', run('harness-1-20261130T080000')],
    ['harness-1-20261130T090000', run('harness-1-20261130T090000', 'no-planner')],
  ]);
  assert.equal(demoRuns(runs).live.events[0].run_id, 'harness-1-20261130T080000');
});
