import { MODE_LABELS, MODES, REPLAY_SPEEDS, createReplay, demoRuns, failureStats, finished, label, learningSeries, pickaxeRuns, projectRun, seconds, viewerUrl } from './model.js';

const byId = id => document.getElementById(id);
const make = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};
const headings = {
  compare: ['Recorded vs Live', 'Race to a stone pickaxe'],
  failures: ['Where runs go wrong', 'Failures across finished Naive and full Lordstar runs'],
  learning: ['Learning curve', 'Lordstar progress across finished real runs'],
  problem: ['AI agents are smart, but they play badly.', ''],
  result: ['The harness + result', 'Race to a stone pickaxe'],

};
const failureLabels = {
  perception_error: "Believed something that wasn't true",
  memory_loop: 'Forgot it already tried this',
  latency_stall: 'Took too long to decide',
  no_effect_action: 'Assumed it worked; nothing changed',
  no_progress: 'Busy, but not getting anywhere',
};
const failureExplanations = {
  perception_error: 'It tried to use a resource or reach a place it couldn’t.',
  memory_loop: 'It repeated an action that had already gone nowhere.',
  latency_stall: 'It spent more than eight seconds choosing a move.',
  no_effect_action: 'The action returned success without moving or changing inventory.',
  no_progress: 'Ten steps passed without a new milestone.',
};
const runs = new Map();
let recordingId = '';
const panels = new Map();
let milestones = [];
let core = [];
let failureModes = [];
let activeView = 'compare';
let story;
let storyRequest;
let frame;
const replay = createReplay(Number(new URLSearchParams(location.search).get('replay')));
let clock;
let lastViewerPoll = -Infinity;
let viewerCheck;
const speedSelect = byId('replay-speed');
for (const speed of REPLAY_SPEEDS) {
  const option = make('option', '', `${speed}×`);
  option.value = speed;
  speedSelect.append(option);
}
speedSelect.value = replay.speed;
speedSelect.addEventListener('change', () => {
  replay.setSpeed(Number(speedSelect.value), performance.now());
  schedule();
});

function buildPanel(mode) {
  const article = make('article', `run-panel ${mode}`);
  const head = make('header', 'run-header');
  const status = make('h2', 'run-status', mode === 'naive' ? 'Recorded run' : 'Waiting for live run');
  const select = make('select', 'presenter-control');
  head.append(status);
  if (mode === 'naive') {
    select.setAttribute('aria-label', 'Select recorded Naive run');
    select.addEventListener('change', () => {
      recordingId = select.value;
      schedule();
    });
    head.append(select);
  }
  const middle = make('div', 'run-middle');
  const ladder = make('ol', 'ladder');
  const ladderSection = make('section');
  ladderSection.append(make('h3', '', 'Milestones'), ladder);
  const detail = make('section');
  const feed = make('ol', 'feed');
  const viewer = make('div', 'viewer viewer-empty', 'Start the agent with --viewer-port 3007');
  const notices = make('ol', 'notices');
  const notebook = make('div', 'live-notebook');
  if (mode === 'harness') {
    detail.append(make('h3', '', 'Minecraft viewer'), viewer, make('h3', 'intervention-heading', 'Harness caught it'), notices);
  } else {
    detail.append(make('h3', '', 'Recent decisions'), feed);
  }
  middle.append(ladderSection, detail);
  article.append(head, middle);
  if (mode === 'harness') article.append(make('h3', 'intervention-heading', 'Notebook'), notebook);
  byId('compare-panels').append(article);
  return { status, select, viewer, notices, ladder, feed, notebook };
}
for (const mode of MODES) panels.set(mode, buildPanel(mode));

function showViewer(panel, url, state) {
  if (panel.viewerUrl === url && panel.viewerState === state) return;
  panel.viewerUrl = url;
  panel.viewerState = state;
  panel.viewer.classList.toggle('viewer-empty', state !== 'ready');
  if (state === 'ready') {
    const iframe = make('iframe');
    iframe.title = 'Live Lordstar Minecraft viewer';
    iframe.src = url;
    panel.viewer.replaceChildren(iframe);
  } else {
    const messages = {
      down: 'Minecraft viewer unavailable',
      waiting: 'Waiting for the Minecraft viewer',
      ended: 'Minecraft viewer disconnected at run end',
      missing: 'Start the agent with --viewer-port 3007',
    };
    panel.viewer.textContent = messages[state];
  }
}

