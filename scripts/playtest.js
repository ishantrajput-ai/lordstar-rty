#!/usr/bin/env node
// Playtest report for one run: `npm run playtest -- runs/<run-id>` (default: the newest run in runs/).
// Writes playtest.md and playtest.html next to events.jsonl and prints the markdown.
import fs from 'node:fs';
import path from 'node:path';
import { playtestReport } from '../src/report/playtest.js';

let dir = process.argv[2];
if (!dir) {
  const runs = fs.readdirSync('runs', { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join('runs', d.name, 'events.jsonl')));
  runs.sort((a, b) => fs.statSync(path.join('runs', b.name, 'events.jsonl')).mtimeMs - fs.statSync(path.join('runs', a.name, 'events.jsonl')).mtimeMs);
  if (!runs.length) throw new Error('no runs yet: play one first (npm run demo)');
  dir = path.join('runs', runs[0].name);
}
const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const r = playtestReport(events);
fs.writeFileSync(path.join(dir, 'playtest.md'), r.markdown);
fs.writeFileSync(path.join(dir, 'playtest.html'), r.html);
console.log(r.markdown);
console.log(`Saved ${path.join(dir, 'playtest.html')} (also at http://localhost:4000/playtest/${path.basename(dir)} while the dashboard runs)`);
