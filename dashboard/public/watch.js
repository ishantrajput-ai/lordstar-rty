import { CORE, CORE_LABEL, actionText, clock, defaultPair, frameAt, matchInfo } from './watch-model.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const state = { runs: [], sides: [], t: 0, playing: false, speed: 4, last: 0, duration: 0, dirty: true };

function buildSide(slot) {
  const root = el('section', `side side-${slot}`);
  const head = el('div', 'side-head');
  const title = el('h2', 'side-title');
  const result = el('span', 'side-result');
  const now = el('div', 'side-now'); // this agent's own current goal, once the player changed it (inside the head: the side is a 4-row grid)
  now.hidden = true;
  head.append(title, result, now);

  const screen = el('div', 'screen');
  const video = el('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const loading = el('div', 'loading', 'Loading video…');
  const stamp = el('div', 'stamp');
  const thought = el('div', 'thought');
  const quote = el('p', 'quote');
  const act = el('p', 'act');
  thought.append(quote, act);
  const finish = el('div', 'finish');
  screen.append(video, loading, stamp, thought, finish);
  video.addEventListener('error', () => {
    loading.hidden = false;
    loading.textContent = 'This video could not be decoded';
  });

  const ladder = el('ol', 'ladder');
  const rungs = CORE.map((m) => {
    const li = el('li', null, CORE_LABEL[m]);
    ladder.append(li);
    return li;
  });
  const stats = el('div', 'stats');
  root.append(head, screen, ladder, stats);
  return { slot, now, root, title, result, video, loading, stamp, thought, quote, act, finish, rungs, stats, events: [], meta: null, key: '' };
}

// One selection = metadata, events and video of the SAME run, published together. A newer choice on the same side
// cancels an older one still loading (so a fast click can never pair one run's video with another run's events).
async function loadSide(side, id) {
  const gen = (side.gen = (side.gen || 0) + 1);
  if (!id) {
    // never fill a missing side with another task's run or with the other side's run
    side.meta = null;
    side.events = [];
    side.key = '';
    side.video.removeAttribute('src');
    side.loading.hidden = false;
    side.loading.textContent = side.slot === 'left' ? 'No LLM-only recording for this task yet' : 'No LLM + harness recording for this task yet';
    updateHeader();
    state.dirty = true;
    return;
  }
  const meta = state.runs.find((r) => r.id === id) || null;
  side.loading.hidden = false;
  side.loading.textContent = 'Loading video…';
  try {
    if (!meta) throw new Error('unknown run');
    const res = await fetch(`/api/run/${encodeURIComponent(id)}/events`);
    if (!res.ok) throw new Error(`events: HTTP ${res.status}`);
    const events = await res.json();
    // whole file as a blob: MediaRecorder WebM has no seek index, and a local blob seeks reliably
    const vres = await fetch(`/api/run/${encodeURIComponent(id)}/video`);
    if (!vres.ok) throw new Error(`video: HTTP ${vres.status}`);
    const blob = await vres.blob();
    if (side.gen !== gen) return; // a newer choice won
    if (side.objectUrl) URL.revokeObjectURL(side.objectUrl); // free the previous video's memory
    side.objectUrl = URL.createObjectURL(blob);
    side.meta = meta;
    side.events = events;
    side.key = '';
    side.video.src = side.objectUrl;
    side.video.playbackRate = state.speed;
    side.loading.hidden = true;
  } catch (e) {
    if (side.gen !== gen) return;
    side.meta = meta;
    side.events = [];
    side.key = '';
    side.video.removeAttribute('src');
    side.loading.textContent = `This recording cannot be played (${e.message})`;
  }
  updateHeader();
  state.dirty = true;
}

/** The header's claim and the SYNTHETIC badge follow BOTH sides. */
function updateHeader() {
  const [a, b] = state.sides.map((s) => s.meta);
  $('synthetic').hidden = !state.sides.some((s) => s.meta?.synthetic);
  const m = matchInfo(a, b);
  const task = document.querySelector('.task');
  task.classList.toggle('mismatch', !m.same);
  task.firstChild.textContent = !a || !b ? 'One side has no recording · task: '
    : m.same ? 'Same model · same world · same starting task: ' : `Not a matched pair (different ${m.diffs.join(', ')}) · task: `;
}

function videoTarget(side, t = state.t) {
  return (t + (side.meta?.offset_ms || 0)) / 1000;
}

/** How long a side's video keeps going after run_end: a finished house gets its closing shot (the bot steps back). */
function tailMs(side) {
  const end = side.events.find((e) => e.type === 'run_end');
  const start = side.events[0];
  return end?.reason === 'completed' && start?.task === 'house' ? 12000 : 1500;
}

function syncVideo(side) {
  const v = side.video;
  if (!v.src || v.readyState < 1) return;
  const end = side.events.find((e) => e.type === 'run_end');
  const over = end && state.t >= end.t + tailMs(side);
  // past the end the picture freezes on the last moment of the run (also when scrubbing straight past it)
  const target = videoTarget(side, over ? end.t + tailMs(side) - 100 : state.t);
  const shouldPlay = state.playing && !over;
  if (Math.abs(v.currentTime - target) > 0.35 * state.speed) v.currentTime = target;
  if (v.playbackRate !== state.speed) v.playbackRate = state.speed;
  if (shouldPlay && v.paused) v.play().catch(() => {});
  if (!shouldPlay && !v.paused) v.pause();
}

function render(side) {
  const f = frameAt(side.events, state.t);
  const key = JSON.stringify([f.decision?.step, f.thinking, f.stamp?.t, f.reached.length, f.ended?.reason, f.caught, f.mistakes, f.built?.placed, f.goal, f.unmet]);
  if (key === side.key) return;
  side.key = key;
  side.root.dataset.mode = f.mode || '';
  side.title.textContent = f.label;

  if (f.thinking) {
    side.quote.textContent = 'thinking';
    side.quote.className = 'quote thinking';
    side.act.textContent = '';
  } else if (f.decision) {
    side.quote.className = 'quote';
    side.quote.textContent = f.decision.reason ? `“${f.decision.reason.replace(/\s*\[revised.*$/, '')}”` : '';
    const d = f.decision;
    const who = d.source === 'llm' ? 'model' : d.source === 'reflex' ? 'harness reflex'
      : /finishing the model's intent/.test(d.reason || '') ? 'harness, finishing the model\'s intent' : 'harness plan';
    side.act.textContent = `${actionText(d.action)} · ${who}${d.think_ahead ? ' · ⚡ decided while moving' : ''}`;
  }
  side.thought.hidden = (!f.decision && !f.thinking) || !!f.ended;

  side.stamp.className = `stamp ${f.stamp ? `on ${f.stamp.kind}` : ''}`;
  side.stamp.replaceChildren();
  if (f.stamp) side.stamp.append(el('b', null, f.stamp.title), ...(f.stamp.detail ? [el('span', null, f.stamp.detail)] : []));

  side.rungs[0]?.parentElement?.classList.toggle('stale', f.ladderStale);
  side.rungs[0].parentElement.style.visibility = side.events.length ? '' : 'hidden'; // an empty side has no ladder
  side.rungs.forEach((li, i) => {
    li.textContent = CORE_LABEL[f.core[i]];
    li.classList.toggle('done', f.reached.includes(f.core[i]));
  });
  // the header names the task both runs started from; each side shows its own current goal below its title
  if (f.taskGoal) document.querySelector('.task b').textContent = f.taskGoal;
  side.now.hidden = !f.instruction;
  side.now.textContent = f.instruction ? `Goal now (the player changed it): ${f.goal}` : '';
  const done = f.reached.length;
  // after the player changed the goal, the score is the new structure's verified blocks, not the old six steps
  side.result.textContent = f.ladderStale ? (f.built ? `${f.built.placed}/${f.built.total}` : '—') : `${done}/6`;
  side.stats.replaceChildren(
    el('span', null, f.built ? `Step ${f.step} · ${f.built.placed}/${f.built.total} blocks` : `Step ${f.step}`),
    // naive: failure events the classifier logged; harness: moves it stopped or fixed (blocked, repaired, stuck)
    f.mode === 'naive' ? el('span', 'bad', `${f.mistakes} ${f.mistakes === 1 ? 'failure' : 'failures'} logged, none caught`) : el('span', 'good', `${f.caught} caught (blocked, repaired or stuck)`),
  );

  side.finish.className = `finish ${f.ended ? 'on' : ''}`;
  side.finish.replaceChildren();
  if (f.ended) {
    side.finish.classList.add(f.won ? 'won' : 'lost');
    side.finish.append(
      el('b', null, f.won ? f.wonLabel : f.outcome),
      el('span', null, f.won ? `in ${clock(f.ended.elapsed_ms)}${f.built ? ` · ${f.built.placed}/${f.built.total} blocks` : ''}` : `${done} of 6 steps in time · ${clock(f.ended.elapsed_ms)}`),
      // the harness says plainly what it cannot do; the model alone just gets the words and may ignore them
      ...(f.unmet ? [el('span', 'unmet', f.mode === 'harness' ? `Refused honestly: “${f.unmet}” (no blueprint for it)` : `Player asked: “${f.unmet}”, not done`)] : []),
    );
  }
}

function tick(now) {
  if (state.playing) {
    state.t += (now - state.last) * state.speed;
    if (state.t >= state.duration) {
      state.t = state.duration;
      setPlaying(false);
    }
  }
  state.last = now;
  // paused and nothing changed: no work at all (no event scans, no seeks)
  if (state.playing || state.dirty) {
    for (const s of state.sides) {
      syncVideo(s);
      render(s);
    }
    state.dirty = false;
  }
  $('clock').textContent = clock(state.t);
  if (document.activeElement !== $('scrub')) $('scrub').value = state.duration ? Math.round((state.t / state.duration) * 1000) : 0;
  requestAnimationFrame(tick);
}

function setPlaying(on) {
  if (on && state.t >= state.duration) state.t = 0;
  state.playing = on;
  state.dirty = true;
  $('play').textContent = on ? 'Pause' : state.t >= state.duration && state.duration ? 'Replay' : 'Play';
  $('play').setAttribute('aria-label', $('play').textContent);
}

function setSpeed(speed) {
  state.speed = speed;
  state.dirty = true;
  for (const b of document.querySelectorAll('[data-speed]')) b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === speed));
}