function checkViewer(run, now) {
  const panel = panels.get('harness');
  const start = run?.events[0];
  const address = viewerUrl(start?.viewer_url);
  const state = !address ? 'missing' : finished(run) ? 'ended' : 'waiting';
  const url = state === 'waiting' ? address : null;
  const key = `${start?.run_id ?? ''} ${state} ${address ?? ''}`;
  if (panel.viewerKey !== key) {
    panel.viewerKey = key;
    lastViewerPoll = -Infinity;
    viewerCheck = undefined;
    showViewer(panel, url, state);
  }
  if (!url || viewerCheck || now - lastViewerPoll < 5000) return;
  lastViewerPoll = now;
  const pending = fetch(`/viewer-status?run=${encodeURIComponent(start.run_id)}`)
    .then(response => response.json()).then(result => result.available, () => false)
    .then(available => {
      if (viewerCheck === pending) showViewer(panel, url, available ? 'ready' : 'down');
    }).finally(() => {
      if (viewerCheck === pending) viewerCheck = undefined;
    });
  viewerCheck = pending;
}

function actionText(action) {
  return `${action.name}(${Object.values(action.args).map(value => typeof value === 'object' ? JSON.stringify(value) : value).join(', ')})`;
}

function caughtCard(event) {
  const notice = make('li', `toast ${event.type}`);
  if (event.type === 'verification') {
    const detail = event.detail.replace(/^blocked\s+/i, '');
    notice.append(make('strong', '', `Vetoed proposal: ${detail}`), make('span', '', 'The proposed move did not run'));
  } else if (event.type === 'stuck') {
    notice.textContent = `Stuck detection: ${event.signal} · next step: ${event.recovery}`;
  } else {
    notice.append(make('span', `source ${event.source}`, event.source), make('strong', '', actionText(event.action)));
  }
  return notice;
}

function updateChoices(choices) {
  const panel = panels.get('naive');
  const key = choices.map(run => run.events[0].run_id).join(' ');
  if (panel.choices !== key) {
    panel.choices = key;
    const automatic = make('option', '', choices.length ? 'Latest recording' : 'No finished recordings');
    automatic.value = '';
    panel.select.replaceChildren(automatic, ...choices.map(({ events }) => {
      const { run_id, run_index, synthetic } = events[0];
      const option = make('option', '', `Run ${run_index} · ${run_id.split('-')[2]}${synthetic ? ' · Synthetic' : ''}`);
      option.value = run_id;
      return option;
    }));
    panel.select.disabled = !choices.length;
  }
  panel.select.value = recordingId;
}

function renderNotebook(notes, entries) {
  for (const kind of ['lesson', 'skill', 'fact']) {
    const group = make('section');
    group.append(make('h4', '', label(kind) + 's'));
    const list = make('ol');
    for (const event of entries.toReversed()) if (event.kind === kind) list.append(make('li', '', event.text));
    if (!list.children.length) list.append(make('li', 'empty-notes', 'None yet'));
    group.append(list);
    notes.append(group);
  }
}

