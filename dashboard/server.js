import { createServer } from 'node:http';
import { open, readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { discoverEventFiles, isEvent, MILESTONES, CORE_MILESTONES, FAILURE_MODES } from '../eval/validate-events.js';

import { buildStoryReport } from '../eval/report.js';
import { viewerUrl } from './public/model.js';
import { playtestReport } from '../src/report/playtest.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const assets = new Map([
  ['/', ['watch.html', 'text/html']],
  ['/watch.css', ['watch.css', 'text/css']],
  ['/watch.js', ['watch.js', 'text/javascript']],
  ['/watch-model.js', ['watch-model.js', 'text/javascript']],
  ['/classic', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/model.js', ['model.js', 'text/javascript']],
  ['/matrix.js', ['matrix.js', 'text/javascript']],
]);
const maxRead = 256 * 1024;

async function tail(file, id, previous) {
  const handle = await open(file);
  try {
    const info = await handle.stat();
    if (!info.isFile()) return;
    const reset = !previous || previous.inode !== info.ino || info.size < previous.offset
      || (info.size === previous.offset && info.mtimeMs !== previous.mtime);
    const run = reset ? { inode: info.ino, offset: 0, pending: Buffer.alloc(0), events: [] } : previous;
    run.mtime = info.mtimeMs;
    const length = Math.min(maxRead, info.size - run.offset);
    const added = [];
    if (length > 0) {
      const bytes = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(bytes, 0, length, run.offset);
      run.offset += bytesRead;
      const data = Buffer.concat([run.pending, bytes.subarray(0, bytesRead)]);
      let from = 0;
      const accept = (to, atEof = false) => {
        try {
          const event = JSON.parse(data.toString('utf8', from, to));
          const last = added.at(-1) ?? run.events.at(-1);
          if (atEof && event?.type !== 'run_end') return false;
          if (!isEvent(event) || event.run_id !== id) return false;
          if (!last ? event.type !== 'run_start'
            : event.type === 'run_start' || last.type === 'run_end' || event.t < last.t) return false;
          added.push(event);
          return true;
        } catch {
          return false;
        }
      };
      for (let to = data.indexOf(10); to !== -1; to = data.indexOf(10, from)) {
        accept(to);
        from = to + 1;
      }
      if (from < data.length && run.offset === info.size && accept(data.length, true)) from = data.length;
      // Bound memory for a damaged log with no line breaks.
      run.pending = data.length - from <= maxRead ? data.subarray(from) : Buffer.alloc(0);
    }
    run.events.push(...added);
    return { run, reset, added };
  } finally {
    await handle.close();
  }
}

