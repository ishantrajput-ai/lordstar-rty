export const MODES = ['naive', 'harness'];
export const MODE_LABELS = { naive: 'Naive', harness: 'Lordstar' };
export const label = name => name.replaceAll('_', ' ').replace(/^./, first => first.toUpperCase());
export const seconds = ms => `${(ms / 1000).toFixed(1)} s`;

export function inBudgetMilestone(event, timeLimitS) {
  return event.type === 'milestone' && (timeLimitS == null || event.t <= timeLimitS * 1000);
}

export function pickaxeRuns(runs) {
  return [...runs.values()].filter(({ events: [start] }) => (start.task ?? 'pickaxe') === 'pickaxe');
}

export function sortedRuns(runs, mode) {
  return pickaxeRuns(runs).filter(run => run.events[0].mode === mode).sort((a, b) => {
    const first = a.events[0].run_id;
    const second = b.events[0].run_id;
    return second.split('-')[2].localeCompare(first.split('-')[2]) || b.events[0].run_index - a.events[0].run_index;
  });
}

export const finished = run => run?.events.at(-1).type === 'run_end';

export function demoRuns(runs) {
  const choose = (mode, filter) => {
    const candidates = sortedRuns(runs, mode).filter(filter);
    const real = candidates.filter(run => run.events[0].synthetic === false);
    return real.length ? real : candidates;
  };
  // The live column is the FULL harness: an ablation variant must never be shown as "Lordstar".
  return { recordings: choose('naive', finished), live: choose('harness', run => !run.events[0].variant)[0] };
}

export const REPLAY_SPEEDS = [1, 5, 20];

export function createReplay(initialSpeed) {
  let speed = REPLAY_SPEEDS.includes(initialSpeed) ? initialSpeed : 1;
  let offset = 0;
  let anchor = 0;
  let duration = 0;
  let paused = false;
  let current;
  const time = now => Math.min(duration, offset + (paused ? 0 : (now - anchor) * speed));
  function restart(now) {
    offset = 0;
    anchor = now;
    paused = false;
  }
  return {
    time,
    restart,
    get paused() { return paused; },
    get duration() { return duration; },
    get speed() { return speed; },
    use(run, now) {
      const id = run?.events[0].run_id;
      if (current !== id) {
        current = id;
        restart(now);
      }
      duration = run?.events.at(-1).t ?? 0;
    },
    setSpeed(next, now) {
      if (!REPLAY_SPEEDS.includes(next)) return;
      offset = time(now);
      anchor = now;
      speed = next;
    },
    toggle(now) {
      if (time(now) >= duration) restart(now);
      else {
        offset = time(now);
        anchor = now;
        paused = !paused;
      }
    },
  };
}

export function viewerUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      && !url.username && !url.password) return url.href;
  } catch {
    return null;
  }
  return null;
}

export function projectRun(events, time, coreMilestones) {
  const milestones = new Map();
  const lateMilestones = new Map();
  const failures = new Map();
  const decisions = [];
  const interventions = [];
  const notebook = [];
  let steps = 0;
  let failureCount = 0;
  let awaitingRecovery = false;
  let timeToCore = null;
  let end;
  let lastTime = 0;
  let lastEvent;
  const timeLimitS = events[0]?.time_limit_s;

  for (const event of events) {
    if (event.t > time) break;
    lastTime = event.t;
    lastEvent = event;
    if (event.step !== undefined) steps = Math.max(steps, event.step);
    switch (event.type) {
      case 'milestone':
        if (!inBudgetMilestone(event, timeLimitS)) {
          if (!milestones.has(event.name)) lateMilestones.set(event.name, event.t);
          break;
        }
        milestones.set(event.name, event.t);
        if (timeToCore === null && coreMilestones.every(name => milestones.has(name))) timeToCore = event.t;
        break;
      case 'decision':
        decisions.push(event);
        if (decisions.length > 8) decisions.shift();
        if (awaitingRecovery && ['reflex', 'curriculum'].includes(event.source)) {
          interventions.push(event);
          awaitingRecovery = false;
        }
        break;
      case 'failure': {
        const counts = failures.get(event.mode) ?? { count: 0, handled: 0 };
        counts.count++;
        counts.handled += Number(event.handled);
        failures.set(event.mode, counts);
        failureCount++;
        break;
      }
      case 'memory_write':
        notebook.push(event);
        break;
      case 'verification':
        if (event.phase !== 'pre') break;
        interventions.push(event);
        awaitingRecovery = true;
        break;
      case 'stuck':
        interventions.push(event);
        awaitingRecovery = true;
        break;
      case 'run_end':
        end = event;
        steps = event.steps;
        break;
    }
  }
  return {
    milestones, lateMilestones, failures, decisions, interventions, notebook, steps, failureCount, timeToCore, end, lastEvent,
    elapsed: end?.elapsed_ms ?? Math.max(lastTime, Number.isFinite(time) ? time : 0),
  };
}