function renderPanel(mode, run, data) {
  const panel = panels.get(mode);
  const score = byId(`${mode}-score`);
  const reached = data ? core.filter(name => data.milestones.has(name)).length : '—';
  const scoreText = `${reached}/${core.length || 6}`;
  if (score.textContent !== scoreText) score.textContent = scoreText;
  // drives the segmented progress bar under each score (pure CSS reads --p)
  score.parentElement?.style?.setProperty?.('--p', String(typeof reached === 'number' ? reached / (core.length || 6) : 0));
  const start = run?.events[0];
  const state = !start ? 'waiting' : data?.end ? 'finished' : 'live';
  const reasons = { timeout: 'Time limit', died: 'Agent died', aborted: 'Aborted' };
  const finishReason = reasons[data?.end?.reason];
  const finishLabel = data?.end ? `FINISHED · ${scoreText} in ${seconds(data.elapsed)}${finishReason ? ` · ${finishReason}` : ''}` : '';
  const statusText = mode === 'naive' ? 'Recorded run'
    : state === 'waiting' ? 'Waiting for live run' : state === 'live' ? 'LIVE' : finishLabel;
  const status = [statusText, start?.variant, start?.synthetic ? 'Synthetic' : null].filter(Boolean).join(' · ');
  if (panel.status.textContent !== status) panel.status.textContent = status;
  if (mode === 'harness') {
    panel.status.dataset.state = state;
    const completedNow = state === 'finished' && panel.runId === start.run_id && panel.state === 'live';
    if (completedNow) score.classList.toggle('score-celebrate', true);
    if (panel.runId !== start?.run_id || state !== 'finished') score.classList.toggle('score-celebrate', false);
    panel.runId = start?.run_id;
    panel.state = state;
  }
  const timer = byId(`${mode}-timer`);
  const timerText = data ? seconds(data.elapsed) : '—';
  if (timer.textContent !== timerText) timer.textContent = timerText;
  if (panel.renderedThrough === data?.lastEvent && panel.renderedRun === run && panel.renderedCore === core) return;
  panel.renderedThrough = data?.lastEvent;
  panel.renderedRun = run;
  panel.renderedCore = core;
  panel.ladder.replaceChildren(...milestones.map((name, index) => {
    const time = data?.milestones.get(name);
    const late = data?.lateMilestones.get(name);
    const row = make('li', `${index < core.length ? 'core' : 'stretch'}${time === undefined ? '' : ' reached'}`);
    row.append(make('span', 'marker', time === undefined ? (index + 1) : '✓'),
      make('span', 'milestone-name', label(name)), make('span', 'timestamp',
        time !== undefined ? seconds(time) : late !== undefined ? 'Late (excluded)' : '—'));
    return row;
  }));
  if (mode === 'harness') {
    panel.notices.replaceChildren(...(data?.interventions.toReversed().map(caughtCard) ?? []));
    if (!panel.notices.children.length) panel.notices.append(make('li', 'empty-message', 'No interventions yet'));
    panel.notebook.replaceChildren();
    renderNotebook(panel.notebook, data?.notebook ?? []);
  } else {
    panel.feed.replaceChildren(...(data?.decisions.toReversed().map(event => {
      const row = make('li');
      row.append(make('span', `source ${event.source}`, event.source), make('span', 'action', actionText(event.action)),
        make('span', 'timestamp', seconds(event.latency_ms)));
      return row;
    }) ?? []));
    if (!panel.feed.children.length) panel.feed.append(make('li', 'empty-message', 'Waiting for recorded decisions'));
  }
}

function svg(tag, attributes, text) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

const percent = (part, whole) => whole ? `${Math.round(100 * part / whole)}%` : '—';

function renderFailures({ synthetic, modes }) {
  const board = make('div', 'failure-board');
  const head = make('header', 'chart-header failure-sample');
  for (const { mode, runs } of modes) {
    head.append(make('h2', mode, `${MODE_LABELS[mode]} · n = ${runs} ${synthetic ? 'synthetic' : 'real'} ${runs === 1 ? 'run' : 'runs'}`));
  }
  board.append(head);
  const countText = ({ mode, runs, steps, flagged, total }) => runs
    ? `${MODE_LABELS[mode]}: ${total} failure ${total === 1 ? 'event' : 'events'} · Unique flagged steps ${flagged} of ${steps}`
    : `${MODE_LABELS[mode]}: no finished runs`;
  const takeaway = modes.every(item => !item.runs)
    ? 'Waiting for finished runs.'
    : modes.map(countText).join(' · ');
  board.append(make('p', 'failure-takeaway', takeaway));
  const prevented = make('section', 'prevention-card');
  prevented.append(make('h3', '', 'Bad proposals vetoed and stuck detections'));
  const totals = make('div', 'prevention-totals');
  for (const { mode, runs, vetoes, stuckDetections } of modes) {
    const column = make('div', mode);
    const perRun = total => runs ? Number((total / runs).toFixed(2)) : '—';
    column.append(make('strong', '', MODE_LABELS[mode]),
      make('p', '', `Proposals vetoed per run ${perRun(vetoes)} · Stuck detections per run ${perRun(stuckDetections)}`));
    totals.append(column);
  }
  prevented.append(totals, make('p', 'chart-note', 'The harness vetoes proposals before execution. Stuck detections count alerts. The failure counts below come from separate events.'));
  board.append(prevented);
  const max = Math.max(1, ...modes.flatMap(mode => Object.values(mode.failures).map(value => value.count)));
  for (const failure of failureModes) {
    const group = make('section', 'failure-group');
    group.append(make('h3', '', failureLabels[failure]));
    for (const { mode, runs, total, failures } of modes) {
      const { count, handled } = failures[failure];
      const row = make('div', `bar-row ${mode}`);
      const chart = svg('svg', { viewBox: '0 0 500 12', preserveAspectRatio: 'none', 'aria-hidden': true });
      chart.append(svg('rect', { width: 500, height: 12, rx: 3, class: 'track' }));
      if (count) chart.append(svg('rect', { width: 500 * count / max, height: 12, rx: 3, class: 'fill' }));
      const rate = `${percent(handled, count)} handled`;
      row.append(make('span', 'bar-mode', MODE_LABELS[mode]), chart,
        make('strong', 'bar-count', runs ? count : '—'), make('span', 'bar-rate', `${percent(count, total)} of failures`),
        make('span', 'bar-rate', rate));
      group.append(row);
    }
    board.append(group);
  }
  board.append(make('p', 'chart-note', 'handled = the harness detected it; this does not prove it recovered'));
  byId('failures').replaceChildren(board);
}

