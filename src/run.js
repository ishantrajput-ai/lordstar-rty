#!/usr/bin/env node
// CLI contract: see docs/EVENTS.md. Exit code 0 even on timeout/death.
import { loadConfig } from './config.js';
import { EventLog } from './events.js';
import { connectBot } from './bot/connect.js';
import { readState } from './bot/state.js';
import { FailureClassifier, MilestoneTracker } from './classifier.js';
import { taskFor } from './tasks.js';
import { runNaive } from './agents/naive.js';
import { runHarness } from './agents/harness.js';
import { warmUp } from './llm/ollama.js';
import { Notebook } from './harness/memory.js';
import { startRecorder } from './record/recorder.js';
import { admire } from './build/builder.js';
import fs from 'node:fs';
import http from 'node:http';
import { haltPath } from './bot/path.js';
import path from 'node:path';
import { playtestReport } from './report/playtest.js';

const cfg = loadConfig();
const log = new EventLog({ runsDir: cfg.runsDir, runId: cfg.runId });
const classifier = new FailureClassifier();
const tracker = new MilestoneTracker(taskFor(cfg.task).core);

// The notebook this harness attempt starts from is read ONCE, here: the parent run recorded in run_start and the
// lessons the agent uses come from the same snapshot (null/none for attempt 1).
const notebookSnapshot = (() => {
  if (cfg.mode !== 'harness' || cfg.runIndex <= 1) return null;
  const nb = new Notebook(cfg.memoryDir);
  nb.load();
  return structuredClone(nb.data);
})();
const priorRunId = notebookSnapshot?.last_run_id ?? null;
const provenance = {
  ...(cfg.evaluationId ? { evaluation_id: cfg.evaluationId } : {}),
  ...(cfg.mode === 'harness' ? { prior_run_id: priorRunId } : {}),
  ...(cfg.variant ? { variant: cfg.variant } : {}),
};

