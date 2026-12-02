import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildStoryReport, renderReport } from './report.js';
import { compareModes, summarizeRun, writeSummary } from './summarize.js';
import { CORE_MILESTONES, coreFor, eventFiles, readValidatedEvents } from './validate-events.js';

test('counts core progress, handled failures and LLM latency from their events', () => {
  const start = { type: 'run_start', mode: 'harness', run_index: 1, synthetic: true };
  const end = { type: 'run_end', steps: 7, elapsed_ms: 600, milestones_reached: 7 };
  const milestones = [...CORE_MILESTONES.toReversed(), 'furnace']
    .map((name, index) => ({ type: 'milestone', name, t: index * 100 }));
  const result = summarizeRun([
    start, ...milestones,
    { type: 'decision', source: 'llm', latency_ms: 30 },
    { type: 'decision', source: 'llm', latency_ms: 50 },
    { type: 'decision', source: 'reflex', latency_ms: 1000 },
    { type: 'failure', mode: 'memory_loop', step: 5, handled: true },
    { type: 'failure', mode: 'memory_loop', step: 5, handled: false },
    end,
  ]);
  assert.equal(result.core_reached, 6);
  assert.equal(result.time_to_core_ms, 500);
  assert.equal(result.failures_by_mode.memory_loop, 2);
  assert.equal(result.handled_failures, 1);
  assert.equal(result.unique_flagged_steps, 1);
  assert.equal(result.llm_calls, 2);
  assert.equal(result.avg_latency_ms, 40);
  const incomplete = summarizeRun([start, milestones[0], end]);
  assert.equal(incomplete.time_to_core_ms, null);
  assert.equal(incomplete.avg_latency_ms, null);
  const comparison = compareModes([result, incomplete]);
  assert.equal(comparison.harness.time_to_core_ms, 500);
  assert.equal(comparison.harness.core_completions, 1);
  assert.equal(comparison.naive.milestones_reached, null);
});

test('writes clearly labelled fixture reports and learning curve rows', async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'lordstar-summary-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const files = await eventFiles(new URL('../fixtures/runs/', import.meta.url).pathname);
  await writeSummary(await Promise.all(files.map(readValidatedEvents)), output);
  const json = JSON.parse(await readFile(path.join(output, 'summary.json'), 'utf8'));
  const md = await readFile(path.join(output, 'summary.md'), 'utf8');
  assert.equal(json.label, 'SYNTHETIC DATA');
  assert.equal(json.comparison.harness.runs, 3);
  assert.equal(json.comparison.naive.core_completions, 0);
  assert.match(md, /SYNTHETIC DATA/);
  assert.match(md, /\| harness \| 3 \| 7 \| 6 \| \d+ \| SYNTHETIC \|/);
});

test('excludes fixture metrics when real runs exist and weights the decision mix by decisions', async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'lordstar-mixed-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  let index = 0;
  const run = (synthetic, events) => [
    { type: 'run_start', mode: 'harness', model: 'local-9b', seed: 42, run_index: ++index, synthetic,
      run_id: `harness-${index}-20261201T100100` },
    ...events,
    { type: 'run_end', milestones_reached: 0, steps: events.length, elapsed_ms: 100 },
  ];
  const decision = (source, latency_ms) => ({ type: 'decision', source, latency_ms });
  const report = await writeSummary([
    run(true, [decision('llm', 999_999)]),
    run(false, [decision('llm', 100), { type: 'verification', phase: 'pre' }, { type: 'stuck' }]),
    run(false, [decision('llm', 300), decision('curriculum', 0), decision('reflex', 0)]),
  ], output);
  assert.equal(report.synthetic, false);
  assert.equal(report.synthetic_excluded, 1);
  assert.ok(report.runs.every(item => !item.synthetic && item.model === 'local-9b' && item.seed === 42));
  const { harness } = report.comparison;
  assert.equal(harness.avg_decision_latency_ms, 100);
  assert.equal(harness.pre_blocks, 1);
  assert.equal(harness.stuck_events, 1);
  assert.deepEqual(harness.llm_vs_code_decisions, { llm: .5, reflex: .25, curriculum: .25 });
  assert.match(await readFile(path.join(output, 'summary.md'), 'utf8'), /Synthetic runs excluded: 1/);
});