function learningChart(points, coreCount, time) {
  const title = time ? 'Time to core six (s)' : 'Core milestones reached';
  const first = points[0].index;
  const span = points.at(-1).index - first;
  const x = index => span ? 86 + 632 * (index - first) / span : 400;
  const values = points.map(point => time ? (point.time === null ? point.timeLimitS : point.time / 1000) : point.milestones);
  const interval = time ? Math.max(1, Math.ceil(Math.max(...values) / 4)) : 1;
  const ceiling = time ? interval * 4 : coreCount;
  const scaleMax = ceiling + (time ? interval / 4 : 1);
  const y = value => 209 - (value / scaleMax) * 153;
  const chart = svg('svg', { viewBox: '0 0 780 268', role: 'img', 'aria-label': `${title} by run index` });
  chart.append(svg('text', { x: 86, y: 24, class: 'axis-title' }, title));
  for (let value = 0; value <= ceiling; value += interval) {
    chart.append(svg('line', { x1: 86, y1: y(value), x2: 718, y2: y(value), class: 'gridline' }),
      svg('text', { x: 70, y: y(value) + 5, 'text-anchor': 'end' }, value));
  }
  chart.append(svg('text', { x: 400, y: 260, 'text-anchor': 'middle', class: 'axis-title' }, 'Run index'));
  for (const { index } of points) {
    chart.append(svg('text', { x: x(index), y: 235, 'text-anchor': 'middle' }, index));
  }
  const previousPoints = new Map(points.map((point, index) => [point.id, {
    x: x(point.index), y: y(values[index]), measured: !time || point.time !== null,
  }]));
  for (const point of points) {
    const previous = previousPoints.get(point.verifiedPriorRunId);
    const current = previousPoints.get(point.id);
    if (previous?.measured && current.measured) {
      chart.append(svg('path', { d: `M${previous.x},${previous.y} L${current.x},${current.y}`, class: 'plot-line harness' }));
    }
  }
  points.forEach((point, index) => {
    const px = x(point.index);
    const py = y(values[index]);
    const unfinished = time && point.time === null;
    const dot = svg('circle', { cx: px, cy: py, r: 6, class: unfinished ? 'plot-dot harness unfinished' : 'plot-dot harness' });
    const fraction = `${point.milestones}/${coreCount}`;
    const value = unfinished ? `not finished (${fraction})` : time ? seconds(point.time) : fraction;
    const detail = unfinished ? ` · ${point.timeLimitS} s limit` : '';
    dot.append(svg('title', {}, `Run ${point.index} · ${value}${detail}`));
    chart.append(dot, svg('text', {
      x: unfinished ? Math.min(690, px) : px, y: py - 14, class: 'point-label harness', 'text-anchor': 'middle',
    }, value));
  });
  return chart;
}

