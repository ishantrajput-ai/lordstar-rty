import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function loadDotEnv() {
  const file = path.join(ROOT, '.env');
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#')) out[m[1]] = m[2];
  }
  return out;
}

export function loadConfig(argv = process.argv.slice(2)) {
  const env = { ...loadDotEnv(), ...process.env };
  const { values } = parseArgs({
    args: argv,
    options: {
      mode: { type: 'string', default: 'naive' },
      seed: { type: 'string', default: '42' },
      'run-id': { type: 'string' },
      'run-index': { type: 'string', default: '1' },
      'time-limit-s': { type: 'string', default: '300' },
      'runs-dir': { type: 'string', default: path.join(ROOT, 'runs') },
      'memory-dir': { type: 'string' }, // default: memory/<task> (a cottage attempt never reads pickaxe notes)
      'viewer-port': { type: 'string' },
      'evaluation-id': { type: 'string' },
      variant: { type: 'string' },
      record: { type: 'boolean', default: false },
      task: { type: 'string', default: 'pickaxe' },
    },
  });
  if (values.variant && !['full', 'no-planner', 'plan-only'].includes(values.variant)) throw new Error(`--variant must be full|no-planner|plan-only, got ${values.variant}`);
  if (!['pickaxe', 'house'].includes(values.task)) throw new Error(`--task must be pickaxe|house, got ${values.task}`);
  if (!['naive', 'harness'].includes(values.mode)) throw new Error(`--mode must be naive|harness, got ${values.mode}`);
  const int = (name, lo) => {
    const n = Number(values[name]);
    if (!Number.isInteger(n) || n < lo) throw new Error(`--${name} must be an integer >= ${lo}, got ${values[name]}`);
    return n;
  };
  int('seed', -(2 ** 31));
  int('time-limit-s', 1);
  int('run-index', 1);
  if (values['run-id'] && !/^(naive|harness)-[1-9]\d*-\d{8}T\d{6}$/.test(values['run-id'])) throw new Error(`--run-id must look like harness-1-20261202T170000, got ${values['run-id']}`);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  const runIndex = Number(values['run-index']);
  return {
    root: ROOT,
    mode: values.mode,
    seed: Number(values.seed),
    runIndex,
    runId: values['run-id'] || `${values.mode}-${runIndex}-${stamp}`,
    timeLimitS: Number(values['time-limit-s']),
    runsDir: path.resolve(values['runs-dir']),
    memoryDir: values['memory-dir'] ? path.resolve(values['memory-dir']) : path.join(ROOT, 'memory', values.task),
    viewerPort: values['viewer-port'] ? Number(values['viewer-port']) : null,
    record: values.record,
    task: values.task,
    controlPort: Number(env.LORDSTAR_CONTROL_PORT || 3010),
    evaluationId: values['evaluation-id'] || null,
    variant: values.mode === 'harness' && values.variant && values.variant !== 'full' ? values.variant : null,
    ollamaHost: env.OLLAMA_HOST || 'http://localhost:11434',
    model: env.OLLAMA_MODEL || 'qwen3.5:9b',
    mcHost: env.MC_HOST || 'localhost',
    mcPort: Number(env.MC_PORT || 25565),
    mcVersion: env.MC_VERSION || '1.20.4',
  };
}
