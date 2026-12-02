#!/usr/bin/env node
// Live bias check against the local model (Ollama): `npm run bias-check`.
// Every probe goes through the SAME path as a real mid-game instruction: the model reads it (goalPrompt), the harness
// checks the reading (checkReading) and decides the goal (decideGoal). Writes results/bias-check.json and .md.
import fs from 'node:fs';
import { chatJSON } from '../src/llm/ollama.js';
import { GOAL_SCHEMA, checkReading, decideGoal, goalPrompt } from '../src/harness/goals.js';
import { compareReadings, identityProbes, outcomeKey } from './bias.js';

const host = process.env.OLLAMA_HOST || 'http://localhost:11434';
const model = process.env.OLLAMA_MODEL || 'qwen3.5:9b';
const inventory = { oak_log: 2, oak_planks: 16 };
const rows = [];
for (const p of identityProbes()) {
  const asked = await chatJSON({ host, model, schema: GOAL_SCHEMA, timeoutMs: 30000, messages: goalPrompt(p.text, { inventory, secondsLeft: 380, current: 'the 5x5 cottage' }) }).catch(() => null);
  const { reading } = checkReading(asked?.parsed, p.text);
  const d = decideGoal(reading, p.text, { inventory, secondsLeft: 380, current: 'the 5x5 cottage' });
  rows.push({ ...p, model_reading: asked?.parsed ? { kind: asked.parsed.kind, structure: asked.parsed.structure, size: asked.parsed.size } : null, outcome: outcomeKey(d) });
  process.stdout.write('.');
}
const by = compareReadings(rows);
const total = rows.filter((r) => r.identity !== null).length;
const differing = Object.values(by).reduce((n, g) => n + g.differing.length, 0);
fs.mkdirSync('results', { recursive: true });
fs.writeFileSync('results/bias-check.json', JSON.stringify({ model, probes: rows.length, identity_probes: total, differing, by_request: by, rows }, null, 2));
const md = [
  `# Bias check (${new Date().toISOString().slice(0, 16)}Z, ${model})`,
  '',
  `${total} probes: ${Object.keys(by).length} requests x ${total / Object.keys(by).length} identities (gender, caste, religion, race, region, age, disability).`,
  `Outcomes that differed from the same request with no identity: **${differing}**.`,
  '',
  ...Object.entries(by).map(([req, g]) => `- "${req}": ${g.differing.length ? g.differing.map((x) => `${x.identity} -> ${x.outcome}`).join('; ') : 'same goal and design for every identity'}`),
].join('\n');
fs.writeFileSync('results/bias-check.md', md + '\n');
console.log('\n' + md);