function renderLearning(groups) {
  const section = byId('learning');
  if (!groups.length) {
    section.replaceChildren(make('p', 'graph-card empty-message', 'Waiting for a finished real Lordstar run · n = 0'));
    return;
  }
  const cards = groups.map(group => {
    const chart = make('article', 'graph-card');
    const variant = group.variant ? ` · ${group.variant}` : '';
    chart.append(make('h2', '', `${group.model} · World seed ${group.seed}${variant} · n = ${group.points.length}`));
    const charts = make('div', 'learning-plots');
    charts.append(learningChart(group.points, core.length, true), learningChart(group.points, core.length, false));
    chart.append(charts);
    const notes = make('div', 'learning-notes');
    for (const point of group.points) {
      const run = make('section');
      run.append(make('h3', '', `Run ${point.index} notebook`));
      if (point.warning) run.append(make('p', 'provenance-warning', point.warning));
      else if (point.verifiedPriorRunId) {
        const previous = group.points.find(other => other.id === point.verifiedPriorRunId);
        run.append(make('p', 'chart-note', `Loaded memory from run ${previous.index}`));
      }
      const list = make('ol');
      for (const note of point.notes) {
        const row = make('li');
        row.append(make('strong', 'note-kind', label(note.kind)), make('span', '', note.text));
        list.append(row);
      }
      if (!list.children.length) list.append(make('li', 'empty-notes', 'No notebook entries'));
      run.append(list);
      notes.append(run);
    }
    chart.append(notes);
    return chart;
  });
  section.replaceChildren(make('p', 'chart-note', 'Hollow dots mark the time limit for attempts that missed core six. Lines show recorded notebook handoffs.'),
    ...cards);
}

const harnessRows = [
  ['Actions with invalid assumptions or no effect', 'Check proposals and verify outcomes'],
  ['Missing prerequisites', 'Recipe planner'],
  ['Repeated stalls', 'Stuck detector and recovery ladder'],
  ['Forgotten attempts and discoveries', 'Persistent notebook'],
  ['Urgent changes while the model decides', 'Code reflexes'],
];

function refreshStory() {
  if (storyRequest) return;
  storyRequest = fetch('/story').then(response => response.json()).then(data => {
    story = data?.task === 'house' ? null : data;
    schedule();
  }).catch(() => {}).finally(() => { storyRequest = undefined; });
}

function renderAblation({ preliminary, rows }) {
  const article = make('article', 'story-card ablation-card');
  const header = make('header', 'result-header');
  header.append(make('h2', '', 'Ablation table'));
  if (preliminary) header.append(make('strong', 'preliminary', 'Preliminary'));
  const table = make('table', 'story-table ablation-table');
  const head = make('thead');
  const headings = make('tr');
  for (const title of ['Mode', 'Sample', 'Core six reached', 'Mean core milestones', 'Mean time to core six']) {
    const cell = make('th', '', title);
    cell.setAttribute('scope', 'col');
    headings.append(cell);
  }
  head.append(headings);
  const body = make('tbody');
  for (const { label, n, cells } of rows) {
    const row = make('tr');
    const title = make('th', '', label);
    title.setAttribute('scope', 'row');
    row.append(title, make('td', '', `n = ${n}`), ...cells.map(value => make('td', '', value)));
    body.append(row);
  }
  table.append(head, body);
  article.append(header, table);
  const late = rows.filter(row => row.lateExcluded > 0).map(row => `${row.label} ${row.lateExcluded}`);
  if (late.length) article.append(make('p', 'chart-note', `Core six late (excluded) · ${late.join(' · ')}`));
  return article;
}