export function failureStats(runs, failureModes) {
  const pickaxe = pickaxeRuns(runs);
  const synthetic = !pickaxe.some(run => run.events[0].synthetic === false)
    && pickaxe.some(run => run.events[0].synthetic === true);
  const sample = pickaxe.filter(run => {
    const start = run.events[0];
    return finished(run) && start.synthetic === synthetic && (start.variant ?? 'full') === 'full';
  });
  return {
    synthetic,
    modes: MODES.map(mode => {
      const group = sample.filter(run => run.events[0].mode === mode);
      const failures = Object.fromEntries(failureModes.map(kind => [kind, { count: 0, handled: 0 }]));
      let steps = 0;
      let flagged = 0;
      let total = 0;
      let vetoes = 0;
      let stuckDetections = 0;
      for (const { events } of group) {
        const failedSteps = new Set();
        steps += events.at(-1).steps;
        for (const event of events) {
          if (event.type === 'verification' && event.phase === 'pre') vetoes++;
          if (event.type === 'stuck') stuckDetections++;
          if (event.type !== 'failure' || !Object.hasOwn(failures, event.mode)) continue;
          failures[event.mode].count++;
          failures[event.mode].handled += Number(event.handled);
          failedSteps.add(event.step);
          total++;
        }
        flagged += failedSteps.size;
      }
      return { mode, runs: group.length, steps, flagged, failures, total, vetoes, stuckDetections };
    }),
  };
}

export function learningSeries(runs, core) {
  const groups = [];
  const current = new Map();
  const history = new Map();
  for (const run of sortedRuns(runs, 'harness').toReversed()) {
    if (!finished(run) || run.events[0].synthetic !== false) continue;
    const start = run.events[0];
    const evaluationId = start.evaluation_id ?? null;
    const variant = start.variant === 'full' ? null : start.variant ?? null;
    const key = JSON.stringify([start.model, start.seed, start.time_limit_s, evaluationId, variant]);
    const priorRunId = start.prior_run_id || null;
    const prior = history.get(priorRunId);
    const verified = prior?.key === key && prior.index < start.run_index;
    const linkedGroup = verified ? prior.group : undefined;
    let group = linkedGroup ?? current.get(key);
    const duplicate = group?.points.some(point => point.index === start.run_index);
    const legacyBreak = !linkedGroup && evaluationId === null && group?.points.at(-1).index + 1 !== start.run_index;
    if (!group || duplicate || legacyBreak) {
      group = { model: start.model, seed: start.seed, evaluationId, variant, points: [] };
      groups.push(group);
    }
    current.set(key, group);
    history.set(start.run_id, { key, index: start.run_index, group });
    const result = projectRun(run.events, Infinity, core);
    let warning = null;
    if (priorRunId && !verified) warning = 'Prior notebook run is unavailable or does not match this series.';
    else if (!priorRunId && start.run_index > 1) warning = 'No prior notebook run was recorded.';
    group.points.push({
      id: start.run_id, index: start.run_index, time: result.timeToCore, timeLimitS: start.time_limit_s,
      milestones: core.filter(name => result.milestones.has(name)).length, notes: result.notebook,
      priorRunId, verifiedPriorRunId: verified ? priorRunId : null, warning,
    });
  }
  for (const group of groups) group.points.sort((a, b) => a.index - b.index);
  return groups;
}