let bot;
let recorder = null;
let control = null;
let runStartedAt = null;
let reason = 'aborted';
let steps = 0;
try {
  // Same for both modes: the model is loaded before the clock starts, so neither agent pays for it.
  console.error(`[warm-up] model ready in ${await warmUp({ host: cfg.ollamaHost, model: cfg.model })} ms`);
  const conn = await connectBot({ host: cfg.mcHost, port: cfg.mcPort, version: cfg.mcVersion, viewerPort: cfg.viewerPort });
  bot = conn.bot;
  // --record: save the bot's view as runs/<id>/view.webm (needs --viewer-port). A recorder failure never stops the run.
  if (cfg.record && conn.viewerUrl) {
    recorder = await startRecorder({ url: conn.viewerUrl, outFile: path.join(log.dir, 'view.webm') }).catch((e) => {
      console.error('[recorder disabled]', e.message);
      return null;
    });
  }
  runStartedAt = Date.now();
  log.emit('run_start', {
    mode: cfg.mode,
    model: cfg.model,
    seed: cfg.seed,
    run_index: cfg.runIndex,
    time_limit_s: cfg.timeLimitS,
    synthetic: false,
    ...provenance,
    ...(conn.viewerUrl ? { viewer_url: conn.viewerUrl } : {}),
    started_at: runStartedAt,
    ...(cfg.task !== 'pickaxe' ? { task: cfg.task } : {}),
  });
  tracker.update(readState(bot).inventory);

  // Instructions from the player while the agent plays: `npm run say -- "build a small castle"` (local HTTP, this machine
  // only) or the in-game chat. Each one interrupts the current action at its next world change; the agent answers it.
  bot.lordstarInbox = [];
  const tell = (text, from) => new Promise((resolve) => {
    const clean = String(text || '').trim().slice(0, 300);
    if (!clean) return resolve({ error: 'empty instruction' });
    bot.lordstarInbox.push({ text: clean, from, resolve });
    bot.lordstarInterrupt = true;
    haltPath(bot);
    setTimeout(() => resolve({ heard: clean, reply: 'heard; the agent will answer when its current step lets go' }), 45000).unref();
  });
  bot.on('chat', (username, message) => {
    if (username !== bot.username) tell(message, `chat:${username}`).then((r) => r.reply && bot.chat(String(r.reply).slice(0, 250)));
  });
  control = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname !== '/say') return res.writeHead(404).end();
      let text = url.searchParams.get('text');
      if (!text && body) text = (() => { try { return JSON.parse(body).text; } catch { return body; } })();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(await tell(text, 'console')));
    });
  });
  control.on('error', (e) => console.error(`[control] instructions over HTTP are off: ${e.message}`));
  control.listen(cfg.controlPort, '127.0.0.1', () => console.error(`[control] tell the agent: npm run say -- "build a small castle"  (port ${cfg.controlPort})`));

  const deadline = Date.now() + cfg.timeLimitS * 1000;
  bot.lordstarDeadline = deadline; // every skill stops changing the world at the time limit (src/bot/path.js timeUp)
  bot.lordstarTask = cfg.task; // houseStatus() reports the (still empty) house from the first step on
  // The first terminal event wins and ends the run at once: a death (mineflayer respawns by itself, so a check at the
  // top of the loop can miss it), a kick or a lost connection. The agent's own answer only counts if it comes first.
  const terminal = new Promise((resolve) => {
    bot.once('death', () => resolve('died'));
    bot.once('kicked', (why) => {
      console.error('[run] kicked:', JSON.stringify(why));
      resolve('aborted');
    });
    bot.once('end', () => resolve('aborted'));
  });
  const ctx = { bot, cfg, log, classifier, tracker, deadline, notebookSnapshot };
  const agent = cfg.mode === 'naive' ? runNaive(ctx) : runHarness(ctx);
  agent.catch(() => {}); // if the terminal event wins, the agent's later failure is not news
  reason = await Promise.race([agent, terminal]);
} catch (e) {
  console.error('[run error]', e.message);
  if (!log.counts.run_start) {
    log.emit('run_start', { mode: cfg.mode, model: cfg.model, seed: cfg.seed, run_index: cfg.runIndex, time_limit_s: cfg.timeLimitS, synthetic: false, ...provenance, ...(cfg.task !== 'pickaxe' ? { task: cfg.task } : {}) });
  }
  reason = 'aborted';
} finally {
  if (bot) bot.lordstarStop = true; // nothing changes the world after this point (except the camera outro below)
  steps = log.counts.decision || 0;
  const elapsed = log.now();
  log.emit('run_end', { reason, milestones_reached: tracker.reached.size, steps, elapsed_ms: elapsed });
  console.log(JSON.stringify({ run_id: cfg.runId, reason, milestones_reached: tracker.reached.size, elapsed_ms: elapsed }));
  // the playtest report for the developer, from this run's log only (never stops the run if it fails)
  try {
    const events = fs.readFileSync(path.join(log.dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const report = playtestReport(events);
    fs.writeFileSync(path.join(log.dir, 'playtest.md'), report.markdown);
    fs.writeFileSync(path.join(log.dir, 'playtest.html'), report.html);
    console.error(`[playtest] ${report.summary.verdict}: ${report.summary.findings.filter((f) => f.severity !== 'info').length} issues · ${path.join(log.dir, 'playtest.html')}`);
  } catch (e) {
    console.error('[playtest] report not written:', e.message);
  }
  // Outro for the camera, AFTER run_end so it is never counted as playing time: step back and look at the house.
  if (reason === 'completed' && bot?.lordstarHouse) {
    await new Promise((r) => setTimeout(r, 600)); // a skill still running notices lordstarStop and lets go first
    // the agent has returned: let the camera walk back for the closing shot (bounded below), then stop for good
    bot.lordstarStop = false;
    bot.lordstarInterrupt = false;
    bot.lordstarDeadline = Date.now() + 10000;
    await Promise.race([admire(bot, bot.lordstarHouse.plan, bot.lordstarHouse.origin), new Promise((r) => setTimeout(r, 10000))]).catch(() => {});
    bot.lordstarStop = true;
  }
  if (recorder) {
    await new Promise((r) => setTimeout(r, cfg.task === 'house' && reason === 'completed' ? 3000 : 1500)); // keep the final moment on video
    const res = await Promise.race([recorder.stop(), new Promise((r) => setTimeout(() => r({ bytes: -1, incomplete: true }), 15000))]);
    recorder.kill(); // Chrome and its temporary profile go away even if stopping timed out
    const file = path.join(log.dir, 'view.webm');
    const bytes = fs.existsSync(file) ? fs.statSync(file).size : 0;
    // video second 0 = recorder start; offset_ms tells a player where run_start (t = 0) falls inside the video
    fs.writeFileSync(path.join(log.dir, 'view.json'), JSON.stringify({ file: 'view.webm', bytes, ...(res.incomplete ? { incomplete: true } : {}), video_started_at: recorder.startedAt, run_started_at: runStartedAt, offset_ms: runStartedAt ? runStartedAt - recorder.startedAt : null }, null, 2));
    console.error(res.incomplete ? `[recorder] WARNING: the video is incomplete (the recorder lost the page); ${file} has only the first ${Math.round(bytes / 1e6)} MB. Record this run again.` : `[recorder] saved ${file} (${Math.round(bytes / 1e6)} MB)`);
  }
  try {
    control?.close();
    bot?.quit();
  } catch {
    /* ignore */
  }
  setTimeout(() => process.exit(0), 300);
}