test('counts the inclusive deadline in both modes and records late completion separately', () => {
  const run = (mode, finalTime) => summarizeRun([
    { mode, time_limit_s: 300 },
    ...CORE_MILESTONES.map((name, index) => ({ type: 'milestone', name, t: index === 5 ? finalTime : index })),
    { type: 'milestone', name: 'furnace', t: 300_010 },
    { type: 'run_end', milestones_reached: 7, steps: 7, elapsed_ms: 300_010 },
  ]);
  for (const mode of ['naive', 'harness']) {
    const inTime = run(mode, 300_000);
    const late = run(mode, 300_001);
    assert.equal(inTime.time_to_core_ms, 300_000);
    assert.equal(inTime.milestones_reached, 6);
    assert.equal(late.time_to_core_ms, null);
    assert.equal(late.milestones_reached, 5);
    assert.equal(late.late_core_completion, true);
    const tally = compareModes([inTime, late])[mode];
    assert.equal(tally.core_completions, 1);
    assert.equal(tally.late_core_completions, 1);
    assert.equal(tally.time_to_core_ms, 300_000);
  }
});

test('groups measured ablations separately from baseline and ignores fixture-only variants', async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'lordstar-ablations-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const run = (mode, index, variant, milestones, synthetic = false, late = false) => [
    { mode, run_index: index, run_id: `${mode}-${index}-20261201T100100`, variant, synthetic,
      model: 'local-9b', seed: 42, time_limit_s: 300 },
    ...CORE_MILESTONES.slice(0, milestones).map((name, i) => ({
      type: 'milestone', name, t: late && i === 5 ? 300_001 : 1000 + i * 1000,
    })),
    { type: 'run_end', steps: milestones, elapsed_ms: 300_010 },
  ];
  const summary = await writeSummary([
    run('naive', 1, undefined, 1),
    run('harness', 1, undefined, 6),
    run('harness', 2, 'plan-only', 3),
    run('harness', 3, 'no-planner', 6, false, true),
    run('harness', 4, 'fixture-only', 6, true),
  ], output);
  assert.equal(summary.comparison.harness.runs, 1);
  assert.deepEqual(Object.keys(summary.by_variant), ['full', 'no-planner', 'plan-only']);
  assert.equal(summary.by_variant['no-planner'].late_core_completions, 1);
  const story = buildStoryReport(summary);
  assert.equal(story.ablation.preliminary, true);
  assert.deepEqual(story.ablation.rows, [
    { label: 'Naive', n: 1, cells: ['0/1', '1 / 6 core', '—'] },
    { label: 'Full Lordstar', n: 1, cells: ['1/1', '6 / 6 core', '6 s'] },
    { label: 'no-planner', n: 1, lateExcluded: 1, cells: ['0/1', '5 / 6 core', '—'] },
    { label: 'plan-only', n: 1, cells: ['0/1', '3 / 6 core', '—'] },
  ]);
  assert.match(renderReport(summary), /Core six late \(excluded\) · no-planner: 1/);
  assert.equal(buildStoryReport({ ...summary, synthetic: true }).ablation, undefined);
});

test('scores the house core with its own deadline and preserves its two stretch milestones', () => {
  const milestone = (name, t) => ({ type: 'milestone', name, t });
  const start = { task: 'house', mode: 'harness', time_limit_s: 420, synthetic: true };
  const end = { type: 'run_end', milestones_reached: 9, elapsed_ms: 420_001 };
  const beforeDoor = [
    ...coreFor('house').slice(0, -1).map((name, i) => milestone(name, 10 + i)),
    milestone('crafting_table', 20), milestone('house_foundation', 21), milestone('stone_pickaxe', 22),
  ];
  const timely = summarizeRun([start, ...beforeDoor, milestone('house_door', 420_000), end]);
  assert.equal(timely.task, 'house');
  assert.equal(timely.milestones_reached, 9);
  assert.equal(timely.core_reached, 6);
  assert.equal(timely.time_to_core_ms, 420_000);
  const late = summarizeRun([start, ...beforeDoor, milestone('house_door', 420_001), end]);
  assert.equal(late.core_reached, 5);
  assert.equal(late.milestones_reached, 8);
  assert.equal(late.time_to_core_ms, null);
  assert.equal(late.late_core_completion, true);
  const pickaxe = summarizeRun([{ ...start, task: undefined }, ...beforeDoor, milestone('house_door', 420_000), end]);
  assert.equal(pickaxe.task, 'pickaxe');
  assert.equal(pickaxe.core_reached, 4);
  assert.equal(pickaxe.time_to_core_ms, null);
});