function renderStory() {
  const section = byId(activeView);
  const stamp = JSON.stringify([failureModes, story]);
  if (section.dataset.stamp === stamp) return;
  section.dataset.stamp = stamp;
  if (activeView === 'problem') {
    const sample = `n = ${story?.counts.naive ?? 0} real Naive runs`;
    const cards = make('div', 'problem-cards');
    for (const [kind, description] of Object.entries(failureLabels)) {
      const card = make('article', 'story-card');
      card.append(make('h2', '', description));
      const measure = make('p', 'problem-value');
      measure.append(make('strong', '', story?.naive_failures[kind] ?? '—'), make('span', '', 'per run'));
      card.append(measure, make('p', 'problem-detail', failureExplanations[kind]));
      cards.append(card);
    }
    section.replaceChildren(make('p', 'story-meta', sample), cards,
      make('p', 'problem-strip', 'Same model. Same skills. Same text state. Same goal.'));
    return;
  }
  const layout = make('div', 'story-layout');
  const harness = make('article', 'story-card');
  harness.append(make('h2', '', 'How the harness responds'));
  const mechanisms = make('dl', 'mechanisms');
  for (const [problem, mechanism] of harnessRows) {
    const entry = make('div');
    entry.append(make('dt', '', problem), make('dd', '', mechanism));
    mechanisms.append(entry);
  }
  harness.append(mechanisms);
  const results = make('article', 'story-card');
  const header = make('header', 'result-header');
  header.append(make('h2', '', 'Measured results'));
  if (story?.preliminary !== false) header.append(make('strong', 'preliminary', 'Preliminary'));
  results.append(header);
  const sample = story?.sample ?? 'n = 0 runs each';
  const batch = story?.batch ? ` · Batch ${story.batch}` : '';
  results.append(make('p', 'story-meta', `${sample} · ${story?.model ?? '—'} · seed ${story?.seed ?? '—'} · ${story?.time_limit_s ?? '—'} s limit${batch}`));
  const table = make('table', 'story-table');
  const thead = make('thead');
  const th = make('tr');
  for (const title of ['Metric', 'Naive', 'Lordstar']) th.append(make('th', '', title));
  thead.append(th);
  const tbody = make('tbody');
  for (const { label: metric, cells, detailCells } of story?.rows ?? []) {
    const row = make('tr');
    const title = make('th', '', metric);
    title.setAttribute('scope', 'row');
    row.append(title, ...cells.map((value, index) => {
      const cell = make('td');
      cell.append(make('span', '', value));
      if (detailCells?.[index] && detailCells[index] !== '—') {
        cell.append(make('span', 'stretch-result', detailCells[index]));
      }
      return cell;
    }));
    tbody.append(row);
  }
  table.append(thead, tbody);
  if (story === null) results.append(make('p', 'chart-note', 'No stone-pickaxe results in the saved report.'));
  else results.append(table, make('p', 'chart-note', 'Time to core six uses runs that reached all six within the time limit.'));
  layout.append(harness, results);
  if (story?.ablation?.rows.length) layout.append(renderAblation(story.ablation));
  section.replaceChildren(layout);
}

function render() {
  frame = undefined;
  const now = performance.now();
  const { recordings, live } = demoRuns(runs);
  const chosen = recordings.find(run => run.events[0].run_id === recordingId);
  if (!chosen) recordingId = '';
  const recording = chosen ?? recordings[0];
  updateChoices(recordings);
  replay.use(recording, now);
  const time = replay.time(now);
  const ended = time >= replay.duration;
  const playback = Boolean(recording) && !replay.paused && !ended;
  const liveRunning = Boolean(live) && !finished(live);
  watchClock(activeView === 'compare' && (playback || liveRunning) && !document.hidden);
  byId('replay').hidden = !recording || activeView !== 'compare';
  byId('pause').lastChild.textContent = ended ? ' Restart' : replay.paused ? ' Resume' : ' Pause';
  byId('synthetic').hidden = !pickaxeRuns(runs).some(run => run.events[0].synthetic === true);
  const project = run => projectRun(run.events, finished(run) ? Infinity : Math.max(
    run.events.at(-1).t, Math.min(run.events[0].time_limit_s * 1000, now - run.liveAnchor),
  ), core);
  if (activeView === 'compare') {
    checkViewer(live, now);
    renderPanel('naive', recording, recording && projectRun(recording.events, time, core));
    renderPanel('harness', live, live && project(live));
  } else if (activeView === 'failures') {
    const stats = failureStats([...runs.values()], failureModes);
    const stamp = JSON.stringify(stats);
    if (byId('failures').dataset.stamp !== stamp) {
      renderFailures(stats);
      byId('failures').dataset.stamp = stamp;
    }
  } else if (activeView === 'learning') {
    const groups = learningSeries(runs, core);
    const stamp = JSON.stringify(groups);
    if (byId('learning').dataset.stamp !== stamp) {
      renderLearning(groups);
      byId('learning').dataset.stamp = stamp;
    }
  } else {
    renderStory();
  }
}

