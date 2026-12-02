import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { buildStoryReport } from '../eval/report.js';
import { CORE_MILESTONES, FAILURE_MODES, MILESTONES, eventFiles, readValidatedEvents } from '../eval/validate-events.js';

class Element {
  constructor(tag = '') {
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.handlers = {};
    this.attrs = new Map();
    const classes = new Set();
    this.classList = {
      contains: name => classes.has(name),
      toggle: (name, force = !classes.has(name)) => force ? classes.add(name) : classes.delete(name),
    };
  }
  get textContent() { return [this.text ?? '', ...this.children.map(child => child.textContent)].join(' '); }
  set textContent(value) { this.text = String(value); this.children = []; }
  get lastChild() { return this.children.at(-1); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; this.text = ''; }
  setAttribute(name, value) { this.attrs.set(name, value); }
  removeAttribute(name) { this.attrs.delete(name); }
  addEventListener(name, handler) { this.handlers[name] = handler; }
  closest() { return null; }
  tags(tag) { return [...(this.tag === tag ? [this] : []), ...this.children.flatMap(child => child.tags(tag))]; }
}

test('renders empty, fixture and real-mode event feeds with no browser process', async t => {
  const html = await readFile(new URL('./public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<a href="\/">Watch cottage recordings<\/a>/);
  const nodes = new Map([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, new Element()]));
  const get = id => nodes.get(id);
  get('pause').append(new Element());
  const tabs = ['compare', 'failures', 'learning', 'problem', 'result'].map(view => {
    const el = new Element('button');
    el.dataset.view = view;
    return el;
  });
  const body = new Element();
  let redraw;
  let tick;
  let retry;
  const retryDelays = [];
  let keydown;
  let stream;
  let now = 1000;
  let fullscreen = false;
  const summary = JSON.parse(await readFile(new URL('../results/summary.json', import.meta.url), 'utf8'));
  let story = { ...buildStoryReport(summary), task: 'pickaxe', batch: 'arena-42', ablation: null };
  const error = t.mock.method(console, 'error');
  Object.assign(globalThis, {
    document: {
      body, documentElement: { requestFullscreen: () => { fullscreen = true; } },
      getElementById: get, createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag),
      querySelectorAll: () => tabs, addEventListener: (type, callback) => { if (type === 'keydown') keydown = callback; },
    },
    location: { search: '?replay=5' },
    performance: { now: () => now },
    requestAnimationFrame: callback => { redraw = callback; return 1; },
    setTimeout: (callback, ms) => {
      if (ms === 250) {
        tick = () => { tick = undefined; callback(); };
        return 1;
      }
      retryDelays.push(ms);
      retry = callback;
      return 2;
    },
    clearTimeout: id => { if (id === 1) tick = undefined; },
    fetch: async route => {
      assert.equal(route, '/story');
      return { json: async () => story };
    },
    EventSource: class {
      constructor() { stream = this; }
      close() { this.closed = true; }
    },
  });
  await import('./public/app.js');

  const update = data => {
    stream.onmessage({ data: JSON.stringify(data) });
    redraw();
  };
  const snapshot = (...runs) => update({ snapshot: runs, milestones: MILESTONES, coreCount: CORE_MILESTONES.length,
    failureModes: FAILURE_MODES });
  const key = value => {
    keydown({ key: value, target: body, preventDefault() {} });
    redraw();
  };
  snapshot();
  assert.equal(get('synthetic').hidden, true);
  assert.equal(get('naive-score').textContent, '—/6');
  key('3');
  assert.match(get('learning').textContent, /Waiting for a finished real/);

  const fixtures = await eventFiles(new URL('../fixtures/runs/', import.meta.url).pathname);
  const fixtureRuns = await Promise.all(fixtures.map(readValidatedEvents));
  snapshot(fixtureRuns[0]);
  assert.equal(get('synthetic').hidden, false);
  snapshot(...fixtureRuns);
  assert.equal(get('synthetic').hidden, false);
  assert.equal(get('learning').tags('circle').length, 0);
  key('2');
  assert.match(get('failures').textContent, /n = 2 synthetic runs/);

  // Inject known protocol messages to exercise the actual application's real-run path.
  const start = (mode, i) => ({ type: 'run_start', t: 0, run_id: `${mode}-${i}-20261201T100100`,
    mode, run_index: i, synthetic: false, seed: 42, model: 'test', time_limit_s: 300 });
  const end = { type: 'run_end', t: 2000, elapsed_ms: 2000, steps: 1 };
  const naive = { ...start('naive', 1), task: 'pickaxe' };
  const harness = { ...start('harness', 1), evaluation_id: 'demo', prior_run_id: null };
  const houseNaive = { ...start('naive', 7), task: 'house' };
  const houseHarness = { ...start('harness', 7), task: 'house', synthetic: true };
  snapshot([naive, end], [harness], [houseNaive, end], [houseHarness]);
  key('1');
  assert.equal(get('synthetic').hidden, true);
  assert.match(get('compare-panels').textContent, /Recorded run.*LIVE/);
  assert.doesNotMatch(get('compare-panels').textContent, /House materials|House foundation|House walls|House roof|House door/);
  assert.deepEqual(get('compare-panels').tags('select')[0].tags('option').map(option => option.value), ['', naive.run_id]);
  update({ id: harness.run_id, events: [
    { type: 'verification', phase: 'pre', t: 100, detail: 'blocked craft: missing ingredient' },
    { type: 'stuck', t: 120, signal: 'repeat_no_effect', recovery: 'forbid_and_hint' },
    { type: 'decision', t: 180, source: 'curriculum', action: { name: 'collect', args: { block: 'oak_log' } } },
    { type: 'memory_write', kind: 'fact', text: 'Located oak', t: 190 },
    { type: 'milestone', name: 'log', t: 200 },
    { type: 'failure', t: 205, step: 1, mode: 'memory_loop', handled: true },
    { type: 'failure', t: 206, step: 1, mode: 'no_progress', handled: true },
  ] });
  assert.equal(get('harness-score').textContent, '1/6');
  assert.match(get('compare-panels').textContent, /Vetoed proposal: craft: missing ingredient/);
  assert.match(get('compare-panels').textContent, /Located oak/);
  now += 200;
  tick();
  redraw();
  assert.equal(get('naive-timer').textContent, '1.0 s');
  key('r');
  assert.equal(get('naive-timer').textContent, '0.0 s');
  key('p');
  assert.ok(body.classList.contains('presenter'));
  key('f');
  assert.ok(fullscreen);

  update({ id: harness.run_id, events: [end] });
  assert.match(get('compare-panels').textContent, /FINISHED · 1\/6 in 2.0 s/);
  assert.match(get('compare-panels').textContent, /Start the agent with --viewer-port 3007/);
  assert.ok(get('harness-score').classList.contains('score-celebrate'));
  key('2');
  assert.match(get('failures').textContent, /Bad proposals vetoed and stuck detections/);
  assert.match(get('failures').textContent, /Proposals vetoed per run 1 · Stuck detections per run 1/);
  assert.match(get('failures').textContent, /2 failure events · Unique flagged steps 1 of 1/);
  assert.match(get('failures').textContent, /handled = the harness detected it; this does not prove it recovered/);
  key('3');
  assert.equal(get('learning').tags('circle').length, 2);
  assert.equal(get('learning').tags('path').length, 0);
  assert.match(get('learning').textContent, /Located oak/);
  const second = { ...start('harness', 2), evaluation_id: 'demo', prior_run_id: harness.run_id };
  update({ id: second.run_id, reset: true, events: [second, end] });
  assert.equal(get('learning').tags('circle').length, 4);
  assert.equal(get('learning').tags('path').length, 1);
  const third = { ...start('harness', 3), evaluation_id: 'demo' };
  const milestones = CORE_MILESTONES.map((name, index) => ({ type: 'milestone', name, t: index + 10 }));
  update({ id: third.run_id, reset: true, events: [third, ...milestones, end] });
  const chart = get('learning').tags('svg').find(svg => /Core milestones/.test(svg.attrs.get('aria-label')));
  assert.equal(chart.tags('circle').length, 3);
  assert.match(chart.textContent, /6\/6/);
  assert.ok(Number(chart.tags('circle').at(-1).attrs.get('cy')) > 56, '6/6 dot has headroom');
  assert.match(get('learning').textContent, /Loaded memory from run 1/);
  assert.match(get('learning').textContent, /No prior notebook run was recorded/);
  assert.equal(chart.tags('path').length, 1);
  const times = get('learning').tags('svg').find(svg => /Time to core six/.test(svg.attrs.get('aria-label')));
  assert.equal(times.tags('circle').filter(dot => dot.attrs.get('class').includes('unfinished')).length, 2);
  assert.match(times.textContent, /not finished \(1\/6\)/);
  assert.match(times.textContent, /300 s limit/);
  assert.equal(times.tags('path').length, 0);
  const extra = [start('naive', 2), start('naive', 3)];
  snapshot([naive, end], ...extra.map(run => [run, end]), [harness, end], [second, end], [third, ...milestones, end]);
  key('2');
  assert.match(get('failures').textContent, /Naive · n = 3 real runs/);
  assert.match(get('failures').textContent, /Lordstar · n = 3 real runs/);
  const variant = { ...start('harness', 4), evaluation_id: 'demo', variant: 'no-planner' };
  update({ id: variant.run_id, reset: true, events: [variant, end] });
  assert.match(get('failures').textContent, /Lordstar · n = 3 real runs/);
  key('3');
  assert.match(get('learning').textContent, /World seed 42 · no-planner · n = 1/);
  key('ArrowRight');
  await new Promise(setImmediate);
  redraw();
  assert.match(get('title').textContent, /AI agents are smart/);
  assert.equal(get('problem').tags('article').length, 5);
  assert.ok(get('problem').textContent.includes('Same model. Same skills. Same text state. Same goal.'));
  assert.ok(get('problem').textContent.includes('Ten steps passed without a new milestone.'));
  assert.ok(get('problem').textContent.includes(story.naive_failures.perception_error));
  key('ArrowRight');
  assert.ok(get('result').textContent.includes(story.sample));
  assert.match(get('result').textContent, /Batch arena-42/);
  assert.deepEqual(get('result').tags('td').map(cell => cell.children[0].textContent), story.rows.flatMap(row => row.cells));
  assert.deepEqual(get('result').tags('td').flatMap(cell => cell.children.slice(1)).map(cell => cell.textContent),
    story.rows.flatMap(row => row.detailCells ?? []).filter(value => value !== '—'));
  assert.equal(get('problem').hidden, true);
  assert.equal(get('result').tags('table').length, 1);
  story = { ...story, ablation: { preliminary: true, rows: [
    { label: 'Naive', n: 2, cells: ['1/2', '5 / 6', '11 s'] },
    { label: 'Full Lordstar', n: 3, cells: ['3/3', '6 / 6', '10 s'] },
    { label: 'no-planner', n: 1, cells: ['0/1', '5 / 6', '—'], lateExcluded: 1 },
  ] } };
  key('ArrowLeft');
  assert.equal(get('problem').hidden, false);
  await new Promise(setImmediate);
  key('ArrowRight');
  const [, ablation] = get('result').tags('table');
  assert.deepEqual(ablation.tags('tbody')[0].tags('tr').map(row => row.tags('td').map(cell => cell.textContent)),
    story.ablation.rows.map(row => [`n = ${row.n}`, ...row.cells]));
  assert.match(get('result').textContent, /Ablation table Preliminary/);
  assert.match(get('result').textContent, /Core six late \(excluded\) · no-planner 1/);
  await new Promise(setImmediate);
  story = { ...story, task: 'house', batch: 'cottage-only' };
  key('4');
  await new Promise(setImmediate);
  redraw();
  assert.match(get('problem').textContent, /n = 0 real Naive runs/);
  key('5');
  assert.match(get('result').textContent, /No stone-pickaxe results in the saved report/);
  assert.doesNotMatch(get('result').textContent, /cottage-only/);
  assert.equal(get('result').tags('table').length, 0);
  assert.equal(tick, undefined, 'the clock is idle off the Compare screen');
  const dropped = stream;
  dropped.onerror();
  assert.ok(dropped.closed);
  assert.match(get('connection').textContent, /Reconnecting/);
  retry();
  assert.notEqual(stream, dropped);
  stream.onerror();
  retry();
  assert.deepEqual(retryDelays, [1000, 2000]);
  snapshot([naive, end], ...extra.map(run => [run, end]), [harness, end], [second, end], [third, ...milestones, end]);
  assert.equal(get('connection').textContent, 'Connected');
  assert.equal(get('connection').dataset.reconnecting, undefined);
  dropped.onmessage({ data: '{old stream}' });
  stream.onerror();
  assert.equal(retryDelays.at(-1), 1000);
  assert.equal(error.mock.callCount(), 0);
});
