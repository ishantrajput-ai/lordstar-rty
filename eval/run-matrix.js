import { spawn } from 'node:child_process';
import { acquireLease } from '../server/lease.js';
import { lstat, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MODES, TASKS, readValidatedEvents } from './validate-events.js';
import { writeSummary } from './summarize.js';
import { writeReport } from './report.js';

const root = fileURLToPath(new URL('../', import.meta.url));
// model warm-up (up to 240 s) and connecting happen before the in-game clock starts, and the recorder and outro
// after it ends: the grace covers both, so an accepted run always got its full playing time
const watchdogGraceS = 420;
const maxTimeLimitS = Math.floor(2_147_483_647 / 1000) - watchdogGraceS;
const usage = [
  'Usage: node eval/run-matrix.js [--task pickaxe|house] [--naive 3] [--harness 3] [--seed 42] [--time-limit-s SECONDS]',
  '       [--viewer-port PORT] [--out-dir BATCH] [--results-dir DIR] [--interleave] [--variant NAME] [--dry-run]',
  'Time limit defaults to 300 s for pickaxe and 420 s for house.',
  'Use a batch name that identifies the task, seed and variant, e.g. --out-dir seed42-pickaxe-no-planner --variant no-planner.',
].join('\n');

export function parseOptions(args) {
  const options = {
    task: 'pickaxe', naive: 3, harness: 3, seed: 42, 'time-limit-s': undefined, 'viewer-port': undefined,
    'out-dir': undefined, 'results-dir': 'results', interleave: false, variant: undefined, 'dry-run': false,
  };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const key = flag.slice(2);
    if (!flag.startsWith('--') || !Object.hasOwn(options, key)) throw new Error(`Unknown option ${flag}.\n${usage}`);
    if (typeof options[key] === 'boolean') {
      options[key] = true;
      continue;
    }
    const raw = args[++i];
    if (key === 'task') {
      if (!TASKS.includes(raw)) throw new Error(`Invalid value for ${flag}.\n${usage}`);
      options.task = raw;
      continue;
    }
    if (key === 'out-dir' || key === 'variant' || key === 'results-dir') {
      if (!raw?.trim() || raw.startsWith('--')) throw new Error(`Invalid value for ${flag}.\n${usage}`);
      // a typo must fail here, before any lease or world reset, not after the baseline runs have used up the time
      if (key === 'variant' && !['full', 'no-planner', 'plan-only'].includes(raw)) throw new Error(`Invalid value for ${flag}: ${raw} (full|no-planner|plan-only).\n${usage}`);
      options[key] = raw;
      continue;
    }
    const value = Number(raw);
    if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(value)
      || (key !== 'seed' && value < 0)
      || (key === 'time-limit-s' && (value === 0 || value > maxTimeLimitS))
      || (key === 'viewer-port' && (value < 1 || value > 65535))) {
      throw new Error(`Invalid value for ${flag}.\n${usage}`);
    }
    options[key] = value;
  }
  if (!options.naive && !options.harness) throw new Error('Specify at least one run');
  options['time-limit-s'] ??= options.task === 'house' ? 420 : 300;
  return options;
}

function plan(options, timestamp, runsDir, evaluationId) {
  const memoryDir = path.join(runsDir, `memory-${timestamp}`);
  const runs = MODES.flatMap(mode => Array.from({ length: options[mode] }, (_, i) => {
    const index = i + 1;
    const id = `${mode}-${index}-${timestamp}`;
    const harness = mode === 'harness';
    return { id, mode, index, commands: [
      ['bash', 'server/reset-world.sh', String(options.seed)],
      ['node', 'src/run.js', '--mode', mode, '--task', options.task, '--seed', String(options.seed), '--run-id', id,
        '--run-index', String(index), '--time-limit-s', String(options['time-limit-s']),
        ...(options['viewer-port'] === undefined ? [] : ['--viewer-port', String(options['viewer-port'])]),
        '--runs-dir', runsDir, '--evaluation-id', evaluationId,
        ...(harness ? ['--memory-dir', memoryDir] : []),
        ...(harness && options.variant !== undefined ? ['--variant', options.variant] : [])],
    ] };
  }));
  return options.interleave ? runs.sort((a, b) => a.index - b.index) : runs;
}

export function runChild([command, ...args], cwd, watchdogMs) {
  return new Promise((resolve, reject) => {
    const proc = spawn(command === 'node' ? process.execPath : command, args, { cwd, stdio: 'inherit' });
    let spawnError;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, watchdogMs);
    proc.once('error', error => { spawnError = error; });
    proc.once('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) reject(Object.assign(new Error(`Watchdog exceeded ${watchdogMs / 1000} s (${signal ?? `exit ${code}`})`), { code: 'WATCHDOG' }));
      else if (spawnError) reject(spawnError);
      else if (code === 0) resolve();
      else reject(new Error(`${printCommand([command, ...args])} failed (${signal ?? `exit ${code}`})`));
    });
  });
}

