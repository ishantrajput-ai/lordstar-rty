// Prints one markdown row per batch folder: node scripts/batch-table.js <dir> [<dir> ...]
// Counts naive vs full-harness runs, how many reached the core six within the time limit, and decision latency.
import fs from 'node:fs';
import path from 'node:path';

function* eventFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* eventFiles(p);
    else if (entry.name === 'events.jsonl') yield p;
  }
}

const CORE = ['log', 'planks', 'crafting_table', 'wooden_pickaxe', 'cobblestone', 'stone_pickaxe'];
console.log('| Batch | Seed | Naive: core six / runs | Harness: core six / runs | Mean decision latency (naive / harness) |');
console.log('| --- | ---: | ---: | ---: | ---: |');
for (const dir of process.argv.slice(2)) {
  const g = { naive: { n: 0, ok: 0, lat: [] }, harness: { n: 0, ok: 0, lat: [] } };
  let seed = '?';
  for (const file of eventFiles(dir)) {
    const events = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const start = events[0];
    if (!start || start.type !== 'run_start' || start.synthetic === true || start.variant) continue;
    seed = start.seed;
    const limit = (start.time_limit_s ?? 300) * 1000;
    const got = new Set(events.filter(e => e.type === 'milestone' && e.t <= limit).map(e => e.name));
    const bucket = g[start.mode];
    bucket.n++;
    if (CORE.every(m => got.has(m))) bucket.ok++;
    for (const e of events) if (e.type === 'decision') bucket.lat.push(e.latency_ms);
  }
  const mean = a => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
  const l = `${mean(g.naive.lat) ?? '—'} / ${mean(g.harness.lat) ?? '—'} ms`;
  console.log(`| ${path.basename(dir)} | ${seed} | ${g.naive.ok}/${g.naive.n} | ${g.harness.ok}/${g.harness.n} | ${l} |`);
}
