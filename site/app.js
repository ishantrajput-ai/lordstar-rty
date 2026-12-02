// The site runs the project's own modules in the browser: the blueprints, the replay model and the playtest report.
import { castle, cottage } from './lib/blueprint.js';
import { frameAt, clock, sideLabel, actionText, CORE_LABEL } from './lib/watch-model.js';
import { playtestReport } from './lib/playtest.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const parse = (text) => text.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

// ---------- 3D voxel blueprint, built block by block ----------
const PLANS = { castle: () => castle(), cottage: () => cottage({ width: 5, depth: 5, height: 3 }), bigcastle: () => castle({ size: 7, wallHeight: 4 }) };
const COLORS = {
  frame: ['#8a6236', '#6b4a27', '#4f361c'],
  wall: ['#d8b071', '#b98f55', '#97713f'],
  roof: ['#c79a5b', '#a57b42', '#80602f'],
  door: ['#7a5230', '#5e3f24', '#47301b'],
};
const canvas = $('voxels');
const ctx = canvas.getContext('2d');
let plan = PLANS.castle();
let shown = 0;
let angle = 0;
function project(x, y, z, cx, cy, s) {
  return [cx + (x - z) * s * 0.866, cy + (x + z) * s * 0.5 - y * s];
}
function drawVoxels() {
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const n = plan.width;
  const s = Math.min(W, H) / (n * 2.2 + 2);
  const cx = W / 2;
  const cy = H * 0.36;
  // ground tiles
  const turn = (x, z) => {
    const a = ((angle % 4) + 4) % 4;
    return a === 0 ? [x, z] : a === 1 ? [n - 1 - z, x] : a === 2 ? [n - 1 - x, n - 1 - z] : [z, n - 1 - x];
  };
  for (let x = -1; x <= n; x++) {
    for (let z = -1; z <= n; z++) {
      const [a, b] = [x, z];
      const p = [project(a, 0, b, cx, cy, s), project(a + 1, 0, b, cx, cy, s), project(a + 1, 0, b + 1, cx, cy, s), project(a, 0, b + 1, cx, cy, s)];
      ctx.fillStyle = (x + z) % 2 ? '#2f6b3a' : '#2a6034';
      ctx.beginPath();
      p.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
      ctx.fill();
    }
  }
  const blocks = plan.blocks.slice(0, shown).map((b) => {
    const [x, z] = turn(b.x, b.z);
    return { ...b, x, z };
  });
  blocks.sort((a, b) => a.x + a.z - (b.x + b.z) || a.y - b.y);
  for (const b of blocks) {
    const [top, left, right] = COLORS[b.part] || COLORS.wall;
    const P = (dx, dy, dz) => project(b.x + dx, b.y + dy, b.z + dz, cx, cy, s);
    const face = (pts, color) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.18)';
      ctx.lineWidth = 1;
      ctx.stroke();
    };
    face([P(0, 1, 0), P(1, 1, 0), P(1, 1, 1), P(0, 1, 1)], top);
    face([P(0, 1, 1), P(1, 1, 1), P(1, 0, 1), P(0, 0, 1)], left);
    face([P(1, 1, 0), P(1, 1, 1), P(1, 0, 1), P(1, 0, 0)], right);
  }
  $('counter').textContent = `${shown} / ${plan.blocks.length} blocks verified`;
}
let last = 0;
let doneAt = 0;
function animate(t) {
  if (t - last > 60) {
    last = t;
    if (shown < plan.blocks.length) {
      shown++;
      doneAt = t;
    } else if (t - doneAt > 2600) {
      angle++; // turn the finished building, then build it again from the next side
      shown = 0;
    }
    drawVoxels();
  }
  requestAnimationFrame(animate);
}
for (const b of document.querySelectorAll('[data-plan]')) {
  b.addEventListener('click', () => {
    plan = PLANS[b.dataset.plan]();
    shown = 0;
    angle++;
    for (const o of document.querySelectorAll('[data-plan]')) o.setAttribute('aria-pressed', String(o === b));
  });
}
// a gentle 3D tilt that follows the pointer
const stage = $('stage3d');
stage.addEventListener('pointermove', (e) => {
  const r = stage.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width - 0.5;
  const y = (e.clientY - r.top) / r.height - 0.5;
  stage.style.transform = `perspective(1100px) rotateY(${x * 10}deg) rotateX(${-y * 8}deg)`;
});
stage.addEventListener('pointerleave', () => { stage.style.transform = ''; });
requestAnimationFrame(animate);

