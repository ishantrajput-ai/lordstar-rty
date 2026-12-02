import { mkdir } from 'node:fs/promises';
import { writeAtomic } from './publish.js';
import path from 'node:path';
import { inBudgetMilestone } from '../dashboard/public/model.js';
import { pathToFileURL } from 'node:url';
import { FAILURE_MODES, MODES, TASKS, coreFor, eventFiles, readValidatedEvents } from './validate-events.js';

const sum = values => values.reduce((total, value) => total + value, 0);
const average = values => values.length ? sum(values) / values.length : null;
const sources = ['llm', 'reflex', 'curriculum'];
export const TASK_HEADINGS = { pickaxe: 'Stone pickaxe', house: 'Cottage' };
const taskOf = run => run.task ?? 'pickaxe';

function decisionShares(counts) {
  const total = sum(Object.values(counts));
  return Object.fromEntries(sources.map(source => [source, total ? counts[source] / total : null]));
}

export function summarizeRun(events) {
  const start = events[0];
  const end = events.at(-1);
  const task = taskOf(start);
  const coreNames = coreFor(task);
  const milestones = [];
  const core = new Set();
  const allCore = new Set();
  const flaggedSteps = new Set();
  const failures_by_mode = Object.fromEntries(FAILURE_MODES.map(mode => [mode, 0]));
  let time_to_core_ms = null;
  let handled_failures = 0;
  const decisions_by_source = Object.fromEntries(sources.map(source => [source, 0]));
  let decisionLatency = 0;
  let pre_blocks = 0;
  let stuck_events = 0;
  let llmLatency = 0;
  for (const event of events) {
    if (event.type === 'milestone') {
      if (coreNames.includes(event.name)) allCore.add(event.name);
      if (inBudgetMilestone(event, start.time_limit_s)) {
        milestones.push({ name: event.name, t: event.t });
        if (coreNames.includes(event.name)) core.add(event.name);
        if (core.size === coreNames.length) time_to_core_ms ??= event.t;
      }
    }
    if (event.type === 'failure') {
      failures_by_mode[event.mode]++;
      flaggedSteps.add(event.step);
      handled_failures += Number(event.handled);
    }
    if (event.type === 'decision') {
      decisions_by_source[event.source]++;
      decisionLatency += event.latency_ms;
      if (event.source === 'llm') llmLatency += event.latency_ms;
    }
    if (event.type === 'verification' && event.phase === 'pre') pre_blocks++;
    if (event.type === 'stuck') stuck_events++;
  }
  const llm_calls = decisions_by_source.llm;
  const decisionCount = sum(Object.values(decisions_by_source));
  return {
    run_id: start.run_id,
    task,
    mode: start.mode,
    ...(start.mode === 'harness' ? { variant: start.variant ?? 'full' } : {}),
    model: start.model,
    seed: start.seed,
    time_limit_s: start.time_limit_s,
    run_index: start.run_index,
    ...(start.evaluation_id === undefined ? {} : { evaluation_id: start.evaluation_id }),
    synthetic: start.synthetic,
    milestones,
    milestones_reached: new Set(milestones.map(milestone => milestone.name)).size,
    core_reached: core.size,
    time_to_core_ms,
    late_core_completion: time_to_core_ms === null && allCore.size === coreNames.length,
    steps: end.steps,
    elapsed_ms: end.elapsed_ms,
    failures_by_mode,
    unique_flagged_steps: flaggedSteps.size,
    handled_failures,
    llm_calls,
    avg_latency_ms: llm_calls ? llmLatency / llm_calls : null,
    avg_decision_latency_ms: decisionCount ? decisionLatency / decisionCount : null,
    pre_blocks,
    stuck_events,
    decisions_by_source,
    llm_vs_code_decisions: decisionShares(decisions_by_source),
  };
}

function compareGroup(group) {
  const averageField = field => average(group.map(run => run[field]).filter(value => value != null));
  const decisions = Object.fromEntries(sources.map(source => [
    source, sum(group.map(run => run.decisions_by_source?.[source] ?? 0)),
  ]));
  const countDecisions = run => sum(Object.values(run.decisions_by_source ?? {}));
  const decisionCount = sum(Object.values(decisions));
  const latency = sum(group.map(run => (run.avg_decision_latency_ms ?? 0) * countDecisions(run)));
  return {
    runs: group.length,
    core_completions: group.filter(run => run.time_to_core_ms != null).length,
    late_core_completions: group.filter(run => run.late_core_completion).length,
    milestones_reached: averageField('milestones_reached'),
    core_reached: averageField('core_reached'),
    time_to_core_ms: averageField('time_to_core_ms'),
    steps: averageField('steps'),
    elapsed_ms: averageField('elapsed_ms'),
    failures_by_mode: Object.fromEntries(FAILURE_MODES.map(failure => [
      failure, average(group.map(run => run.failures_by_mode[failure])),
    ])),
    unique_flagged_steps: averageField('unique_flagged_steps'),
    handled_failures: averageField('handled_failures'),
    llm_calls: averageField('llm_calls'),
    avg_latency_ms: averageField('avg_latency_ms'),
    avg_decision_latency_ms: decisionCount ? latency / decisionCount : null,
    pre_blocks: sum(group.map(run => run.pre_blocks ?? 0)),
    stuck_events: sum(group.map(run => run.stuck_events ?? 0)),
    llm_vs_code_decisions: decisionShares(decisions),
  };
}

