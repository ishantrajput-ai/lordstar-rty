import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const MODES = ['naive', 'harness'];
export const TASKS = ['pickaxe', 'house'];
export const MILESTONES = [
  'log', 'planks', 'crafting_table', 'wooden_pickaxe', 'cobblestone', 'stone_pickaxe',
  'furnace', 'iron_ore', 'iron_ingot', 'iron_pickaxe',
  'house_materials', 'house_foundation', 'house_walls', 'house_roof', 'house_door',
];
export const CORE_MILESTONES = MILESTONES.slice(0, 6);
const houseCore = ['log', 'planks', 'house_materials', 'house_walls', 'house_roof', 'house_door'];

export function coreFor(task) {
  return task === 'house' ? houseCore : CORE_MILESTONES;
}

export const FAILURE_MODES = [
  'perception_error', 'memory_loop', 'latency_stall', 'no_effect_action', 'no_progress',
];

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = value => typeof value === 'string';
const boolean = value => typeof value === 'boolean';
const number = Number.isFinite;
const integer = Number.isInteger;
const count = value => integer(value) && value >= 0;
const positive = value => integer(value) && value > 0;
const nonnegative = value => number(value) && value >= 0;
const meter = value => number(value) && value >= 0 && value <= 20;
const oneOf = values => value => values.includes(value);
const optional = check => value => value === undefined || check(value);
const counts = check => value => object(value) && Object.values(value).every(check);
const action = value => object(value) && string(value.name) && object(value.args);
const repaired = value => object(value) && action(value.from) && string(value.note);
const built = value => object(value) && count(value.placed) && count(value.total) && value.placed <= value.total;
const position = value => object(value) && [value.x, value.y, value.z].every(number);
const runId = value => string(value) && /^(naive|harness)-[1-9]\d*-\d{8}T\d{6}$/.test(value);

const common = { v: value => value === 1, run_id: runId, t: count, type: string };
const fields = {
  run_start: {
    mode: oneOf(MODES), model: string, seed: integer, run_index: positive,
    time_limit_s: positive, viewer_url: optional(string), synthetic: boolean,
    evaluation_id: optional(string), prior_run_id: optional(value => value === null || string(value)),
    variant: (value, event) => value === undefined || (event.mode === 'harness' && string(value)),
    task: optional(oneOf(TASKS)), started_at: optional(count),
  },
  state: { step: count, pos: position, health: meter, food: meter, inventory: counts(count), nearby_blocks: counts(count) },
  decision: {
    step: count, source: oneOf(['llm', 'reflex', 'curriculum']), goal: string, action,
    latency_ms: count, reason: optional(string),
    repaired: optional(repaired), think_ahead: optional(value => value === true),
  },
  action_result: {
    step: count, action, ok: boolean, error: optional(string), duration_ms: nonnegative,
    inventory_delta: counts(integer), moved_blocks: nonnegative,
    built: (value, event) => value === undefined || (event.action?.name === 'build' && built(value)),
  },
  verification: {
    step: count, verdict: oneOf(['effective', 'no_effect', 'partial']),
    detail: string, phase: optional(oneOf(['pre', 'post'])),
  },
  failure: { step: count, mode: oneOf(FAILURE_MODES), detail: string, handled: boolean },
  stuck: { step: count, signal: string, recovery: string },
  memory_write: { step: count, kind: oneOf(['lesson', 'skill', 'fact']), text: string },
  milestone: { step: count, name: oneOf(MILESTONES) },
  // the player told the agent something mid-run (docs/EVENTS.md `instruction`)
  instruction: {
    step: count, text: string, from: value => string(value) && /^(console|chat:.+)$/.test(value), accepted: boolean,
    goal: optional(string), reply: string, notes: optional(value => Array.isArray(value) && value.every(string)),
    plan: optional(string), model: optional(value => value === null || object(value)), latency_ms: count,
  },
  run_end: {
    reason: oneOf(['completed', 'timeout', 'died', 'aborted']),
    milestones_reached: value => count(value) && value <= MILESTONES.length,
    steps: count, elapsed_ms: count,
  },
};

export function isEvent(event) {
  return object(event) && Object.hasOwn(fields, event.type)
    && Object.entries({ ...common, ...fields[event.type] }).every(([key, check]) => check(event[key], event))
    && (event.type !== 'verification' || event.phase !== 'pre' || event.verdict === 'no_effect');
}