// ---------- side-by-side replay of a real recorded pair ----------
const replay = { t: 0, playing: false, speed: 8, sides: [], duration: 1 };
function buildSide(root) {
  root.replaceChildren();
  const head = el('div', 'side-head');
  const title = el('h3');
  const score = el('span', 'score');
  head.append(title, score);
  const now = el('p', 'now');
  const stamp = el('div', 'stamp');
  const thought = el('p', 'thought');
  const act = el('p', 'act');
  const ladder = el('ol', 'ladder');
  const stats = el('p', 'stats');
  const finish = el('div', 'finish');
  root.append(head, now, stamp, thought, act, ladder, stats, finish);
  return { root, title, score, now, stamp, thought, act, ladder, stats, finish, events: [] };
}
function renderSide(side) {
  const f = frameAt(side.events, replay.t);
  side.root.dataset.mode = f.mode || '';
  side.title.textContent = f.label;
  side.score.textContent = f.ladderStale ? (f.built ? `${f.built.placed}/${f.built.total}` : '—') : `${f.reached.length}/6`;
  side.now.textContent = f.instruction ? `Goal now: ${f.goal}` : `Goal: ${f.taskGoal || f.goal}`;
  side.now.classList.toggle('changed', !!f.instruction);
  side.stamp.className = `stamp ${f.stamp ? `on ${f.stamp.kind}` : ''}`;
  side.stamp.replaceChildren(...(f.stamp ? [el('b', null, f.stamp.title), ...(f.stamp.detail ? [el('span', null, f.stamp.detail)] : [])] : []));
  side.thought.textContent = f.thinking ? 'thinking…' : f.decision?.reason ? `“${f.decision.reason.replace(/\s*\[revised.*$/, '')}”` : '';
  side.act.textContent = f.decision ? `${actionText(f.decision.action)}${f.decision.think_ahead ? ' · ⚡ decided while moving' : ''}` : '';
  side.ladder.replaceChildren(...f.core.map((m) => {
    const li = el('li', f.reached.includes(m) ? 'done' : '', CORE_LABEL[m]);
    return li;
  }));
  side.ladder.classList.toggle('stale', !!f.ladderStale);
  side.stats.textContent = `Step ${f.step}${f.built ? ` · ${f.built.placed}/${f.built.total} blocks` : ''} · ${f.mode === 'naive' ? `${f.mistakes} failures, none caught` : `${f.caught} caught by the harness`}`;
  side.finish.className = `finish ${f.ended ? (f.won ? 'on won' : 'on lost') : ''}`;
  side.finish.replaceChildren(...(f.ended ? [el('b', null, f.won ? f.wonLabel : f.outcome), el('span', null, f.won ? `in ${clock(f.ended.elapsed_ms)}` : `${f.reached.length} of 6 steps · ${clock(f.ended.elapsed_ms)}`), ...(f.unmet ? [el('span', 'unmet', f.mode === 'harness' ? `Refused: “${f.unmet}”` : `Player asked: “${f.unmet}”, not done`)] : [])] : []));
}
function tickReplay(now) {
  if (replay.playing) {
    replay.t = Math.min(replay.duration, replay.t + (now - replay.last) * replay.speed);
    if (replay.t >= replay.duration) setPlaying(false);
  }
  replay.last = now;
  for (const s of replay.sides) renderSide(s);
  $('clock').textContent = clock(replay.t);
  if (document.activeElement !== $('scrub')) $('scrub').value = Math.round((replay.t / replay.duration) * 1000);
  requestAnimationFrame(tickReplay);
}
function setPlaying(on) {
  if (on && replay.t >= replay.duration) replay.t = 0;
  replay.playing = on;
  $('play').textContent = on ? 'Pause' : 'Play';
}
$('play').addEventListener('click', () => setPlaying(!replay.playing));
$('scrub').addEventListener('input', (e) => { replay.t = (Number(e.target.value) / 1000) * replay.duration; });
for (const b of document.querySelectorAll('[data-s]')) {
  b.addEventListener('click', () => {
    replay.speed = Number(b.dataset.s);
    for (const o of document.querySelectorAll('[data-s]')) o.setAttribute('aria-pressed', String(o === b));
  });
}

// ---------- Playtest Lab ----------
let currentReport = null;
function showReport(events, name) {
  const r = playtestReport(events);
  currentReport = { ...r, name };
  // the report keeps its own layout; on the site it wears the site's cream theme
  $('report').srcdoc = r.html.replace('</style>', `body{background:#fbf8f2;color:#1f1b16}.card,li{background:#fff;border-color:#e8e0d2}.card span,.sub,time{color:#7a7166}li p{color:#4a443c}main{padding-top:28px}</style>`);
  $('report-title').textContent = `${r.summary.verdict} · ${name}`;
  $('download').disabled = false;
}
$('download').addEventListener('click', () => {
  if (!currentReport) return;
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([currentReport.html], { type: 'text/html' }));
  a.download = `playtest-${currentReport.name}.html`;
  a.click();
});
const drop = $('drop');
const readFile = async (file) => {
  try {
    showReport(parse(await file.text()), file.name.replace(/\.[^.]+$/, ''));
    $('report').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    $('report-title').textContent = `Could not read ${file.name}: ${e.message}`;
  }
};
drop.addEventListener('click', () => $('file').click());
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') $('file').click(); });
$('file').addEventListener('change', (e) => e.target.files[0] && readFile(e.target.files[0]));
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  if (e.dataTransfer.files[0]) readFile(e.dataTransfer.files[0]);
});

