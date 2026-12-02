#!/usr/bin/env node
// Builds the static site in site/ (deployed as-is on Vercel, root directory "site", no build step).
// It copies the REAL modules (blueprints, replay model, playtest report) and REAL event logs; nothing is mocked.
import fs from 'node:fs';
import path from 'node:path';

const out = 'site';
fs.mkdirSync(path.join(out, 'lib'), { recursive: true });
fs.mkdirSync(path.join(out, 'data'), { recursive: true });
fs.mkdirSync(path.join(out, 'img'), { recursive: true });
for (const [from, to] of [['src/build/blueprint.js', 'blueprint.js'], ['dashboard/public/watch-model.js', 'watch-model.js'], ['src/report/playtest.js', 'playtest.js']]) {
  fs.copyFileSync(from, path.join(out, 'lib', to));
}
for (const img of ['hero-cottage.jpg', 'cottage.jpg', 'build-1-pillars.jpg', 'build-2-walls.jpg', 'build-3-roof.jpg', 'naive-mistake.jpg']) {
  fs.copyFileSync(path.join('docs/img', img), path.join(out, 'img', img));
}
const RUNS = [
  ['runs/showcase/harness-1-20261202T124011', 'Castle on request · LLM + Lordstar', 'Recorded 2 Dec. 25 s in: "ghar chhodo, chota sa castle banao". Castle 58/58 verified.'],
  ['runs/showcase/naive-1-20261202T124305', 'Castle on request · LLM only', 'Same seed, same words at 25 s. The model alone has no planner or designer.'],
  ['runs/harness-5-20261202T164208', 'Big castle mid-build · LLM + Lordstar', '"ghar mat banao, ek bada qila banao" while the house was going up. 7x7, 110 blocks.'],
  ['runs/harness-4-20261202T163748', 'Castle, then back to the house', '"castle rehne do, wapas ghar banao". The cottage, 79/79 with its door.'],
  ['runs/harness-8-20261202T173933', 'Cottage · LLM + Lordstar', 'The plain task: a 5x5 cottage, 79 blocks, door hung from outside.'],
  ['evidence/seed-2024-final/final-full/naive-1-20261130T082035', 'Stone pickaxe · LLM only', 'Measured batch, 30 Nov: the model alone never reached the stone pickaxe.'],
  ['evidence/seed-2024-final/final-full/harness-1-20261130T082035', 'Stone pickaxe · LLM + Lordstar', 'Measured batch, 30 Nov: 6 of 6 steps.'],
];
const index = [];
for (const [dir, title, note] of RUNS) {
  const id = path.basename(dir);
  fs.copyFileSync(path.join(dir, 'events.jsonl'), path.join(out, 'data', `${id}.jsonl`));
  index.push({ id, title, note });
}
fs.writeFileSync(path.join(out, 'data', 'runs.json'), JSON.stringify(index, null, 2));
const bias = JSON.parse(fs.readFileSync('results/bias-check.json', 'utf8'));
fs.writeFileSync(path.join(out, 'data', 'bias.json'), JSON.stringify({ model: bias.model, probes: bias.identity_probes, differing: bias.differing, by_request: Object.fromEntries(Object.entries(bias.by_request).map(([k, v]) => [k, v.differing.length])) }));
console.log(`site/ built: ${index.length} real runs, 3 modules, bias result`);
