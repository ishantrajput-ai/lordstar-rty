import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { actionText, clock, defaultPair, frameAt, sideLabel } from './public/watch-model.js';
import { createDashboard } from './server.js';

const run = (mode, extra = []) => [
  { v: 1, run_id: 'r', t: 0, type: 'run_start', mode, model: 'm', seed: 1, run_index: 1, time_limit_s: 300, synthetic: true },
  { v: 1, run_id: 'r', t: 100, type: 'state', step: 1, pos: { x: 0, y: 0, z: 0 }, health: 20, food: 20, inventory: {}, nearby_blocks: {} },
  { v: 1, run_id: 'r', t: 1500, type: 'decision', step: 1, source: 'llm', goal: 'g', action: { name: 'craft', args: { item: 'stone_pickaxe', count: 1 } }, latency_ms: 1400, reason: 'craft it now' },
  ...extra,
].sort((a, b) => a.t - b.t);

test('frameAt shows thinking before the decision and the thought after it', () => {
  const ev = run('naive');
  assert.equal(frameAt(ev, 500).thinking, true);
  const f = frameAt(ev, 1600);
  assert.equal(f.thinking, false);
  assert.equal(f.decision.reason, 'craft it now');
  assert.equal(f.label, 'LLM only');
});

test('naive mistakes stamp red; harness vetoes count as caught; stamps fade', () => {
  const naive = run('naive', [{ v: 1, run_id: 'r', t: 2000, type: 'failure', step: 1, mode: 'perception_error', detail: 'no cobblestone', handled: false }]);
  const f = frameAt(naive, 2100);
  assert.equal(f.stamp.kind, 'mistake');
  assert.equal(f.mistakes, 1);
  assert.equal(frameAt(naive, 9000).stamp, null);

  const harness = run('harness', [{ v: 1, run_id: 'r', t: 1400, type: 'verification', step: 1, verdict: 'no_effect', phase: 'pre', detail: 'missing cobblestone' }]);
  const h = frameAt(harness, 1450);
  assert.equal(h.stamp.kind, 'blocked');
  assert.equal(h.caught, 1);
  assert.equal(h.label, 'LLM + Lordstar harness');
});

test('milestones, end state and helpers', () => {
  const ev = run('harness', [
    { v: 1, run_id: 'r', t: 3000, type: 'milestone', name: 'log', step: 1 },
    { v: 1, run_id: 'r', t: 4000, type: 'run_end', reason: 'timeout', milestones_reached: 1, steps: 1, elapsed_ms: 4000 },
  ]);
  assert.deepEqual(frameAt(ev, 3500).reached, ['log']);
  assert.equal(frameAt(ev, 3500).ended, null);
  assert.equal(frameAt(ev, 4000).ended.reason, 'timeout');
  assert.equal(actionText({ name: 'collect', args: { block: 'oak_log', count: 3 } }), 'collect oak log ×3');
  assert.equal(clock(82_500), '01:22');
  assert.equal(sideLabel({ mode: 'harness', variant: 'plan-only' }), 'LLM + partial harness (plan-only)');
  assert.deepEqual(defaultPair([
    { id: 'a', mode: 'naive', started_at: 1 }, { id: 'b', mode: 'naive', started_at: 2 },
    { id: 'c', mode: 'harness', started_at: 3 }, { id: 'd', mode: 'harness', variant: 'plan-only', started_at: 4 },
  ]), { left: 'b', right: 'c' });
  const mixed = [
    { id: 'p1', mode: 'naive', task: 'pickaxe', started_at: 1 }, { id: 'h1', mode: 'naive', task: 'house', started_at: 2 },
    { id: 'p2', mode: 'harness', task: 'pickaxe', started_at: 3 }, { id: 'h2', mode: 'harness', task: 'house', started_at: 4 },
  ];
  assert.deepEqual(defaultPair(mixed), { left: 'h1', right: 'h2' });
  assert.deepEqual(defaultPair(mixed, 'pickaxe'), { left: 'p1', right: 'p2' });
});