async function main() {
  const runs = await (await fetch('data/runs.json')).json();
  const cache = new Map();
  const load = async (id) => {
    if (!cache.has(id)) cache.set(id, parse(await (await fetch(`data/${id}.jsonl`)).text()));
    return cache.get(id);
  };
  // the replay pair: the recorded castle order, model alone on the left
  replay.sides = [buildSide($('side-left')), buildSide($('side-right'))];
  replay.sides[0].events = await load(runs[1].id);
  replay.sides[1].events = await load(runs[0].id);
  replay.duration = Math.max(...replay.sides.map((s) => s.events.at(-1).t)) + 1000;
  replay.t = 30000; // just after the player's words, so the first view shows the order landing
  requestAnimationFrame((t) => { replay.last = t; tickReplay(t); });

  // the lab: one click per run
  const list = $('runs');
  for (const r of runs) {
    const b = el('button', 'run');
    const ev = await load(r.id);
    const end = ev.find((e) => e.type === 'run_end');
    const pass = end?.reason === 'completed';
    b.append(el('b', null, r.title), el('span', null, r.note), el('em', pass ? 'pass' : 'fail', `${pass ? 'PASS' : 'FAIL'} · ${clock(end?.elapsed_ms ?? 0)} · ${sideLabel(ev[0])}`));
    b.addEventListener('click', () => {
      for (const o of list.children) o.classList.toggle('sel', o === b);
      showReport(ev, r.id);
    });
    list.append(b);
  }
  list.firstChild.click();

  // ---------- end to end: choose game -> choose test -> watch the AI play -> the report ----------
  const pick = (box) => box.querySelector('.sel');
  for (const box of [$('games'), $('tests')]) {
    box.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      for (const o of box.children) o.classList.toggle('sel', o === b);
    });
  }
  const session = { side: buildSide($('side-session')), t: 0, end: 0, running: false, seen: 0 };
  const feedLine = (e) => {
    const at = clock(e.t);
    if (e.type === 'decision') return [`${at}`, `${e.source === 'llm' ? 'model' : 'harness'} → ${actionText(e.action)}`, e.repaired ? 'repaired' : e.think_ahead ? 'think-ahead' : ''];
    if (e.type === 'instruction') return [`${at}`, `player: “${e.text}” → ${e.accepted ? 'new goal' : 'refused'}`, 'order'];
    if (e.type === 'milestone') return [`${at}`, `✓ ${CORE_LABEL[e.name] || e.name.replaceAll('_', ' ')}`, 'milestone'];
    if (e.type === 'verification' && e.phase === 'pre') return [`${at}`, `blocked: ${e.detail}`, 'blocked'];
    if (e.type === 'stuck') return [`${at}`, `stuck → ${e.recovery.replaceAll('_', ' ')}`, 'stuck'];
    if (e.type === 'action_result' && e.built) return [`${at}`, `world check: ${e.built.placed}/${e.built.total} blocks standing`, 'verified'];
    if (e.type === 'run_end') return [`${at}`, `run ended: ${e.reason}`, e.reason === 'completed' ? 'milestone' : 'blocked'];
    return null;
  };
  function sessionTick(now) {
    if (!session.running) return;
    session.t = Math.min(session.end, session.t + (now - session.last) * 14);
    session.last = now;
    const s = session.side;
    const keep = replay.t;
    replay.t = session.t;
    renderSide(s);
    replay.t = keep;
    $('session-clock').textContent = clock(session.t);
    while (session.seen < s.events.length && s.events[session.seen].t <= session.t) {
      const line = feedLine(s.events[session.seen++]);
      if (line) {
        const li = el('li', line[2]);
        li.append(el('time', null, line[0]), el('span', null, line[1]));
        $('feed').prepend(li);
      }
    }
    if (session.t >= session.end) {
      session.running = false;
      $('live').textContent = '● FINISHED · report ready';
      $('live').classList.add('done');
      const id = pick($('tests')).dataset.run;
      for (const o of $('runs').children) o.classList.remove('sel');
      showReport(s.events, id);
      setTimeout(() => $('lab').scrollIntoView({ behavior: 'smooth', block: 'start' }), 900);
      return;
    }
    requestAnimationFrame(sessionTick);
  }
  $('start').addEventListener('click', async () => {
    const id = pick($('tests')).dataset.run;
    const ev = await load(id);
    session.side.events = ev;
    session.t = 0;
    session.seen = 0;
    session.end = ev.at(-1).t;
    session.running = true;
    $('feed').replaceChildren();
    $('session').hidden = false;
    $('live').textContent = '● PLAYING';
    $('live').classList.remove('done');
    $('session-title').textContent = `Minecraft · ${pick($('tests')).querySelector('b').textContent} · ${ev[0].model}`;
    $('session').scrollIntoView({ behavior: 'smooth', block: 'center' });
    requestAnimationFrame((t) => { session.last = t; sessionTick(t); });
  });

  const bias = await (await fetch('data/bias.json')).json();
  $('biasbox').append(
    el('div', 'big', String(bias.differing)),
    el('p', null, `outcomes changed by identity, out of ${bias.probes} probes against the live ${bias.model}`),
    ...Object.entries(bias.by_request).map(([req, n]) => el('p', 'row', `“${req}”: ${n === 0 ? 'same goal and design for all 20 identities' : `${n} differed`}`)),
  );
}
main();
