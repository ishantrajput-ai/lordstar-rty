import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildStoryReport, renderReport, writeReport } from './report.js';

const naive = {
  runs: 1,
  core_completions: 0,
  core_reached: 3,
  milestones_reached: 3,
  failures_by_mode: { perception_error: 2, memory_loop: 3, latency_stall: 0, no_effect_action: 0, no_progress: 1 },
  time_to_core_ms: null,
  avg_decision_latency_ms: 1500,
  pre_blocks: 0,
  stuck_events: 0,
  llm_vs_code_decisions: { llm: 1, reflex: 0, curriculum: 0 },
};
const harness = {
  ...naive,
  core_completions: 1,
  core_reached: 6,
  milestones_reached: 7,
  time_to_core_ms: 24000,
  avg_decision_latency_ms: 420.125,
  pre_blocks: 2,
  stuck_events: 1,
  llm_vs_code_decisions: { llm: 0.5, reflex: 0.125, curriculum: 0.375 },
};

test('writes a two-column slide report with the real sample, model, seed and metrics', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lordstar-report-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const summary = {
    synthetic: false,
    synthetic_excluded: 1,
    batch: 'seed-42',
    runs: [
      { mode: 'naive', model: 'qwen3.5:9b', seed: 42, time_limit_s: 300, synthetic: false,
        milestones: [{ name: 'log' }] },
      { mode: 'harness', model: 'qwen3.5:9b', seed: 42, time_limit_s: 300, synthetic: false,
        milestones: [{ name: 'log' }, { name: 'furnace' }, { name: 'furnace' }] },
    ],
    comparison: { naive, harness },
  };
  const output = await writeReport(summary, path.join(dir, 'results'));
  assert.equal(output, path.join(dir, 'results', 'report.md'));
  const report = await readFile(output, 'utf8');
  assert.match(report, /\*\*Model\*\* qwen3\.5:9b · \*\*World seed\*\* 42/);
  assert.match(report, /n = 1 run each/);
  assert.match(report, /Excluded 1 synthetic run\./);
  assert.doesNotMatch(report, /SYNTHETIC DATA/);
  assert.match(report, /\| Naive \| Lordstar \|/);
  assert.match(report, /\| Mean time to core six · — \| Mean time to core six · 24 s \|/);
  assert.match(report, /50% \/ 12\.5% \/ 37\.5%/);
  const story = JSON.parse(await readFile(path.join(dir, 'results', 'report.json'), 'utf8'));
  assert.deepEqual(story, buildStoryReport(summary));
  for (const { label, cells, detailCells } of story.rows) {
    const markdown = cells.map((value, i) => `${label} · ${value}${detailCells ? `<br>${detailCells[i]}` : ''}`);
    assert.ok(report.includes(`| ${markdown.join(' | ')} |`));
  }
  assert.deepEqual(story.rows.find(row => row.label === 'Mean milestones'), {
    label: 'Mean milestones',
    cells: ['3 / 6 core', '6 / 6 core'],
    detailCells: ['0 / 4 stretch', '1 / 4 stretch'],
  });
  assert.ok(report.includes(story.sample));
  assert.match(report, /\*\*Batch\*\* seed-42/);
  assert.equal(story.batch, 'seed-42');
  assert.ok(report.includes(`perception error · ${story.naive_failures.perception_error}`));
});

test('labels synthetic, uneven and mixed-setting summaries without inventing values', () => {
  const report = renderReport({
    synthetic: true,
    runs: [
      { model: 'qwen3.5:9b', seed: 42, synthetic: true },
      { model: 'test|model', seed: 99, synthetic: true },
    ],
    comparison: { naive: { ...naive, runs: 0 }, harness: { ...harness, runs: 2 } },
  });
  assert.match(report, /SYNTHETIC DATA/);
  assert.match(report, /n = 0 real runs each/);
  assert.match(report, /Mixed \(qwen3\.5:9b, test\\\|model\)/);
  assert.match(report, /Mixed \(42, 99\)/);
  assert.match(report, /\| Bad proposals vetoed \(total\) · — \| Bad proposals vetoed \(total\) · 2 \|/);
});

test('reports late completions separately and omits the late row when there are none', () => {
  const summary = { runs: [], comparison: { naive, harness } };
  assert.equal(buildStoryReport(summary).late_core_completions, undefined);
  summary.comparison.harness = { ...harness, core_completions: 0, late_core_completions: 1 };
  assert.deepEqual(buildStoryReport(summary).late_core_completions, { naive: 0, harness: 1 });
  assert.match(renderReport(summary), /Core six late \(excluded\) · 1/);
});

test('marks a synthetic-only cottage table in a mixed report while preserving real pickaxe results', () => {
  const comparison = { naive, harness };
  const summary = { by_task: {
    pickaxe: { runs: [{ mode: 'harness', synthetic: false }], comparison },
    house: { runs: [{ mode: 'harness', synthetic: true }], comparison },
  } };
  const story = buildStoryReport(summary);
  assert.equal(story.synthetic, false);
  assert.equal(story.by_task.house.synthetic, true);
  assert.deepEqual(story.by_task.house.rows[0].cells, ['—', '—']);
  assert.deepEqual(story.by_task.pickaxe.rows[0].cells, ['0/1', '1/1']);
  assert.match(renderReport(summary), /## Cottage · SYNTHETIC DATA/);
});
