import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatPitchNumbers } from './pitch-numbers.js';
import { buildStoryReport } from './report.js';
import { compareModes, summarizeRun } from './summarize.js';
import { CORE_MILESTONES } from './validate-events.js';

function summarized(mode, index, reached, vetoes) {
  return summarizeRun([
    { type: 'run_start', mode, synthetic: false, model: 'local', seed: 42, time_limit_s: 300,
      evaluation_id: 'one-batch', run_id: `${mode}-${index}-20261201T110000`, run_index: index },
    ...Array.from({ length: vetoes }, () => ({ type: 'verification', phase: 'pre' })),
    ...CORE_MILESTONES.slice(0, reached).map((name, i) => ({ type: 'milestone', name, t: 1000 * i })),
    { type: 'failure', mode: 'perception_error', step: 5, handled: false },
    { type: 'run_end', steps: 10, elapsed_ms: 20_000 },
  ]);
}

const batch = (runs) => buildStoryReport({ batch: 'one-batch', runs, comparison: compareModes(runs) });

test('uses saved report values and counts pre-action vetoes by attempt', () => {
  const report = batch([
    summarized('naive', 1, 3, 0),
    summarized('harness', 1, 5, 4),
    summarized('harness', 2, 6, 2),
    summarized('harness', 3, 6, 0),
  ]);
  assert.deepEqual(report.veto_attempts, [
    { attempt: 1, vetoes: 4 }, { attempt: 2, vetoes: 2 }, { attempt: 3, vetoes: 0 },
  ]);
  const text = formatPitchNumbers(report);
  assert.match(text, /n = 1 Naive · n = 3 Full Lordstar/);
  assert.match(text, /average of 1 wrong-assumption event per run/);
  assert.match(text, /Naive reached the core six in 0 of 1 run\. Full Lordstar reached the core six in 2 of 3 runs\./);
  assert.match(text, /Each later attempt recorded fewer proposal vetoes/);
  assert.doesNotMatch(text, /memory|faster/i);
});

test('prints counts without inferring a trend and requires a matching cohort', () => {
  const runs = [summarized('harness', 1, 6, 2), summarized('harness', 2, 6, 3)];
  const text = formatPitchNumbers(batch(runs));
  assert.match(text, /Vetoes.*attempt 1, 2 · attempt 2, 3/);
  assert.doesNotMatch(text, /fewer/);
  assert.equal(batch([runs[0], { ...runs[1], seed: 2024 }]).veto_attempts, undefined);
  assert.equal(batch([runs[0], { ...runs[1], evaluation_id: 'another-batch' }]).veto_attempts, undefined);
});

test('refuses synthetic reports or invalid completion denominators', () => {
  assert.throws(() => formatPitchNumbers({ synthetic: true }), /real runs is required/);
  assert.throws(() => formatPitchNumbers({
    synthetic: false, counts: { naive: 1, harness: 1 },
    rows: [{ label: 'Core six reached', cells: ['0/3', '1/1'] }],
  }), /do not match/);
});

test('keeps mixed pitch numbers on pickaxe and requires an explicit path for a cottage-only CLI report', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lordstar-pitch-task-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'results'));
  const pickaxe = { synthetic: false, task: 'pickaxe', counts: { naive: 1, harness: 0 },
    rows: [{ label: 'Core six reached', cells: ['0/1', '—'] }] };
  const house = { synthetic: false, task: 'house', counts: { naive: 0, harness: 1 },
    rows: [{ label: 'Core six reached', cells: ['—', '1/1'] }] };
  const mixed = { ...pickaxe, by_task: { pickaxe, house } };
  assert.match(formatPitchNumbers(mixed), /n = 1 Naive · n = 0 Full Lordstar/);
  assert.doesNotMatch(formatPitchNumbers(mixed), /Cottage/);

  const reportFile = path.join(root, 'results', 'report.json');
  await writeFile(reportFile, JSON.stringify({ ...house, by_task: { house } }));
  const script = fileURLToPath(new URL('./pitch-numbers.js', import.meta.url));
  const run = (args = []) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
  assert.match(run().stderr, /Pass a Cottage report path/);
  const explicit = run([reportFile]);
  assert.equal(explicit.status, 0);
  assert.match(explicit.stdout, /Cottage · n = 0 Naive · n = 1 Full Lordstar/);
  assert.match(explicit.stdout, /Full Lordstar reached the core six in 1 of 1 run/);
});