function outputPath(cwd, option) {
  const root = path.resolve(cwd, 'runs');
  const repoRelative = option === 'runs' || option.startsWith('runs' + path.sep);
  const candidate = path.resolve(repoRelative ? cwd : root, option);
  if (!candidate.startsWith(root + path.sep)) throw new Error('--out-dir must identify a batch folder under runs/');
  return candidate;
}

const printCommand = command => command.map(arg => /^[a-zA-Z0-9_./:-]+$/.test(arg)
  ? arg : "'" + arg.replaceAll("'", "'\\''") + "'").join(' ');

export async function runMatrix(options, { cwd = root, now = new Date(), execute = runChild, log = console.log } = {}) {
  const timestamp = now.toISOString().replace(/[-:]/g, '').slice(0, 15);
  const variant = (options.variant ?? 'full').replace(/[^a-zA-Z0-9_-]+/g, '-');
  const runsDir = outputPath(cwd, options['out-dir'] ?? `seed${options.seed}-${options.task}-${variant}-${timestamp}`);
  const batch = path.basename(runsDir);
  const relativeRunsDir = path.relative(cwd, runsDir);
  const evaluationId = batch.endsWith(timestamp) ? batch : `${batch}-${timestamp}`;
  const runs = plan(options, timestamp, relativeRunsDir, evaluationId);
  const manifest = path.join(relativeRunsDir, `infrastructure-failures-${timestamp}.json`);
  const watchdogMs = (options['time-limit-s'] + watchdogGraceS) * 1000;
  log(`Batch ${batch} · ${relativeRunsDir} · ${options.interleave ? 'interleaved' : 'Naive first'} · task ${options.task} · Lordstar variant ${options.variant ?? 'full'}`);
  log(`Watchdog ${watchdogMs / 1000} s per child (SIGKILL). Validate each run on exit and publish results only if all runs pass.`);
  if (options['dry-run']) {
    log(`Infrastructure failures are recorded in ${manifest}. The matrix continues and exits non-zero if any run fails validation or execution.`);
    for (const { commands } of runs) for (const command of commands) log(printCommand(command));
    return;
  }

  for (const script of ['server/reset-world.sh', 'src/run.js']) {
    const info = await stat(path.join(cwd, script)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!info?.isFile()) throw new Error(`Missing ${script}. Use --dry-run to print the matrix commands.`);
  }
  let dir = cwd;
  for (const component of relativeRunsDir.split(path.sep)) {
    dir = path.join(dir, component);
    await mkdir(dir).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!(await lstat(dir)).isDirectory()) throw new Error(`Expected an output directory: ${dir}`);
  }
  for (const { id } of runs) {
    const dir = path.join(runsDir, id);
    const existing = await lstat(dir).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing) throw new Error(`Run path already exists: ${dir}`);
  }

  // the world lease (server/lease.js): no other launcher may reset this world until the whole batch is done
  const release = acquireLease(path.join(cwd, 'server', '.lease'));
  const failures = [];
  const events = [];
  try {
  for (const { id, mode, index, commands } of runs) {
    let stage = 'reset';
    let kind = 'process_error';
    try {
      for (const command of commands) {
        log(printCommand(command));
        await execute(command, cwd, watchdogMs);
        stage = 'agent';
      }
      stage = 'validation';
      kind = 'invalid_log';
      const validated = await readValidatedEvents(path.join(runsDir, id, 'events.jsonl'));
      const start = validated[0];
      if (start.mode !== mode || start.seed !== options.seed || start.run_index !== index
        || start.time_limit_s !== options['time-limit-s'] || start.evaluation_id !== evaluationId
        || (start.variant ?? 'full') !== (mode === 'harness' ? options.variant ?? 'full' : 'full')) {
        throw new Error('run_start settings differ from the planned run');
      }
      if (validated.at(-1).reason === 'aborted') {
        kind = 'aborted';
        throw new Error('agent reported an aborted run');
      }
      const task = start.task ?? 'pickaxe';
      if (task !== options.task) throw new Error(`run_start task is ${task}, expected ${options.task}`);
      events.push(validated);
    } catch (error) {
      if (error.code === 'WATCHDOG') kind = 'watchdog';
      failures.push({ run_id: id, mode, run_index: index, stage, kind, message: error.message });
      await writeFile(path.join(cwd, manifest), JSON.stringify({ batch, failures }, null, 2) + '\n');
      log(`Infrastructure failure for ${id} (${stage}): ${error.message}`);
    }
  }
  } finally {
    release();
  }
  if (failures.length) {
    throw new Error(`${failures.length} of ${runs.length} runs had infrastructure failures. See ${manifest}. Results were not updated.`);
  }
  const results = path.resolve(cwd, options['results-dir'] ?? 'results');
  const summary = await writeSummary(events, results, { batch });
  await writeReport(summary, results);
  const shown = path.relative(cwd, results) || '.';
  log(`${summary.synthetic ? 'SYNTHETIC DATA · ' : ''}Wrote ${shown}/summary.json, ${shown}/summary.md, ${shown}/report.md and ${shown}/report.json`);
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  Promise.resolve().then(() => runMatrix(parseOptions(process.argv.slice(2)))).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