test('server lists recorded runs and serves the video with byte ranges', { timeout: 5000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'watch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const end = { v: 1, run_id: 'r', t: 2000, type: 'run_end', reason: 'timeout', milestones_reached: 0, steps: 1, elapsed_ms: 2000 };
  const write = async (id, { ended = true, view = { offset_ms: 2500, bytes: 10 }, video = '0123456789' } = {}) => {
    const d = path.join(dir, id);
    await mkdir(d);
    const events = run('naive', ended ? [end] : []).map((e) => ({ ...e, run_id: id }));
    await writeFile(path.join(d, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    await writeFile(path.join(d, 'view.webm'), Buffer.from(video));
    await writeFile(path.join(d, 'view.json'), typeof view === 'string' ? view : JSON.stringify(view));
  };
  await write('naive-1-20261130T000000');
  // not playable: an incomplete video, an empty one, a run that never ended, a damaged view.json
  await write('naive-2-20261130T000001', { view: { offset_ms: 0, bytes: 10, incomplete: true } });
  await write('naive-3-20261130T000002', { video: '' });
  await write('naive-4-20261130T000003', { ended: false });
  await write('naive-5-20261130T000004', { view: '{not json' });
  const server = createDashboard({ runsDir: dir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const list = await (await fetch(`${base}/api/recorded`)).json();
  assert.deepEqual(list.map((r) => r.id), ['naive-1-20261130T000000']);
  assert.equal(list[0].offset_ms, 2500);
  assert.equal(list[0].model, 'm');
  assert.equal(list[0].time_limit_s, 300);
  assert.equal((await (await fetch(`${base}/api/run/naive-1-20261130T000000/events`)).json()).length, 4);
  assert.deepEqual(await (await fetch(`${base}/api/whoami`)).json(), { app: 'lordstar-dashboard', runs_dir: dir });
  const part = await fetch(`${base}/api/run/naive-1-20261130T000000/video`, { headers: { Range: 'bytes=2-5' } });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), '2345');
  assert.equal((await fetch(`${base}/api/run/..%2F..%2Fetc/video`)).status, 404);
  assert.match(await (await fetch(base)).text(), /SYNTHETIC DATA/);
});

test('replay credits only in-budget milestones and names each ending; pairs only matching setups', async () => {
  const { matchInfo } = await import('./public/watch-model.js');
  const house = [
    { v: 1, run_id: 'r', t: 0, type: 'run_start', mode: 'harness', task: 'house', model: 'm', seed: 1, run_index: 1, time_limit_s: 420, synthetic: true },
    { v: 1, run_id: 'r', t: 420001, type: 'milestone', step: 9, name: 'house_door' },
    { v: 1, run_id: 'r', t: 420100, type: 'run_end', reason: 'timeout', milestones_reached: 1, steps: 9, elapsed_ms: 420100 },
  ];
  const f = frameAt(house, 430000);
  assert.deepEqual(f.reached, []); // late: not shown as reached
  assert.equal(f.won, false);
  assert.equal(f.outcome, 'Time up');
  const died = [house[0], { ...house[2], reason: 'died' }];
  assert.equal(frameAt(died, 430000).outcome, 'Died');

  const runs = [
    { id: 'n42', mode: 'naive', task: 'pickaxe', seed: 42, model: 'm', time_limit_s: 300, started_at: 1 },
    { id: 'n7', mode: 'naive', task: 'pickaxe', seed: 7, model: 'm', time_limit_s: 300, started_at: 3 },
    { id: 'h42', mode: 'harness', task: 'pickaxe', seed: 42, model: 'm', time_limit_s: 300, started_at: 2 },
  ];
  assert.deepEqual(defaultPair(runs), { left: 'n42', right: 'h42' }); // the matching seed, not the newest
  assert.deepEqual(matchInfo(runs[1], runs[2]).diffs, ['world seed']);
  assert.equal(matchInfo(runs[0], runs[2]).same, true);
});

test('a mid-run instruction: the player\'s words and the answer stay readable, the new goal replaces the old one', async () => {
  const { doneLabel } = await import('./public/watch-model.js');
  const id = 'harness-1-20261202T100000';
  const ev = [
    { v: 1, run_id: id, t: 0, type: 'run_start', mode: 'harness', model: 'm', seed: 2024, run_index: 1, time_limit_s: 420, synthetic: false, task: 'house' },
    { v: 1, run_id: id, t: 30000, type: 'instruction', step: 4, text: 'chota sa castle banao', from: 'console', accepted: true, goal: 'a small castle 5x5: log towers', reply: 'Chota qila bana raha hoon!', latency_ms: 2900 },
    { v: 1, run_id: id, t: 40000, type: 'instruction', step: 6, text: 'ek spaceship bana do', from: 'console', accepted: false, reply: "I can't do that yet.", latency_ms: 2100 },
    { v: 1, run_id: id, t: 170000, type: 'action_result', step: 9, action: { name: 'build', args: { item: 'castle' } }, ok: true, duration_ms: 1, inventory_delta: {}, moved_blocks: 0, built: { placed: 58, total: 58 } },
    { v: 1, run_id: id, t: 181000, type: 'run_end', reason: 'completed', milestones_reached: 3, steps: 9, elapsed_ms: 181000 },
  ];
  const said = frameAt(ev, 36000); // six seconds later the words are still on screen
  assert.equal(said.stamp.kind, 'instruction');
  assert.match(said.stamp.title, /chota sa castle banao/);
  assert.equal(said.goal, 'a small castle 5x5: log towers');
  const refused = frameAt(ev, 41000);
  assert.equal(refused.stamp.kind, 'refused');
  assert.equal(refused.goal, 'a small castle 5x5: log towers', 'a refused request does not change the goal');
  const end = frameAt(ev, 181000);
  assert.equal(end.won, true, 'completed = the castle is done; the house ladder no longer applies');
  assert.equal(end.wonLabel, 'Castle built');
  assert.equal(doneLabel('the 5x5 cottage'), 'House built');
});

test('the model alone gets the words but no new goal: the finish says what the player asked was not done', () => {
  const id = 'naive-1-20261202T100000';
  const ev = [
    { v: 1, run_id: id, t: 0, type: 'run_start', mode: 'naive', model: 'm', seed: 2024, run_index: 1, time_limit_s: 420, synthetic: false, task: 'house' },
    { v: 1, run_id: id, t: 25000, type: 'instruction', step: 4, text: 'chota sa castle banao', from: 'console', accepted: false, reply: 'Passed to the model as text only', latency_ms: 0 },
    { v: 1, run_id: id, t: 400000, type: 'run_end', reason: 'timeout', milestones_reached: 2, steps: 30, elapsed_ms: 400000 },
  ];
  const f = frameAt(ev, 400000);
  assert.equal(f.unmet, 'chota sa castle banao');
  assert.equal(f.goal, 'a wooden cottage');
  assert.equal(f.ladderStale, false);
  assert.equal(f.won, false);
});

test('a goal change resets the old structure\'s score and dims a ladder that no longer applies', () => {
  const id = 'harness-1-20261202T100000';
  const ev = [
    { v: 1, run_id: id, t: 0, type: 'run_start', mode: 'harness', model: 'm', seed: 1, run_index: 1, time_limit_s: 420, synthetic: false, task: 'house' },
    { v: 1, run_id: id, t: 10, type: 'action_result', step: 1, action: { name: 'build', args: {} }, ok: false, duration_ms: 1, inventory_delta: {}, moved_blocks: 0, built: { placed: 4, total: 79 } },
    { v: 1, run_id: id, t: 20, type: 'instruction', step: 2, text: 'make a stone pickaxe', from: 'console', accepted: true, goal: 'get stone pickaxe', reply: 'ok', latency_ms: 1 },
  ];
  const f = frameAt(ev, 30);
  assert.equal(f.built, null);
  assert.equal(f.ladderStale, true);
  assert.equal(f.taskGoal, 'a wooden cottage');
  const back = frameAt([...ev, { ...ev[2], t: 25, goal: 'the 5x5 cottage' }], 30);
  assert.equal(back.ladderStale, false);
});
