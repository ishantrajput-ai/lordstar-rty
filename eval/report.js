import { mkdir, readFile } from 'node:fs/promises';
import { writeAtomic } from './publish.js';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FAILURE_MODES, MODES, TASKS, coreFor } from './validate-events.js';
import { TASK_HEADINGS } from './summarize.js';

const SOURCES = ['llm', 'reflex', 'curriculum'];
const NA = '—';
const stretchMilestones = {
  pickaxe: new Set(['furnace', 'iron_ore', 'iron_ingot', 'iron_pickaxe']),
  house: new Set(['crafting_table', 'house_foundation']),
};
const number = value => Number.isFinite(value) ? Number(value.toFixed(2)).toString() : NA;
const withUnit = (value, unit) => Number.isFinite(value) ? `${number(value)} ${unit}` : NA;
const percent = value => Number.isFinite(value) ? `${number(value * 100)}%` : NA;

function markdownText(value) {
  return String(value).replace(/\s+/g, ' ').replace(/[\\`*_{}\[\]<>|!]/g, '\\$&');
}

function vetoAttempts(runs, expectedCount) {
  const attempts = runs.filter(run => run.synthetic === false && run.mode === 'harness' && (run.variant ?? 'full') === 'full')
    .sort((a, b) => a.run_index - b.run_index);
  if (!attempts.length || attempts.length !== expectedCount) return undefined;

  // Existing matrix logs without an evaluation ID still share the batch timestamp in their IDs.
  const cohort = run => {
    const id = run.evaluation_id ?? run.run_id?.match(/^harness-[1-9]\d*-(\d{8}T\d{6})$/)?.[1];
    return id && typeof run.model === 'string' && Number.isInteger(run.seed) && Number.isInteger(run.time_limit_s)
      ? JSON.stringify([id, run.model, run.seed, run.time_limit_s]) : null;
  };
  const key = cohort(attempts[0]);
  if (!key || !attempts.every((run, index) => run.run_index === index + 1 && cohort(run) === key
    && Number.isSafeInteger(run.pre_blocks) && run.pre_blocks >= 0)) return undefined;
  return attempts.map(run => ({ attempt: run.run_index, vetoes: run.pre_blocks }));
}

function buildTaskStory(task, summary, batch) {
  const stretch = stretchMilestones[task];
  const runs = Array.isArray(summary?.runs) ? summary.runs.filter(run => run && typeof run === 'object') : [];
  const synthetic = summary?.synthetic === true || runs.some(run => run.synthetic === true);
  const columns = MODES.map(mode => summary?.comparison?.[mode]);
  const count = mode => Number.isSafeInteger(mode?.runs) && mode.runs >= 0 ? mode.runs : 0;
  const [naive, harness] = columns.map(count);
  const veto_attempts = synthetic ? undefined : vetoAttempts(runs, harness);
  const settings = field => {
    const values = [...new Set(runs.map(run => run[field] ?? NA))];
    if (values.length > 1) return `Mixed (${values.join(', ')})`;
    return String(values[0] ?? NA);
  };
  const sample = naive === harness ? `n = ${naive} run${naive === 1 ? '' : 's'} each`
    : `n = ${naive} Naive run${naive === 1 ? '' : 's'} · n = ${harness} Lordstar run${harness === 1 ? '' : 's'}`;
  const row = (label, metric) => ({ label, cells: columns.map((mode, i) => !synthetic && count(mode) ? metric(mode, MODES[i]) : NA) });
  const failureAverage = mode => {
    const values = FAILURE_MODES.map(kind => mode.failures_by_mode?.[kind]);
    return number(values.every(Number.isFinite) ? values.reduce((total, value) => total + value, 0) : null);
  };
  const completion = mode => Number.isFinite(mode.core_completions) ? `${mode.core_completions}/${mode.runs}` : NA;
  const meanTime = mode => withUnit(Number.isFinite(mode.time_to_core_ms) ? mode.time_to_core_ms / 1000 : null, 's');
  const meanCore = mode => withUnit(mode.core_reached, `/ ${coreFor(task).length} core`);
  const variants = synthetic ? [] : Object.entries(summary?.by_variant ?? {})
    .filter(([name, mode]) => name !== 'full' && count(mode));
  const ablationRows = variants.length ? [['Naive', columns[0]], ['Full Lordstar', columns[1]], ...variants]
    .map(([label, mode]) => ({
      label,
      n: count(mode),
      ...(mode?.late_core_completions > 0 ? { lateExcluded: mode.late_core_completions } : {}),
      cells: count(mode) ? [completion(mode), meanCore(mode), meanTime(mode)] : [NA, NA, NA],
    })) : [];
  const lateCounts = columns.map(mode => !synthetic && count(mode) ? (mode.late_core_completions ?? 0) : null);
  const hasLateCompletions = lateCounts.some(value => value > 0);
  const milestones = row('Mean milestones', meanCore);
  milestones.detailCells = row('Stretch milestones', (mode, name) => {
    const sample = runs.filter(run => run.mode === name && (name !== 'harness' || (run.variant ?? 'full') === 'full'));
    if (sample.length !== mode.runs || sample.some(run => !Array.isArray(run.milestones))) return '— stretch';
    const total = sample.reduce((count, run) => count + new Set(run.milestones
      .filter(milestone => stretch.has(milestone?.name)).map(milestone => milestone.name)).size, 0);
    return `${number(total / mode.runs)} / ${stretch.size} stretch`;
  }).cells;
  return {
    task,
    heading: TASK_HEADINGS[task],
    synthetic,
    batch,
    sample: synthetic ? 'n = 0 real runs each' : sample,
    counts: synthetic ? { naive: 0, harness: 0 } : { naive, harness },
    preliminary: synthetic || naive < 3 || harness < 3,
    ...(veto_attempts ? { veto_attempts } : {}),
    ...(ablationRows.length ? { ablation: { preliminary: ablationRows.some(row => row.n < 3), rows: ablationRows } } : {}),
    ...(hasLateCompletions ? { late_core_completions: { naive: lateCounts[0], harness: lateCounts[1] } } : {}),
    model: settings('model'), seed: settings('seed'), time_limit_s: settings('time_limit_s'),
    naive_failures: Object.fromEntries(FAILURE_MODES.map(kind => [
      kind, !synthetic && naive ? number(columns[0].failures_by_mode?.[kind]) : NA,
    ])),
    rows: [
      row('Core six reached', completion),
      ...(hasLateCompletions ? [row('Core six late (excluded)', mode => number(mode.late_core_completions ?? 0))] : []),
      milestones,
      row('Mean time to core six', meanTime),
      row('Failure events per run', failureAverage),
      row('Unique flagged steps per run', mode => number(mode.unique_flagged_steps)),
      row('Bad proposals vetoed per run', (mode, name) => name === 'naive' ? '0' : number(
        Number.isFinite(mode.pre_blocks) ? mode.pre_blocks / mode.runs : null,
      )),
    ],
  };
}

function taskGroups(summary) {
  const tasks = TASKS.filter(task => summary?.by_task?.[task]);
  if (tasks.length) return tasks.map(task => [task, summary.synthetic === true
    ? { ...summary.by_task[task], synthetic: true } : summary.by_task[task]]);
  return [[summary?.task === 'house' ? 'house' : 'pickaxe', summary]];
}

export function buildStoryReport(summary) {
  const batch = typeof summary?.batch === 'string' ? summary.batch : null;
  const groups = taskGroups(summary);
  const by_task = Object.fromEntries(groups.map(([task, group]) => [task, buildTaskStory(task, group, batch)]));
  return { ...Object.values(by_task)[0], by_task };
}

function renderTaskReport(summary, story) {
  const { comparison } = summary;
  const columns = MODES.map(mode => comparison[mode]);
  const row = (label, cells, details) => `| ${cells.map((value, index) => {
    const detail = details?.[index];
    return `${label} · ${value}${detail && detail !== NA ? `<br>${detail}` : ''}`;
  }).join(' | ')} |`;
  const extra = (label, metric) => row(label, columns.map(mode => mode.runs ? metric(mode) : NA));
  const decisionMix = mode => {
    const shares = SOURCES.map(source => mode.llm_vs_code_decisions?.[source]);
    return shares.every(Number.isFinite) ? shares.map(percent).join(' / ') : NA;
  };
  const lines = [
    `## ${story.heading}${story.synthetic ? ' · SYNTHETIC DATA' : ''}`,
    '',
    `**Model** ${markdownText(story.model)} · **World seed** ${markdownText(story.seed)} · **Time limit** ${markdownText(story.time_limit_s)} s`,
    '',
    story.sample + (story.preliminary ? ' · Preliminary' : ''),
  ];
  lines.push(
    '', '| Naive | Lordstar |', '| --- | --- |',
    ...story.rows.map(({ label, cells, detailCells }) => row(label, cells, detailCells)),
    '', 'Mean time to core six uses only runs that reached all six within the time limit.', '',
    '### Naive failure modes per run', '',
    ...Object.entries(story.naive_failures).map(([mode, value]) => `- ${mode.replaceAll('_', ' ')} · ${value}`),
    '', story.synthetic ? '### Synthetic sample metrics' : '### Additional metrics', '',
    ...(story.synthetic ? [`Synthetic samples · Naive n = ${columns[0].runs} · Lordstar n = ${columns[1].runs}`, ''] : []),
    '| Naive | Lordstar |', '| --- | --- |',
    extra('Mean decision latency', mode => withUnit(mode.avg_decision_latency_ms, 'ms')),
    extra('Bad proposals vetoed (total)', mode => number(mode.pre_blocks)),
    extra('Stuck detections', mode => number(mode.stuck_events)),
    extra('Source of the final move (LLM / reflex / curriculum)', decisionMix),
    '',
  );
  if (story.ablation) {
    lines.push('### Ablation table', '',
      ...(story.ablation.preliminary ? ['Preliminary. At least one row has fewer than three runs.', ''] : []),
      '| Mode | Sample | Core six reached | Mean core milestones | Mean time to core six |',
      '| --- | ---: | ---: | ---: | ---: |',
      ...story.ablation.rows.map(({ label, n, cells }) => `| ${markdownText(label)} | n = ${n} | ${cells.join(' | ')} |`), '');
    const lateVariants = story.ablation.rows.filter(row => row.lateExcluded);
    if (lateVariants.length) lines.push(`Core six late (excluded) · ${lateVariants.map(row => `${markdownText(row.label)}: ${row.lateExcluded}`).join(' · ')}`, '');
  }
  return lines.join('\n');
}

export function renderReport(summary, story = buildStoryReport(summary)) {
  const groups = taskGroups(summary);
  const allSynthetic = groups.every(([task]) => story.by_task[task].synthetic);
  const title = allSynthetic ? '# Lordstar demo report · SYNTHETIC DATA' : '# Lordstar demo report';
  const lines = [title, ''];
  if (story.batch) lines.push(`**Batch** ${markdownText(story.batch)}`, '');
  const excluded = summary.synthetic_excluded ?? 0;
  if (excluded) lines.push(`Excluded ${excluded} synthetic run${excluded === 1 ? '' : 's'}.`, '');
  lines.push(...groups.map(([task, group]) => renderTaskReport(group, story.by_task[task])));
  return lines.join('\n');
}

export async function writeReport(summary, outputDir = 'results') {
  const story = buildStoryReport(summary);
  await mkdir(outputDir, { recursive: true });
  const output = path.join(outputDir, 'report.md');
  await writeAtomic(output, renderReport(summary, story));
  await writeAtomic(path.join(outputDir, 'report.json'), JSON.stringify(story, null, 2) + '\n');
  return output;
}

async function main() {
  if (process.argv.length > 3) throw new Error('Usage: node eval/report.js [path-to-summary.json]');
  const summaryFile = process.argv[2] ?? 'results/summary.json';
  const summary = JSON.parse(await readFile(summaryFile, 'utf8'));
  if (!Array.isArray(summary?.runs) || !MODES.every(mode => Number.isInteger(summary.comparison?.[mode]?.runs))) {
    throw new Error(`Invalid evaluation summary: ${summaryFile}`);
  }
  console.log(`Wrote ${await writeReport(summary)} and results/report.json`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
