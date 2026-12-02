import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildStoryReport, writeReport } from '../eval/report.js';
import { createDashboard } from './server.js';

// Run the HTTP handler over a normal loopback socket.
test('serves assets, withholds truncated lines and restores the SSE snapshot on reconnect', { timeout: 5000 }, async t => {
  const runsDir = await mkdtemp(path.join(os.tmpdir(), 'lordstar-dashboard-'));
  t.after(() => rm(runsDir, { recursive: true, force: true }));
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  try {
    await once(probe, 'listening');
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') return t.skip('loopback sockets unavailable');
    throw error;
  }
  await new Promise(resolve => probe.close(resolve));
  const summaryFile = path.join(runsDir, 'summary.json');
  const server = createDashboard({ runsDir, pollMs: 30, summaryFile });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(base);
  assert.match(await page.text(), /SYNTHETIC DATA/);
  for (const asset of ['app.js', 'model.js', 'style.css']) assert.ok((await fetch(`${base}/${asset}`)).ok);
  const story = async () => (await fetch(`${base}/story`)).json();
  assert.deepEqual(await story(), buildStoryReport(null));
  const summary = {
    synthetic: false,
    runs: [{ synthetic: false, model: 'local', seed: 42, time_limit_s: 300 }],
    comparison: { naive: { runs: 0 }, harness: { runs: 1, core_completions: 1, pre_blocks: 3 } },
  };
  await writeFile(summaryFile, JSON.stringify(summary));
  await writeReport(summary, runsDir);
  assert.deepEqual(await story(), JSON.parse(await readFile(path.join(runsDir, 'report.json'), 'utf8')));
  async function connect() {
    const abort = new AbortController();
    t.after(() => abort.abort());
    const response = await fetch(`${base}/events`, { signal: abort.signal });
    assert.match(response.headers.get('content-type'), /^text\/event-stream/);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = '';
    async function next() {
      for (;;) {
        while (!pending.includes('\n\n')) {
          const { done, value } = await reader.read();
          assert.equal(done, false);
          pending += value;
        }
        const separator = pending.indexOf('\n\n');
        const frame = pending.slice(0, separator);
        pending = pending.slice(separator + 2);
        const line = frame.split('\n').find(value => value.startsWith('data: '));
        if (line) return JSON.parse(line.slice('data: '.length));
      }
    }
    return { next, close: () => abort.abort() };
  }
  const initial = await connect();
  assert.deepEqual((await initial.next()).snapshot, []);
  const viewer = createServer((_request, response) => response.end('local viewer'));
  viewer.listen(0, '127.0.0.1');
  await once(viewer, 'listening');
  t.after(() => viewer.close());
  const viewer_url = `http://127.0.0.1:${viewer.address().port}/`;
  const id = 'harness-1-20261201T100100';
  const event = (type, t, fields) => ({ v: 1, run_id: id, t, type, ...fields });
  const start = event('run_start', 0, { mode: 'harness', model: 'test', seed: 42, run_index: 1, time_limit_s: 300, synthetic: false, viewer_url });
  const dir = path.join(runsDir, 'matrix', id);
  const file = path.join(dir, 'events.jsonl');
  await mkdir(dir, { recursive: true });
  const end = event('run_end', 20, { reason: 'timeout', milestones_reached: 0, steps: 0, elapsed_ms: 20 });
  const endLine = JSON.stringify(end);
  const split = endLine.indexOf('"timeout"') + 4;
  await writeFile(file, JSON.stringify(start) + '\n{garbled\n' + endLine.slice(0, split));
  assert.deepEqual((await initial.next()).events, [start]);
  const checkViewer = async () => (await fetch(`${base}/viewer-status?run=${id}`)).json();
  assert.deepEqual(await checkViewer(), { available: true });
  await new Promise(resolve => viewer.close(resolve));
  assert.deepEqual(await checkViewer(), { available: false });
  initial.close();
  const resumed = await connect();
  assert.deepEqual((await resumed.next()).snapshot, [[start]]);
  await appendFile(file, endLine.slice(split) + '\n');
  assert.deepEqual((await resumed.next()).events, [end]);
  resumed.close();
  const later = await connect();
  assert.deepEqual((await later.next()).snapshot, [[start, end]]);
});
