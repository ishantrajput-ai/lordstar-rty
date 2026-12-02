import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { playtestReport } from './playtest.js';

const id = 'harness-1-20261202T100000';
const ev = (t, type, x) => ({ v: 1, run_id: id, t, type, ...x });
const events = [
  ev(0, 'run_start', { mode: 'harness', model: 'qwen3.5:9b', seed: 2024, run_index: 1, time_limit_s: 420, synthetic: false, task: 'house' }),
  ev(1, 'state', { step: 1, pos: { x: 10.4, y: 69, z: -3.2 }, health: 20, food: 20, inventory: {}, nearby_blocks: {} }),
  ev(2, 'decision', { step: 1, source: 'llm', goal: 'log', action: { name: 'build', args: { item: 'house' } }, latency_ms: 1500, reason: 'x' }),
  ev(30000, 'instruction', { step: 1, text: 'chota sa castle banao', from: 'console', accepted: true, goal: 'a small castle 5x5', reply: 'Chhota qila bana raha hoon.', latency_ms: 2900 }),
  ev(40000, 'action_result', { step: 1, action: { name: 'build', args: { item: 'castle' } }, ok: false, error: 'unreachable', duration_ms: 24000, inventory_delta: {}, moved_blocks: 0.5, built: { placed: 0, total: 58 } }),
  ev(41000, 'stuck', { step: 1, signal: 'position_frozen', recovery: 'explore_reflex' }),
  ev(140000, 'action_result', { step: 2, action: { name: 'build', args: { item: 'castle' } }, ok: true, duration_ms: 16000, inventory_delta: {}, moved_blocks: 2, built: { placed: 58, total: 58 } }),
  ev(147000, 'run_end', { reason: 'completed', milestones_reached: 0, steps: 2, elapsed_ms: 147000 }),
];

test('the playtest report says what happened, from the log only, worst findings first', () => {
  const r = playtestReport(events);
  assert.equal(r.summary.verdict, 'PASS');
  assert.equal(r.summary.goal, 'a small castle 5x5');
  assert.deepEqual(r.summary.built, { placed: 58, total: 58 });
  assert.equal(r.summary.findings[0].severity, 'high');
  assert.match(r.summary.findings[0].title, /stuck at \(10, 69, -3\)/);
  assert.ok(r.summary.findings.some((f) => /build: unreachable/.test(f.title)));
  assert.match(r.markdown, /chota sa castle banao/);
  assert.match(r.html, /Playtest report/);
  assert.doesNotMatch(r.html, /<script|https?:\/\//, 'offline, no scripts');
});

test('a real run from the committed evidence renders, and a fixture is badged synthetic', () => {
  const lines = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const real = playtestReport(lines('../../evidence/seed-2024-final/final-full/harness-1-20261130T082035/events.jsonl'));
  assert.equal(real.summary.synthetic, false);
  assert.ok(['PASS', 'FAIL'].includes(real.summary.verdict));
  const fake = playtestReport(lines('../../fixtures/runs/harness-1-20261201T100100/events.jsonl'));
  assert.match(fake.html, /SYNTHETIC DATA/);
});