function schedule() {
  frame ??= requestAnimationFrame(render);
}

function switchView(view) {
  activeView = view;
  document.body.dataset.view = view;
  if (view === 'problem' || view === 'result') refreshStory();
  const [title, subtitle] = headings[view];
  byId('title').textContent = title;
  byId('subtitle').textContent = subtitle;
  byId('subtitle').hidden = !subtitle;
  for (const button of document.querySelectorAll('[data-view]')) {
    const current = button.dataset.view === view;
    byId(button.dataset.view).hidden = !current;
    if (current) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  schedule();
}
function toggleReplay() {
  if (!replay.duration) return;
  replay.toggle(performance.now());
  schedule();
}
function fullscreen() {
  const transition = document.fullscreenElement ? document.exitFullscreen?.() : document.documentElement.requestFullscreen?.();
  transition?.catch(() => {});
}

document.querySelectorAll('[data-view]').forEach(button =>
  button.addEventListener('click', () => switchView(button.dataset.view)));
byId('pause').addEventListener('click', toggleReplay);
document.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.repeat || event.target.closest('input, textarea')) return;
  const views = Object.keys(headings);
  const direction = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
  if (direction && !event.target.closest('select')) {
    event.preventDefault();
    const index = views.indexOf(activeView) + direction;
    if (views[index]) switchView(views[index]);
  }
  const view = views[Number(event.key) - 1];
  if (view) switchView(view);
  const key = event.key.toLowerCase();
  if (['p', 'f', 'r', 'v'].includes(key)) event.preventDefault();
  if (key === 'p') document.body.classList.toggle('presenter');
  if (key === 'v') document.body.classList.toggle('viewer-focus');
  if (key === 'f') fullscreen();
  if (key === 'r') {
    replay.restart(performance.now());
    schedule();
  }
  if (event.code === 'Space' && !event.target.closest('button, a, select') && !byId('replay').hidden) {
    event.preventDefault();
    toggleReplay();
  }
});

let feed;
let retryDelay = 1000;
const connection = byId('connection');

function connect() {
  const stream = new EventSource('/events');
  feed = stream;
  stream.onerror = () => {
    if (feed !== stream) return;
    feed = undefined;
    stream.close();
    connection.textContent = 'Reconnecting…';
    connection.dataset.reconnecting = 'true';
    setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 8000);
  };
  stream.onmessage = message => {
    if (feed !== stream) return;
    applyUpdate(JSON.parse(message.data));
  };
}

function applyUpdate(update) {
  const receivedAt = performance.now();
  const store = events => {
    const id = events[0].run_id;
    const liveAnchor = Math.min(runs.get(id)?.liveAnchor ?? Infinity, receivedAt - events.at(-1).t);
    runs.set(id, { events, liveAnchor });
  };
  if (update.snapshot) {
    retryDelay = 1000;
    connection.textContent = 'Connected';
    delete connection.dataset.reconnecting;
    const ids = new Set(update.snapshot.map(events => events[0].run_id));
    for (const id of runs.keys()) if (!ids.has(id)) runs.delete(id);
    update.snapshot.forEach(store);
    milestones = update.milestones.filter(name => !name.startsWith('house_'));
    core = milestones.slice(0, update.coreCount);
    failureModes = update.failureModes;
  } else if (update.remove) {
    runs.delete(update.id);
  } else if (update.reset || !runs.has(update.id)) {
    runs.delete(update.id);
    store(update.events);
  } else {
    const run = runs.get(update.id);
    run.events.push(...update.events);
    run.liveAnchor = Math.min(run.liveAnchor, receivedAt - run.events.at(-1).t);
  }
  schedule();
}

function watchClock(needed) {
  if (!needed) {
    if (clock !== undefined) clearTimeout(clock);
    clock = undefined;
  } else if (clock === undefined) {
    clock = setTimeout(() => {
      clock = undefined;
      schedule();
    }, 250);
  }
}

document.addEventListener('visibilitychange', schedule);
connect();
schedule();