function recomputeDuration() {
  state.duration = Math.max(0, ...state.sides.map((s) => (s.events.find((e) => e.type === 'run_end')?.t ?? s.events.at(-1)?.t ?? 0) + Math.max(2000, tailMs(s))));
}

function fillPicker(select, value) {
  const none = el('option', null, '— no recording —');
  none.value = '';
  none.selected = !value;
  select.replaceChildren(none, ...state.runs.map((r) => {
    const o = el('option', null, `${r.task || 'pickaxe'} · ${r.mode === 'naive' ? 'LLM only' : r.variant ? `harness (${r.variant})` : 'LLM + harness'} · ${r.id.slice(-6)}`);
    o.value = r.id;
    o.selected = r.id === value;
    return o;
  }));
}

async function choose(slot, id) {
  setPlaying(false);
  await loadSide(state.sides[slot], id);
  recomputeDuration();
  state.t = 0;
  state.dirty = true;
}

async function main() {
  state.runs = await (await fetch('/api/recorded')).json();
  const stage = $('stage');
  if (!state.runs.length) {
    $('empty').hidden = false;
    return;
  }
  const params = new URLSearchParams(location.search);
  const pair = defaultPair(state.runs, params.get('task'));
  // a side with no matching recording stays empty and says so (no silent fallback to another task or the same run)
  const left = params.get('left') || pair.left;
  const right = params.get('right') || pair.right;
  state.sides = [buildSide('left'), buildSide('right')];
  stage.append(...state.sides.map((s) => s.root));
  fillPicker($('pick-left'), left);
  fillPicker($('pick-right'), right);
  $('pick-left').addEventListener('change', (e) => choose(0, e.target.value));
  $('pick-right').addEventListener('change', (e) => choose(1, e.target.value));
  $('play').addEventListener('click', () => setPlaying(!state.playing));
  $('scrub').addEventListener('input', (e) => {
    state.t = (Number(e.target.value) / 1000) * state.duration;
    state.dirty = true;
  });
  for (const b of document.querySelectorAll('[data-speed]')) b.addEventListener('click', () => setSpeed(Number(b.dataset.speed)));
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('select, input')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      setPlaying(!state.playing);
    } else if (e.key === 'r' || e.key === 'R') {
      state.t = 0;
      state.dirty = true;
    } else if (e.key === 'f' || e.key === 'F') {
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen().catch(() => {});
    } else if (['1', '2', '4'].includes(e.key)) setSpeed(Number(e.key));
  });
  setSpeed(state.speed);
  await Promise.all([loadSide(state.sides[0], left), loadSide(state.sides[1], right)]);
  recomputeDuration();
  setPlaying(false);
  requestAnimationFrame((now) => {
    state.last = now;
    tick(now);
  });
}

main().catch((e) => {
  $('empty').hidden = false;
  $('empty').textContent = `Could not load runs: ${e.message}`;
});
