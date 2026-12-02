import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const nonnegativeInt = value => Number.isSafeInteger(value) && value >= 0;
const runNoun = count => count === 1 ? 'run' : 'runs';

export function formatPitchNumbers(report) {
  const task = report?.by_task?.pickaxe ?? report?.by_task?.house;
  if (task) report = task;
  if (report?.synthetic !== false) throw new Error('A report with real runs is required.');

  const naive = report.counts?.naive;
  const harness = report.counts?.harness;
  if (!nonnegativeInt(naive) || !nonnegativeInt(harness)) throw new Error('Report sample sizes are missing or invalid.');
  const label = report.batch ? `Batch ${report.batch} · ` : '';
  const taskLabel = report.task === 'house' ? 'Cottage · ' : '';
  const lines = [`${label}${taskLabel}n = ${naive} Naive · n = ${harness} Full Lordstar`];

  const perception = report.naive_failures?.perception_error;
  if (naive && typeof perception === 'string' && perception.trim() && Number.isFinite(Number(perception)) && Number(perception) >= 0) {
    lines.push(`Problem · Across ${naive} Naive ${runNoun(naive)}, the classifier logged an average of ${perception} wrong-assumption ${Number(perception) === 1 ? 'event' : 'events'} per run.`);
  }

  const completion = report.rows?.find(row => row.label === 'Core six reached')?.cells;
  const counts = [naive, harness];
  const phrases = ['Naive', 'Full Lordstar'].map((mode, index) => {
    const n = counts[index];
    if (!n) return `The saved batch has no ${mode} runs.`;
    const match = /^(\d+)\/(\d+)$/.exec(completion?.[index] ?? '');
    if (!match || Number(match[2]) !== n || Number(match[1]) > n) {
      throw new Error(`Core completion figures for ${mode} do not match the sample.`);
    }
    return `${mode} reached the core six in ${Number(match[1])} of ${n} ${runNoun(n)}.`;
  });
  lines.push(`Result · ${phrases.join(' ')}`);

  const attempts = report.veto_attempts;
  if (Array.isArray(attempts) && attempts.length && attempts.length === harness
    && attempts.every(({ attempt, vetoes }, index) => attempt === index + 1 && nonnegativeInt(vetoes))) {
    const countsText = attempts.map(({ attempt, vetoes }) => `attempt ${attempt}, ${vetoes}`).join(' · ');
    const lower = attempts.length > 1 && attempts.slice(1).every(run => run.vetoes < attempts[0].vetoes);
    lines.push(`Vetoes · Full Lordstar, n = ${attempts.length} · ${countsText}.${lower ? ' Each later attempt recorded fewer proposal vetoes than the first.' : ''}`);
  }
  return lines.join('\n');
}

async function main() {
  if (process.argv.length > 3) throw new Error('Usage: node eval/pitch-numbers.js [path-to-report.json]');
  const reportFile = process.argv[2];
  const report = JSON.parse(await readFile(reportFile ?? 'results/report.json', 'utf8'));
  if (!reportFile && (report.task === 'house' || (report.by_task && !report.by_task.pickaxe))) {
    throw new Error('The default pitch needs a pickaxe report. Pass a Cottage report path for house numbers.');
  }
  console.log(formatPitchNumbers(report));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