// The unqualified comparison keeps the Stone pickaxe view when both tasks are present.
export function compareModes(runs, task = TASKS.find(name => runs.some(run => taskOf(run) === name)) ?? 'pickaxe') {
  return Object.fromEntries(MODES.map(mode => [
    mode, compareGroup(runs.filter(run => taskOf(run) === task && run.mode === mode
      && (mode !== 'harness' || (run.variant ?? 'full') === 'full'))),
  ]));
}

function taskMarkdown({ task, synthetic, runs, comparison, by_variant, mixed_settings = {} }) {
  const format = value => value == null ? '—' : Number(value.toFixed(2)).toString();
  const metric = (label, get) => `| ${label} | ${MODES.map(mode => format(get(comparison[mode]))).join(' | ')} |`;
  const { evaluation_id: batches, ...settings } = mixed_settings;
  const mixed = Object.entries(settings).map(([key, values]) => `${key.replaceAll('_', ' ')}: ${values.join(', ')}`);
  const rows = [
    `## ${TASK_HEADINGS[task]}${synthetic ? ' · SYNTHETIC DATA' : ''}`,
    ...(mixed.length ? ['', `**Mixed settings in this table** (${mixed.join('; ')}): these runs are not a like-for-like comparison.`] : []),
    ...(!mixed.length && batches ? ['', `Runs from ${batches.length} batches (${batches.join(', ')}), all with the same seed, model and time limit.`] : []),
    '', '| Metric | Naive | Harness |', '| --- | ---: | ---: |',
    metric('Runs', mode => mode.runs),
    metric('Runs reaching all six core milestones in budget', mode => mode.core_completions),
    ...(MODES.some(mode => comparison[mode].late_core_completions)
      ? [metric('Core six late (excluded)', mode => mode.late_core_completions)] : []),
    metric('Milestones per run', mode => mode.milestones_reached),
    metric('Core milestones per run', mode => mode.core_reached),
    metric('Time to core six (mean ms, completed only)', mode => mode.time_to_core_ms),
    ...FAILURE_MODES.map(failure => metric(`${failure.replaceAll('_', ' ')} per run`, mode => mode.failures_by_mode[failure])),
    metric('Failure events per run', mode => mode.runs ? sum(Object.values(mode.failures_by_mode)) : null),
    metric('Unique flagged steps per run', mode => mode.unique_flagged_steps),
    metric('Handled failures per run', mode => mode.handled_failures),
    metric('Mean decision latency (ms)', mode => mode.avg_decision_latency_ms),
    metric('Bad proposals vetoed (total)', mode => mode.pre_blocks),
    metric('Stuck detections (total)', mode => mode.stuck_events),
    ...sources.map(source => metric(`Source of the final move · ${source} (%)`, mode => {
      const share = mode.llm_vs_code_decisions[source];
      return share === null ? null : share * 100;
    })),
    '', 'handled = the harness detected it; this does not prove it recovered', '', '### Learning curve', '',
    '| Mode | Attempt | Milestones | Core milestones | Time to core six (ms) | Data |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
    ...runs.map(run => `| ${run.variant && run.variant !== 'full' ? `harness (${run.variant.replaceAll('|', '\\|')})` : run.mode} | ${run.run_index} | ${run.milestones_reached} | ${run.core_reached} | ${format(run.time_to_core_ms)} | ${run.synthetic ? 'SYNTHETIC' : 'Real'} |`),
    '',
  ];
  if (Object.keys(by_variant).length > 1) {
    rows.push('### Harness variants', '', '| Variant | Runs | Core six in budget | Late (excluded) | Mean core milestones | Mean time to core (ms) |',
      '| --- | ---: | ---: | ---: | ---: | ---: |',
      ...Object.entries(by_variant).map(([name, mode]) =>
        `| ${name.replaceAll('|', '\\|')} | ${mode.runs} | ${mode.runs ? `${mode.core_completions}/${mode.runs}` : '—'} | ${mode.late_core_completions} | ${format(mode.core_reached)} | ${format(mode.time_to_core_ms)} |`), '');
  }
  return rows.join('\n');
}

function markdown(summary) {
  return [
    summary.synthetic ? '# Lordstar summary · SYNTHETIC DATA' : '# Lordstar summary',
    ...(summary.synthetic_excluded ? ['', `Synthetic runs excluded: ${summary.synthetic_excluded}`] : []),
    ...(summary.aborted_excluded ? ['', `Aborted runs excluded (infrastructure, not results): ${summary.aborted_excluded}`] : []),
    ...(summary.duplicates_excluded ? ['', `Duplicate logs excluded (same run id): ${summary.duplicates_excluded}`] : []),
    '', ...Object.values(summary.by_task).map(taskMarkdown),
  ].join('\n');
}