export function validateEvents(lines) {
  if (typeof lines === 'string') lines = lines.split(/\r?\n/);
  if (lines.at(-1) === '') lines = lines.slice(0, -1);
  const errors = [];
  const milestones = new Set();
  let start;
  let newGoal = false; // an accepted instruction replaced the task goal
  let starts = 0;
  let ends = 0;
  let previousTime = 0;

  for (const [index, line] of lines.entries()) {
    const report = message => errors.push(`line ${index + 1}: ${message}`);
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      report('invalid JSON');
      continue;
    }
    if (!object(event)) {
      report('expected an event object');
      continue;
    }
    if (index === 0 && event.type !== 'run_start') report('first event must be run_start');
    if (index === lines.length - 1 && event.type !== 'run_end') report('last event must be run_end');
    for (const [key, check] of Object.entries(common)) {
      if (!check(event[key])) report(`invalid ${key}`);
    }
    if (!Object.hasOwn(fields, event.type)) {
      report('unknown event type');
      continue;
    }
    for (const [key, check] of Object.entries(fields[event.type])) {
      if (!check(event[key], event)) report(`invalid ${event.type}.${key}`);
    }
    if (count(event.t)) {
      if (event.t < previousTime) report('t decreased');
      previousTime = event.t;
    }
    if (event.type === 'run_start') {
      starts++;
      start ??= event;
      if (index !== 0) report('run_start must be first');
      if (event.t !== 0) report('run_start.t must be 0');
    }
    if (event.type === 'run_end') {
      ends++;
      if (index !== lines.length - 1) report('run_end must be last');
      if (fields.run_end.milestones_reached(event.milestones_reached) && event.milestones_reached !== milestones.size) {
        report(`run_end.milestones_reached must equal the number of distinct milestone events (expected ${milestones.size}, got ${event.milestones_reached})`);
      }
      // a run whose goal the player changed ends "completed" when THAT goal is done, not the task's core six
      if (event.reason === 'completed' && !newGoal) {
        const missing = coreFor(start?.task).filter(name => !milestones.has(name));
        if (missing.length) report(`completed run is missing core milestone events: ${missing.join(', ')}`);
      }
    }
    if (start && event.run_id !== start.run_id) report('run_id differs from run_start');
    if (start?.mode === 'naive') {
      if (['verification', 'stuck', 'memory_write'].includes(event.type)) report('event requires harness mode');
      if (event.type === 'failure' && event.handled === true) report('naive failures must have handled=false');
      if (event.type === 'decision' && (event.repaired !== undefined || event.think_ahead !== undefined)) {
        report('decision.repaired and decision.think_ahead require harness mode');
      }
    }
    if (event.type === 'verification' && event.phase === 'pre' && event.verdict !== 'no_effect') {
      report('pre verification requires verdict=no_effect');
    }
    // only the harness turns an instruction into a new goal; the model alone just gets the words as text
    if (event.type === 'instruction' && event.accepted === true) {
      if (start?.mode === 'naive') report('naive instructions must have accepted=false');
      else newGoal = true;
    }
    if (event.type === 'milestone' && MILESTONES.includes(event.name)) {
      if (milestones.has(event.name)) report(`duplicate milestone ${event.name}`);
      milestones.add(event.name);
    }
  }
  if (starts !== 1) errors.push('expected exactly one run_start');
  if (ends !== 1) errors.push('expected exactly one run_end');
  return { ok: errors.length === 0, errors };
}

export async function discoverEventFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const found = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === 'events.jsonl') found.push(file);
    else if (entry.isDirectory()) found.push(...await discoverEventFiles(file));
  }
  return found;
}

export async function eventFiles(input) {
  if (!(await stat(input)).isDirectory()) return [input];
  const files = await discoverEventFiles(input);
  if (!files.length) throw new Error(`No events.jsonl files in ${input}`);
  return files;
}

export async function readValidatedEvents(file) {
  const lines = await readFile(file, 'utf8');
  const { ok, errors } = validateEvents(lines);
  if (!ok) throw new Error(`${file}\n${errors.map(error => `  ${error}`).join('\n')}`);
  const events = lines.trimEnd().split(/\r?\n/).map(line => JSON.parse(line));
  const folder = path.basename(path.dirname(path.resolve(file)));
  if ((runId(folder) || path.basename(path.dirname(path.dirname(path.resolve(file)))) === 'runs')
    && events[0].run_id !== folder) {
    throw new Error(`${file}: run_id must match the run directory`);
  }
  return events;
}

async function main() {
  if (process.argv.length !== 3) throw new Error('Usage: node eval/validate-events.js <events.jsonl | runs-dir>');
  for (const file of await eventFiles(process.argv[2])) {
    try {
      await readValidatedEvents(file);
      console.log(`Valid: ${file}`);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