export function createDashboard({ runsDir, pollMs = 500, summaryFile = path.join(root, 'results/summary.json') }) {
  const runs = new Map();
  const clients = new Set();
  let polling = false;
  let ticks = 0;

  const send = (client, value) => {
    // A reconnect receives a fresh snapshot.
    if (client.writableLength > 1024 * 1024) client.destroy();
    else client.write(value);
  };
  const broadcast = message => {
    const data = `data: ${JSON.stringify(message)}\n\n`;
    for (const client of clients) send(client, data);
  };

  async function poll() {
    if (polling || !clients.size) return;
    polling = true;
    try {
      const files = await discoverEventFiles(runsDir);
      const ids = new Set();
      for (const file of files) {
        const id = path.basename(path.dirname(file));
        if (ids.has(id)) continue;
        const previous = runs.get(id);
        const update = await tail(file, id, previous?.file === file ? previous : undefined).catch(error => {
          if (['ENOENT', 'EISDIR', 'ENOTDIR'].includes(error.code)) return;
          throw error;
        });
        if (!update) continue;
        ids.add(id);
        const { run, reset, added } = update;
        const existed = runs.get(id)?.events.length;
        run.file = file;
        runs.set(id, run);
        if (reset && !run.events.length && existed) broadcast({ id, remove: true });
        if (added.length) broadcast({ id, reset, events: added });
      }
      for (const id of runs.keys()) {
        if (ids.has(id)) continue;
        if (runs.get(id).events.length) broadcast({ id, remove: true });
        runs.delete(id);
      }
      if (++ticks % Math.max(1, Math.round(15000 / pollMs)) === 0) {
        for (const client of clients) send(client, ': heartbeat\n\n');
      }
    } catch (error) {
      console.error(`Reading run logs: ${error.message}`);
    } finally {
      polling = false;
    }
  }

  // Recorded runs (a run folder with view.json + view.webm from `src/run.js --record`).
  async function runDirs() {
    const dirs = new Map();
    // the first log found for a run id wins everywhere (live view and replay agree); later copies are ignored
    for (const file of await discoverEventFiles(runsDir)) {
      const id = path.basename(path.dirname(file));
      if (!dirs.has(id)) dirs.set(id, path.dirname(file));
    }
    return dirs;
  }
  // Only playable recordings are listed: a finished run (run_end), a complete video (not marked incomplete, not empty).
  // Each run is checked on its own, so one damaged folder never empties the list.
  async function recorded() {
    const out = [];
    for (const [id, dir] of await runDirs()) {
      try {
        const view = JSON.parse(await readFile(path.join(dir, 'view.json'), 'utf8'));
        if (!view || view.incomplete || !(view.bytes > 0)) continue;
        if (!((await stat(path.join(dir, 'view.webm'))).size > 0)) continue;
        const lines = (await readFile(path.join(dir, 'events.jsonl'), 'utf8')).trim().split('\n');
        const first = JSON.parse(lines[0] || '{}');
        const last = JSON.parse(lines.at(-1) || '{}');
        if (first.type !== 'run_start' || last.type !== 'run_end') continue;
        out.push({
          id, mode: first.mode, variant: first.variant || null, task: first.task || 'pickaxe', seed: first.seed,
          model: first.model || null, time_limit_s: first.time_limit_s ?? null, started_at: first.started_at || null,
          offset_ms: view.offset_ms || 0, synthetic: Boolean(first.synthetic),
          reason: last.reason, milestones: last.milestones_reached, elapsed_ms: last.elapsed_ms,
        });
      } catch {
        /* this folder is not a playable recording */
      }
    }
    return out.sort((a, b) => (a.started_at || 0) - (b.started_at || 0));
  }
  async function sendVideo(req, res, file) {
    const info = await stat(file);
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    let from = 0;
    let to = info.size - 1;
    if (range) {
      from = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
      to = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
      if (from > to || from >= info.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }).end();
        return;
      }
    }
    res.writeHead(range ? 206 : 200, {
      'Content-Type': 'video/webm',
      'Accept-Ranges': 'bytes',
      'Content-Length': to - from + 1,
      'Cache-Control': 'no-cache',
      ...(range ? { 'Content-Range': `bytes ${from}-${to}/${info.size}` } : {}),
    });
    const stream = createReadStream(file, { start: from, end: to });
    stream.on('error', () => res.destroy()); // a read error must not crash the dashboard
    res.on('close', () => stream.destroy()); // the player went away
    stream.pipe(res);
  }

  const server = createServer(async (req, res) => {
    const [pathname, query] = req.url.split('?');
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    if (pathname === '/api/whoami') {
      // lets a launcher check that the process on its port is a Lordstar dashboard for the right folder
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ app: 'lordstar-dashboard', runs_dir: runsDir }));
      return;
    }
    if (pathname === '/api/recorded') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(await recorded().catch(() => [])));
      return;
    }
    const api = /^\/api\/run\/([\w.-]+)\/(events|video)$/.exec(pathname);
    if (api) {
      const dir = (await runDirs().catch(() => new Map())).get(api[1]);
      if (!dir) {
        res.writeHead(404).end('Unknown run');
        return;
      }
      try {
        if (api[2] === 'video') await sendVideo(req, res, path.join(dir, 'view.webm'));
        else {
          const lines = (await readFile(path.join(dir, 'events.jsonl'), 'utf8')).trim().split('\n');
          const events = [];
          for (const line of lines) {
            try {
              const e = JSON.parse(line);
              // light check: newer optional fields and task milestones must not hide a recorded run
              if (e && e.v === 1 && typeof e.type === 'string' && Number.isFinite(e.t)) events.push(e);
            } catch {
              /* skip a damaged line */
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(events));
        }
      } catch {
        if (!res.headersSent) res.writeHead(404).end('Not recorded');
      }
      return;
    }
    const pt = /^\/playtest\/([\w.-]+)$/.exec(pathname);
    if (pt) {
      // the developer's playtest report for one run, built from its event log on every request
      const dir = (await runDirs().catch(() => new Map())).get(pt[1]);
      try {
        const events = (await readFile(path.join(dir, 'events.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(playtestReport(events).html);
      } catch {
        res.writeHead(404).end('Unknown run');
      }
      return;
    }
    if (pathname === '/story') {
      // The matrix may still be replacing this file. Missing data renders as dashes.
      const summary = await readFile(summaryFile, 'utf8').then(JSON.parse).catch(() => null);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify(buildStoryReport(summary)));
      return;
    }
    if (pathname === '/viewer-status') {
      const events = runs.get(new URLSearchParams(query).get('run'))?.events ?? [];
      const source = events[0];
      const address = source?.mode === 'harness' && events.at(-1)?.type !== 'run_end' && viewerUrl(source.viewer_url);
      let available = false;
      if (address) {
        try {
          const response = await fetch(address, { redirect: 'manual', signal: AbortSignal.timeout(750) });
          available = response.ok;
          await response.body?.cancel();
        } catch {
          // The viewer is optional, including while it is starting up.
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ available }));
      return;
    }
    if (pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform' });
      clients.add(res);
      res.on('close', () => clients.delete(res));
      send(res, `data: ${JSON.stringify({
        milestones: MILESTONES, coreCount: CORE_MILESTONES.length, failureModes: FAILURE_MODES,
        snapshot: [...runs.values()].map(run => run.events).filter(events => events.length),
      })}\n\n`);
      void poll();
      return;
    }
    const asset = assets.get(pathname === '/index.html' ? '/classic' : pathname);
    if (!asset) {
      res.writeHead(404).end('Not found');
      return;
    }
    try {
      const [file, mime] = asset;
      const body = await readFile(new URL(`./public/${file}`, import.meta.url));
      res.writeHead(200, {
        'Content-Type': `${mime}; charset=utf-8`,
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; frame-src http://localhost:* http://127.0.0.1:* https://localhost:* https://127.0.0.1:*; object-src 'none'; base-uri 'none'",
      }).end(body);
    } catch {
      res.writeHead(500).end('Dashboard asset unavailable');
    }
  });
  const timer = setInterval(poll, pollMs).unref();
  server.on('close', () => clearInterval(timer));
  return server;
}

async function main(args) {
  let runsDir;
  let port = 4000;
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === '--runs-dir' && args[i + 1]) runsDir = path.resolve(args[i + 1]);
    else if (args[i] === '--port' && /^\d+$/.test(args[i + 1])) port = Number(args[i + 1]);
    else throw new Error('Usage: node dashboard/server.js [--runs-dir DIR] [--port PORT]');
  }
  if (port > 65535) throw new Error('Port must be between 0 and 65535');
  runsDir ??= path.join(root, 'runs');
  const server = createDashboard({ runsDir });
  server.on('error', error => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Lordstar dashboard at http://localhost:${server.address().port} · logs: ${runsDir}`);
    console.log('Start a live run with the viewer');
    console.log('node src/run.js --mode harness --run-index 1 --viewer-port 3007');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
