import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseOptions, runChild, runMatrix } from './run-matrix.js';

const now = new Date('2026-12-02T10:00:00Z');
const stamp = '20261202T100000';

async function workspace(t) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'lordstar-matrix-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const script of ['server/reset-world.sh', 'src/run.js']) {
    await mkdir(path.dirname(path.join(cwd, script)), { recursive: true });
    await writeFile(path.join(cwd, script), '');
  }
  return cwd;
}

async function writeMockLog(cwd, args, reason = 'timeout', count = 0, task = undefined) {
  const get = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
  const run_id = get('--run-id');
  const dir = path.join(cwd, get('--runs-dir'), run_id);
  await mkdir(dir, { recursive: true });
  const events = [
    { v: 1, run_id, t: 0, type: 'run_start', mode: get('--mode'), model: 'mock', seed: Number(get('--seed')),
      run_index: Number(get('--run-index')), time_limit_s: Number(get('--time-limit-s')), synthetic: true,
      evaluation_id: get('--evaluation-id'), variant: get('--variant'), task },
    { v: 1, run_id, t: 10, type: 'run_end', reason, milestones_reached: count, steps: 0, elapsed_ms: 10 },
  ];
  await writeFile(path.join(dir, 'events.jsonl'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
}

test('dry run prints a batch, watchdog and plan with independent indices', async () => {
  const lines = [];
  await runMatrix(parseOptions(['--naive', '2', '--harness', '2', '--seed', '-42', '--time-limit-s', '90', '--dry-run']),
    { now, log: line => lines.push(line), execute: () => assert.fail('dry run spawned a child') });
  assert.match(lines[0], /Batch seed-42-pickaxe-full-20261202T100000 .*Naive first/);
  assert.match(lines[1], /Watchdog 510 s.*Validate each run on exit/);
  assert.equal(lines.filter(line => line === 'bash server/reset-world.sh -42').length, 4);
  const agents = lines.filter(line => line.startsWith('node src/run.js'));
  assert.deepEqual(agents.map(line => line.match(/--run-id (\S+)/)[1]), [
    `naive-1-${stamp}`, `naive-2-${stamp}`, `harness-1-${stamp}`, `harness-2-${stamp}`,
  ]);
  for (const line of agents) {
    assert.match(line, /--task pickaxe/);
    assert.match(line, /--time-limit-s 90 --runs-dir runs\/seed-42-pickaxe-full-/);
  }
  const batch = [];
  await runMatrix(parseOptions(['--naive', '1', '--harness', '0', '--viewer-port', '3007', '--out-dir', 'demo batch', '--dry-run']),
    { now, log: line => batch.push(line) });
  assert.match(batch.at(-1), /--viewer-port 3007 --runs-dir 'runs\/demo batch'/);
  await assert.rejects(runMatrix(parseOptions(['--out-dir', '../escape', '--dry-run'])), /under runs/);
  assert.throws(() => parseOptions(['--viewer-port', '65536']), /Invalid value/);
  assert.throws(() => parseOptions(['--seed', '1.5']), /Invalid value/);
  assert.throws(() => parseOptions(['--task', 'castle']), /Invalid value for --task/);
  assert.throws(() => parseOptions(['--task']), /Invalid value for --task/);
  assert.throws(() => parseOptions(['--time-limit-s', '3000000']), /Invalid value/);
  assert.throws(() => parseOptions(['--naive', '0', '--harness', '0']), /at least one/);
});

test('interleaves attempts, then runs the longer side and passes variant and memory only to harness', async () => {
  const lines = [];
  const options = parseOptions(['--naive', '2', '--harness', '3', '--interleave', '--variant', 'no-planner', '--dry-run']);
  await runMatrix(options, { now, log: line => lines.push(line) });
  assert.match(lines[0], /Batch seed42-pickaxe-no-planner-20261202T100000 .*interleaved/);
  const agents = lines.filter(line => line.startsWith('node src/run.js'));
  assert.deepEqual(agents.map(line => line.match(/--run-id (\S+)/)[1]), [
    `naive-1-${stamp}`, `harness-1-${stamp}`, `naive-2-${stamp}`, `harness-2-${stamp}`, `harness-3-${stamp}`,
  ]);
  for (const line of agents.filter(line => line.includes('--mode naive'))) assert.doesNotMatch(line, /--variant|--memory-dir/);
  for (const line of agents.filter(line => line.includes('--mode harness'))) {
    assert.match(line, /--memory-dir runs\/seed42-pickaxe-no-planner-20261202T100000\/memory-20261202T100000 --variant no-planner/);
  }
});

test('runs reset then agent sequentially and publishes only this batch', async t => {
  const cwd = await workspace(t);
  const options = parseOptions(['--naive', '1', '--harness', '1', '--viewer-port', '3007', '--out-dir', 'runs/matrix']);
  const order = [];
  let active = false;
  const execute = async ([command, script, ...args], receivedCwd, watchdogMs) => {
    assert.equal(receivedCwd, cwd);
    assert.equal(watchdogMs, 720_000);
    assert.equal(active, false);
    active = true;
    order.push(script);
    if (command === 'node') {
      assert.equal(args[args.indexOf('--task') + 1], 'pickaxe');
      assert.equal(args[args.indexOf('--viewer-port') + 1], '3007');
      assert.equal(args[args.indexOf('--runs-dir') + 1], 'runs/matrix');
      await writeMockLog(cwd, args);
    }
    active = false;
  };
  await runMatrix(options, { cwd, now, execute, log: () => {} });
  assert.deepEqual(order, ['server/reset-world.sh', 'src/run.js', 'server/reset-world.sh', 'src/run.js']);
  const summary = JSON.parse(await readFile(path.join(cwd, 'results/summary.json'), 'utf8'));
  assert.equal(summary.label, 'SYNTHETIC DATA');
  assert.match(await readFile(path.join(cwd, 'results/report.md'), 'utf8'), /Synthetic samples · Naive n = 1 · Lordstar n = 1/);
  const report = JSON.parse(await readFile(path.join(cwd, 'results/report.json'), 'utf8'));
  assert.equal(report.synthetic, true);
  assert.equal(report.batch, 'matrix');
  assert.deepEqual(summary.runs.map(run => [run.mode, run.run_index]), [['naive', 1], ['harness', 1]]);
  await assert.rejects(runMatrix(options, { cwd, now, execute, log: () => {} }), /already exists/);
});

test('sets the house time limit, dry-run task label and watchdog while honoring overrides', async () => {
  const lines = [];
  const options = parseOptions(['--naive', '1', '--harness', '1', '--task', 'house', '--dry-run']);
  await runMatrix(options, { now, log: line => lines.push(line) });
  assert.match(lines[0], /Batch seed42-house-full-20261202T100000.*task house/);
  assert.match(lines[1], /Watchdog 840 s/);
  const agents = lines.filter(line => line.startsWith('node src/run.js'));
  assert.equal(agents.length, 2);
  for (const line of agents) assert.match(line, /--task house.*--time-limit-s 420/);
  assert.equal(parseOptions(['--time-limit-s', '450', '--task', 'house'])['time-limit-s'], 450);
});

test('accepts house logs and classifies an agent returning a pickaxe log as invalid', async t => {
  const cwd = await workspace(t);
  const options = parseOptions(['--naive', '1', '--harness', '1', '--task', 'house', '--out-dir', 'house-batch']);
  const execute = async ([command, , ...args], receivedCwd, watchdogMs) => {
    assert.equal(receivedCwd, cwd);
    assert.equal(watchdogMs, 840_000);
    if (command !== 'node') return;
    assert.equal(args[args.indexOf('--task') + 1], 'house');
    const task = args[args.indexOf('--mode') + 1] === 'harness' ? 'house' : undefined;
    await writeMockLog(cwd, args, 'timeout', 0, task);
  };
  await assert.rejects(runMatrix(options, { cwd, now, execute, log: () => {} }), /1 of 2 runs had infrastructure failures/);
  const manifest = JSON.parse(await readFile(path.join(cwd, 'runs', 'house-batch', `infrastructure-failures-${stamp}.json`), 'utf8'));
  assert.deepEqual(manifest.failures, [{
    run_id: `naive-1-${stamp}`, mode: 'naive', run_index: 1, stage: 'validation', kind: 'invalid_log',
    message: 'run_start task is pickaxe, expected house',
  }]);
});

test('records infra failures before starting the next run and keeps the previous results', async t => {
  const cwd = await workspace(t);
  const options = parseOptions(['--naive', '2', '--harness', '2', '--interleave', '--out-dir', 'matrix']);
  const manifest = path.join(cwd, 'runs', 'matrix', `infrastructure-failures-${stamp}.json`);
  const results = path.join(cwd, 'results');
  await mkdir(results);
  const report = path.join(results, 'report.json');
  const previous = '{"batch":"previous"}\n';
  await writeFile(report, previous);

  const order = [];
  const execute = async ([command, , ...args]) => {
    if (command !== 'node') return;
    const id = args[args.indexOf('--run-id') + 1];
    order.push(id);
    if (id.startsWith('naive-1')) {
      await writeMockLog(cwd, args, 'completed', 6);
    } else if (id.startsWith('harness-1')) {
      const saved = JSON.parse(await readFile(manifest, 'utf8'));
      assert.equal(saved.failures[0].kind, 'invalid_log');
      throw Object.assign(new Error('Watchdog exceeded 720 s'), { code: 'WATCHDOG' });
    } else {
      await writeMockLog(cwd, args, id.startsWith('naive') ? 'aborted' : 'timeout');
    }
  };

  await assert.rejects(runMatrix(options, { cwd, now, execute, log: () => {} }), /3 of 4 runs had infrastructure failures/);
  assert.deepEqual(order, [`naive-1-${stamp}`, `harness-1-${stamp}`, `naive-2-${stamp}`, `harness-2-${stamp}`]);
  const saved = JSON.parse(await readFile(manifest, 'utf8'));
  assert.equal(saved.batch, 'matrix');
  assert.deepEqual(saved.failures.map(({ kind, stage }) => [kind, stage]), [
    ['invalid_log', 'validation'], ['watchdog', 'agent'], ['aborted', 'validation'],
  ]);
  for (const name of ['summary.json', 'summary.md', 'report.md']) {
    await assert.rejects(readFile(path.join(results, name)), { code: 'ENOENT' });
  }
  assert.equal(await readFile(report, 'utf8'), previous);
});

test('watchdog kills a real stuck child and reports its closed signal', async () => {
  await assert.rejects(runChild(['node', '-e', 'setInterval(() => {}, 1000)'], process.cwd(), 75),
    { code: 'WATCHDOG', message: /SIGKILL/ });
  await assert.rejects(runChild(['lordstar-test-missing-command'], process.cwd(), 75), { code: 'ENOENT' });
});

test('a misspelled variant fails at parse time, before any world is reset', async () => {
  const { parseOptions } = await import('./run-matrix.js');
  assert.throws(() => parseOptions(['--variant', 'plan-onyl']), /plan-onyl/);
  assert.equal(parseOptions(['--variant', 'plan-only']).variant, 'plan-only');
});