test('mixed summaries partition task before mode, variant and synthetic filtering', async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'lordstar-tasks-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const run = (run_id, task, mode, n, variant, synthetic = false) => [
    { type: 'run_start', run_id, task, mode, model: 'test', seed: 42, run_index: 1,
      time_limit_s: task === 'house' ? 420 : 300, synthetic, variant },
    ...coreFor(task).slice(0, n).map((name, index) => ({ type: 'milestone', name, t: 1000 + index * 500 })),
    { type: 'run_end', milestones_reached: n, steps: 8, elapsed_ms: 10_000 },
  ];
  const summary = await writeSummary([
    run('naive-1-20261201T101000', undefined, 'naive', 3),
    run('harness-1-20261201T101000', undefined, 'harness', 6),
    run('naive-1-20261201T101500', 'house', 'naive', 2),
    run('harness-1-20261201T101500', 'house', 'harness', 4),
    run('harness-1-20261201T102000', 'house', 'harness', 5, 'no-planner'),
    run('harness-1-20261201T103000', 'house', 'harness', 6, 'fixture-only', true),
  ], output);
  assert.equal(summary.synthetic_excluded, 1);
  assert.deepEqual(Object.keys(summary.by_task), ['pickaxe', 'house']);
  assert.equal(summary.by_task.house.comparison.naive.core_reached, 2);
  assert.equal(summary.by_task.house.comparison.harness.core_reached, 4);
  assert.equal(summary.by_task.house.by_variant['no-planner'].runs, 1);
  assert.equal(summary.by_task.house.by_variant['fixture-only'], undefined);
  assert.equal(summary.by_task.pickaxe.comparison.harness.core_reached, 6);
  assert.equal(summary.comparison.harness.core_reached, 6);
  assert.match(await readFile(path.join(output, 'summary.md'), 'utf8'), /## Stone pickaxe[\s\S]+## Cottage/);
  const story = buildStoryReport(summary);
  assert.equal(story.task, 'pickaxe');
  assert.deepEqual(story.by_task.house.counts, { naive: 1, harness: 1 });
  assert.deepEqual(story.by_task.house.rows.find(row => row.label === 'Mean milestones').detailCells, ['0 / 2 stretch', '0 / 2 stretch']);
  assert.equal(story.by_task.house.ablation.rows.at(-1).label, 'no-planner');
  assert.equal(story.by_task.pickaxe.ablation, undefined);
  assert.match(renderReport(summary), /## Stone pickaxe[\s\S]+## Cottage/);
});

test('scoring leaves out aborted runs and duplicate logs, and discloses mixed settings', async () => {
  const { eligibleRuns, mixedSettings } = await import('./summarize.js');
  const mk = (id, reason, seed = 42) => [
    { v: 1, run_id: id, t: 0, type: 'run_start', mode: 'naive', model: 'm', seed, run_index: 1, time_limit_s: 300, synthetic: true },
    { v: 1, run_id: id, t: 10, type: 'run_end', reason, milestones_reached: 0, steps: 0, elapsed_ms: 10 },
  ];
  const { runs, excluded } = eligibleRuns([mk('naive-1-20261201T000000', 'timeout'), mk('naive-1-20261201T000000', 'timeout'), mk('naive-2-20261201T000000', 'aborted')]);
  assert.equal(runs.length, 1);
  assert.deepEqual(excluded, { aborted: 1, duplicates: 1 });
  assert.deepEqual(mixedSettings([mk('a', 'timeout', 42), mk('b', 'timeout', 7)]), { seed: [42, 7] });
  assert.deepEqual(mixedSettings([mk('a', 'timeout'), mk('b', 'timeout')]), {});
});