function summarizeTask(task, input) {
  const real = input.some(events => events[0].synthetic === false);
  const selected = real ? input.filter(events => events[0].synthetic === false) : input;
  const runs = selected.map(summarizeRun).sort((a, b) =>
    MODES.indexOf(a.mode) - MODES.indexOf(b.mode) || a.run_index - b.run_index || a.run_id.localeCompare(b.run_id));
  const comparison = compareModes(runs, task);
  const variantRuns = new Map();
  for (const run of runs) {
    if (run.mode !== 'harness' || run.variant === 'full') continue;
    if (!variantRuns.has(run.variant)) variantRuns.set(run.variant, []);
    variantRuns.get(run.variant).push(run);
  }
  const by_variant = Object.fromEntries([
    ['full', comparison.harness],
    ...[...variantRuns].sort(([a], [b]) => a.localeCompare(b)).map(([name, group]) => [name, compareGroup(group)]),
  ]);
  return {
    task,
    heading: TASK_HEADINGS[task],
    synthetic: runs.some(run => run.synthetic),
    synthetic_excluded: input.length - selected.length,
    runs,
    comparison,
    by_variant,
  };
}

/**
 * Which runs may be scored: not aborted (an infrastructure failure, not a result), and each run once (a copied log
 * with the same run id is a duplicate). Returns the eligible runs and what was left out, with counts.
 */
export function eligibleRuns(eventsByRun) {
  const seen = new Set();
  const runs = [];
  const excluded = { aborted: 0, duplicates: 0 };
  for (const events of eventsByRun) {
    const id = events[0]?.run_id;
    if (seen.has(id)) {
      excluded.duplicates++;
      continue;
    }
    seen.add(id);
    if (events.at(-1)?.reason === 'aborted') {
      excluded.aborted++;
      continue;
    }
    runs.push(events);
  }
  return { runs, excluded };
}

/** Settings that differ inside one task's table (seed, model, time limit, evaluation): disclosed, never hidden. */
export function mixedSettings(eventsByRun) {
  const values = { seed: new Set(), model: new Set(), time_limit_s: new Set(), evaluation_id: new Set() };
  for (const events of eventsByRun) for (const key of Object.keys(values)) values[key].add(events[0][key] ?? null);
  return Object.fromEntries(Object.entries(values).filter(([, set]) => set.size > 1).map(([key, set]) => [key, [...set]]));
}

export async function writeSummary(allRuns, outputDir = 'results', { batch } = {}) {
  const { runs: eventsByRun, excluded } = eligibleRuns(allRuns);
  const groups = TASKS.map(task => summarizeTask(task, eventsByRun.filter(events => taskOf(events[0]) === task)));
  for (const group of groups) group.mixed_settings = mixedSettings(eventsByRun.filter(events => taskOf(events[0]) === group.task));
  const present = groups.filter(group => group.runs.length);
  const primary = present[0] ?? groups[0];
  const by_task = Object.fromEntries((present.length ? present : [primary]).map(group => [group.task, group]));
  const report = {
    ...(batch === undefined ? {} : { batch }),
    task: primary.task,
    // the legacy fields describe the primary task's comparison, so their provenance is that task's; any synthetic
    // run anywhere in the report is flagged separately (a fixture must never be published as real)
    synthetic: Boolean(primary.synthetic),
    synthetic_any_task: present.some(group => group.synthetic),
    synthetic_excluded: sum(groups.map(group => group.synthetic_excluded)),
    aborted_excluded: excluded.aborted,
    duplicates_excluded: excluded.duplicates,
    runs: present.flatMap(group => group.runs),
    // Legacy consumers still get a single task, never an aggregate across tasks.
    comparison: primary.comparison,
    by_variant: primary.by_variant,
    by_task,
  };
  if (report.synthetic || report.synthetic_any_task) report.label = 'SYNTHETIC DATA';
  await mkdir(outputDir, { recursive: true });
  await writeAtomic(path.join(outputDir, 'summary.md'), markdown(report));
  await writeAtomic(path.join(outputDir, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--out');
  const out = at >= 0 ? args[at + 1] : 'results';
  if (at >= 0 && !out) throw new Error('Usage: node eval/summarize.js [events.jsonl | runs-dir]... [--out results-dir]');
  const inputs = at >= 0 ? [...args.slice(0, at), ...args.slice(at + 2)] : args;
  const files = (await Promise.all((inputs.length ? inputs : ['runs']).map(eventFiles))).flat();
  const report = await writeSummary(await Promise.all(files.map(readValidatedEvents)), out);
  if (Object.keys(report.by_task).length > 1) console.log(markdown(report));
  if (report.synthetic_excluded) console.log(`Excluded ${report.synthetic_excluded} synthetic runs`);
  console.log(`${report.synthetic ? 'SYNTHETIC DATA · ' : ''}Wrote ${out}/summary.json and ${out}/summary.md`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
