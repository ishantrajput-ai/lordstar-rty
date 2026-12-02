// The HARNESS agent. Same model, same skills, same text state, same goal as the naive agent. Added around it:
//  curriculum (picks the goal) + recipe planner (knows what is missing) + precheck/postcheck verification
//  + stuck detector with recovery + persistent notebook (lessons, skills, resource map).
// The LLM still chooses each action; code vetoes futile ones and takes over when the model stalls or is stuck.
import { chatJSON } from '../llm/ollama.js';
import { readState, distance } from '../bot/state.js';
import { hasReachable, houseStatus, runSkill } from '../bot/skills.js';
import { actionsFor, executeStep, toAction } from './shared.js';
import { taskFor, TASKS } from '../tasks.js';
import { GOAL_SCHEMA, checkReading, decideGoal, goalPrompt } from '../harness/goals.js';
import { countOf, describeStep, planFor, generic, RAW, RECIPES, simulate } from '../harness/knowledge.js';
import { MilestoneTracker } from '../classifier.js';
import { actionKey, completeIntent, postcheck, precheck, repair } from '../harness/verifier.js';
import { StuckDetector } from '../harness/stuck.js';
import { Notebook } from '../harness/memory.js';

const MAX_ATTEMPTS = 2; // a second veto in a row means the model is lost: the plan step is faster than a third call
const LLM_TIMEOUT_MS = 30000;

const system = (task, help) => `You control a Minecraft player in survival mode (peaceful difficulty). You are an autonomous agent with a safety harness:
actions whose preconditions fail are rejected before they run, and every result is verified against the real inventory${task.target === 'house' ? ' and world' : ''}.
Each turn choose exactly ONE action. Available actions:
${help}
Use the harness plan and notebook. Reply with JSON only: {"thought": "<one short sentence, max 12 words>", "action": "${task.actions.join('|')}", "block"/"item"/"count"/"direction": ...}`;

function nextMilestone(tracker) {
  return tracker.next() || 'furnace';
}

const planKey = (plan) => plan.map(describeStep).join(' | ');
// The facts a decision rests on: how much of each game item that matters (wood, tools, materials, the door) is held.
// A thought-ahead answer is used only if these are exactly what was predicted, not merely the same plan text.
// (Wood species can differ; the answer is still repaired and prechecked against the real inventory before it runs.)
const factKey = (inv) => {
  const sum = {};
  for (const [name, n] of Object.entries(inv)) {
    const g = generic(name);
    if (RECIPES[g] || RAW[g] || /_(pickaxe|axe)$/.test(name)) sum[g] = (sum[g] || 0) + n;
  }
  return Object.keys(sum).sort().map((k) => `${k}:${sum[k]}`).join(',');
};
const sameStep = (a, b) => a.name === b.name && generic(a.args?.block || a.args?.item || a.args?.direction || '') === generic(b.args?.block || b.args?.item || b.args?.direction || '');

function buildPrompt({ state, goal, plan, lastReport, lessons, forbidden, showPlan = true, house = null, instruction = null }) {
  const inv = Object.entries(state.inventory).map(([k, v]) => `${k} x${v}`).join(', ') || 'empty';
  const near = Object.entries(state.nearby_blocks).filter(([, v]) => v > 0).map(([k, v]) => `${k}:${v}`).join(', ') || 'nothing notable';
  const steps = plan.slice(0, 5).map((s, i) => `${i + 1}) ${describeStep(s)}`).join('  ');
  return [
    `Position: ${state.pos.x}, ${state.pos.y}, ${state.pos.z} | Health ${state.health}/20 | Food ${state.food}/20`,
    `Inventory: ${inv}`,
    `Blocks within 16: ${near}`,
    instruction ? `The player's latest instruction: "${instruction.text}". Your goal now: ${instruction.label} (the original task no longer applies).` : null,
    `Current goal: ${goal}`,
    house ? `House (verified in the world): ${house.placed}/${house.total} blocks standing; still to place: ${house.frameLeft} pillar logs, ${house.plankLeft} planks, ${house.doorLeft ? 'the door' : 'no door'}` : null,
    showPlan ? `Harness plan (computed from recipes and your inventory): ${steps || '(done)'}` : null,
    lastReport ? `Verified result of your last action: ${lastReport}` : null,
    lessons.length ? `Notebook:\n${lessons.map((l) => `- ${l}`).join('\n')}` : null,
    forbidden.size ? `Do NOT repeat (recently useless): ${[...forbidden].join('; ')}` : null,
    'Choose the next action.',
  ].filter(Boolean).join('\n');
}

export async function runHarness({ bot, cfg, log, classifier, tracker, deadline, notebookSnapshot = null }) {
  const notebook = new Notebook(cfg.memoryDir);
  if (cfg.runIndex === 1) notebook.reset();
  else if (notebookSnapshot) notebook.data = structuredClone(notebookSnapshot); // the same snapshot run_start names
  else notebook.load();
  notebook.data.last_run_id = cfg.runId;
  const stuck = new StuckDetector();
  const task = taskFor(cfg.task);
  const { schema, help } = actionsFor(task);
  const SYSTEM = system(task, help);
  // Ablations (see docs/EVENTS.md run_start.variant). Default = the full harness.
  //   plan-only  : recipe plan in the prompt, but no vetoes, verified feedback, stuck recovery or notebook
  //   no-planner : vetoes/verification/stuck/notebook, but no recipe knowledge or plan
  const planOn = cfg.variant !== 'no-planner';
  const guardOn = cfg.variant !== 'plan-only';

  let step = 0;
  let lastReport = null;
  let pending = null;
  let tableAt = null;
  let pendingPickup = false; // after the wooden pickaxe, carry the table along instead of crafting a second one
  let tableBanUntil = 0; // a table we could not reach is useless: plan a fresh one next to us
  let seq = [];
  let macro = []; // remaining steps of a completed intent (see completeIntent)
  let macroLabel = '';
  // Think-ahead: while the body runs a plan step, the model already decides the NEXT move from the predicted
  // outcome. If the real outcome matches the prediction, that answer is used at once (and still prechecked
  // against the real state); otherwise it is thrown away. The bot no longer stands still while thinking.
  const thinkAheadOn = guardOn && planOn && process.env.THINK_AHEAD !== '0';
  let spec = null;
  const remember = (kind, text) => log.emit('memory_write', { step, kind, text });
  // The player can change the goal mid-game (src/run.js: `npm run say` or the in-game chat). null = the task's own goal.
  let goal = null;
  let instruction = null; // {text, label} of the instruction now in force, shown to the model
  const buildActions = actionsFor(TASKS.house); // a structure goal always offers build(), whatever the task
  const isStructureGoal = () => (goal ? goal.type === 'structure' : task.target === 'house');
  const goalDone = () => {
    if (!goal) return tracker.coreDone();
    if (goal.type === 'item') return countOf(readState(bot).inventory, goal.item) > 0;
    return Boolean(houseStatus(bot)?.door); // the whole blueprint stands, checked block by block
  };
  const goalName = (t) => (instruction ? instruction.label : nextMilestone(t));

  /** Read one instruction, let the model propose the goal, let the harness decide, answer the player. */
  async function takeInstruction(msg) {
    const now = readState(bot);
    const secondsLeft = Math.max(0, (deadline - Date.now()) / 1000);
    const asked = await chatJSON({
      host: cfg.ollamaHost, model: cfg.model, schema: GOAL_SCHEMA, timeoutMs: Math.max(1000, Math.min(20000, deadline - Date.now())),
      messages: goalPrompt(msg.text, { inventory: now.inventory, secondsLeft, current: goalName(tracker) }),
    }).catch(() => null);
    // the model proposes; the harness checks its reading against the words (a missed "rehne do" / "forget the X")
    const { reading, overruled } = checkReading(asked?.parsed, msg.text);
    const original = task.target === 'house' ? 'the 5x5 cottage' : 'the stone pickaxe';
    const d = decideGoal(reading, msg.text, { inventory: now.inventory, secondsLeft, current: instruction?.label ?? original, original });
    if (overruled) d.notes = [`reading corrected: ${overruled}`, ...d.notes];
    let planText = '';
    if (d.cancel) {
      // back to the task's own goal (the event says so with accepted:true and goal = the original task)
      goal = null;
      instruction = null;
      bot.lordstarBlueprint = null;
      macro = [];
      pending = null;
      spec?.abort();
      spec = null;
      d.label = original;
    } else if (d.accepted) {
      goal = d.goal;
      instruction = { text: msg.text, label: d.label };
      bot.lordstarBlueprint = goal.type === 'structure' ? { name: goal.name, plan: goal.plan } : null;
      macro = [];
      pending = null;
      spec?.abort();
      spec = null;
      const tNear = now.nearby_blocks.crafting_table > 0;
      const next = goal.type === 'item' ? planFor(goal.item, now.inventory, { tableNearby: tNear }) : planFor('house', now.inventory, { tableNearby: tNear, house: houseStatus(bot) });
      planText = next.slice(0, 5).map(describeStep).join(' -> ') || 'done already';
    }
    log.emit('instruction', {
      step, text: msg.text, from: msg.from, accepted: d.accepted, ...(d.label ? { goal: d.label } : {}), reply: d.reply,
      ...(d.notes.length ? { notes: d.notes } : {}), ...(planText ? { plan: planText } : {}),
      model: asked?.parsed ? { kind: asked.parsed.kind, structure: asked.parsed.structure, thought: String(asked.parsed.thought || '').slice(0, 140) } : null,
      latency_ms: asked?.latency_ms ?? 0,
    });
    msg.resolve({ heard: msg.text, accepted: d.accepted, reply: d.reply, plan: planText, notes: d.notes });
  }

  while (Date.now() < deadline && !goalDone()) {
    // too little time to start another action: stop here (a last fraction of a second once logged 1,738 empty steps)
    if (deadline - Date.now() < 1000) break;
    if (bot.health <= 0) return 'died';
    if (bot.lordstarStop) break;
    step++;
    // a new instruction from the player comes first: the current action has already let go of the world
    while (bot.lordstarInbox?.length) {
      const msg = bot.lordstarInbox.shift();
      bot.lordstarInterrupt = bot.lordstarInbox.length > 0;
      await takeInstruction(msg);
    }
    bot.lordstarInterrupt = false;
    if (goalDone()) break;
    const before = readState(bot);
    log.emit('state', { step, ...before });

    const tableNearby = step > tableBanUntil && (before.nearby_blocks.crafting_table > 0 || (tableAt && distance(before.pos, tableAt) < 28));
    const structure = isStructureGoal();
    const target = goal?.type === 'item' ? goal.item : structure ? 'house' : tracker.reached.has('stone_pickaxe') ? 'furnace' : 'stone_pickaxe';
    const house = structure ? houseStatus(bot) : null; // what really stands, read from the world
    const { schema: stepSchema } = structure ? buildActions : { schema };
    const plan = planOn ? planFor(target, before.inventory, { tableNearby, house }) : [];
    const suggestion = plan[0] || { name: 'explore', args: { direction: 'north' } };
    const forbidden = guardOn ? stuck.forbidden(step) : new Set();
    const ctx = { inv: before.inventory, tableNearby, registry: bot.registry, forbidden, plan, knowledge: planOn, house };

    // keep the thought-ahead answer only if the world turned out exactly as predicted
    let ahead = null;
    if (spec) {
      const useful = spec.verdict === 'effective' && spec.planKey === planKey(plan) && spec.tableNearby === tableNearby
        && spec.facts === factKey(before.inventory)
        && !pending && !macro.length && !(planOn && pendingPickup && tableNearby);
      if (useful) ahead = spec;
      else spec.abort();
      spec = null;
    }

    let action = null;
    let source = 'llm';
    let reason = '';
    let latencyMs = 0;
    let repaired = null;
    let thoughtAhead = false;

    // continue a completed intent while each next step is still valid; otherwise drop it and ask the model again
    if (macro.length && !pending && !precheck(macro[0], ctx).ok) macro = [];

    if (macro.length && !pending) {
      action = macro.shift();
      source = 'curriculum';
      reason = `finishing the model's intent (${macroLabel}): ${describeStep(action)}`;
    } else if (planOn && pendingPickup && tableNearby && !pending) {
      action = { name: 'collect', args: { block: 'crafting_table', count: 1 } };
      source = 'curriculum';
      reason = 'picking the crafting table back up so it can be placed where the stone is';
      pendingPickup = false;
    } else if (pending?.recovery === 'explore_reflex') {
      action = { name: 'explore', args: { direction: stuck.nextDirection() } };
      source = 'reflex';
      reason = `stuck (${pending.signal}): moving to new terrain`;
    } else if (pending?.recovery === 'follow_plan') {
      action = { name: suggestion.name, args: suggestion.args };
      source = 'curriculum';
      reason = `stuck (${pending.signal}): following the recipe plan directly`;
    } else {
      const messages = [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: buildPrompt({ state: before, goal: goalName(tracker), plan, lastReport: guardOn ? lastReport : null, lessons: guardOn ? notebook.promptLessons() : [], forbidden, showPlan: planOn, house: guardOn ? house : null, instruction }) },
      ];
      let vetoed = null;
      for (let attempt = 0; attempt < MAX_ATTEMPTS && !action; attempt++) {
        let reply;
        if (attempt === 0 && ahead) {
          const waitFrom = performance.now();
          // usually already answered while the last action ran; never waited for past the time limit
          let cut;
          reply = await Promise.race([ahead.promise, new Promise((r) => { cut = setTimeout(() => r({ parsed: null, raw: '', latency_ms: 0, timedOut: true }), Math.max(0, deadline - Date.now())); })]);
          clearTimeout(cut);
          if (reply.timedOut) ahead.abort();
          latencyMs += Math.round(performance.now() - waitFrom); // only the time the bot actually waited
          thoughtAhead = !reply.timedOut && !!reply.parsed;
        } else {
          // never wait for the model past the time limit
          const wait = Math.min(LLM_TIMEOUT_MS, deadline - Date.now());
          if (wait < 500) break;
          const asked = Date.now();
          reply = await chatJSON({ host: cfg.ollamaHost, model: cfg.model, schema: stepSchema, messages, timeoutMs: wait })
            .catch(() => ({ parsed: null, raw: '', latency_ms: Date.now() - asked, timedOut: true })); // the real time lost
          latencyMs += reply.latency_ms;
        }
        if (reply.timedOut) break; // model is overloaded: do not queue more requests, fall back to the plan
        const cand = toAction(reply.parsed);
        if (!cand) {
          messages.push({ role: 'assistant', content: reply.raw || '{}' }, { role: 'user', content: 'That reply was invalid. Reply with one valid JSON action.' });
          continue;
        }
        // 1) repair a wrong detail (wood species, too-small count), 2) check the repaired move,
        // 3) if it is only missing sub-steps we can do from the inventory, do them, 4) otherwise veto
        const fix = guardOn && planOn ? repair(cand, ctx) : null;
        const proposal = fix ? fix.action : cand;
        const check = guardOn ? precheck(proposal, ctx) : { ok: true };
        const thought = String(reply.parsed.thought || '').slice(0, 140);
        if (check.ok) {
          action = proposal;
          reason = thought + (vetoed ? ` [revised after veto: ${vetoed}]` : '');
          if (fix) repaired = { from: cand, note: fix.note };
          break;
        }
        const chain = guardOn && planOn && !forbidden.has(actionKey(proposal)) ? completeIntent(proposal, ctx) : null;
        if (chain && precheck(chain[0], ctx).ok) {
          action = chain[0];
          macro = chain.slice(1);
          macroLabel = describeStep(proposal);
          reason = thought;
          repaired = { from: cand, note: `completed the intent in ${chain.length} steps: ${chain.map(describeStep).join(' -> ')}` };
          break;
        }
        vetoed = check.reason;
        log.emit('verification', { step, verdict: 'no_effect', phase: 'pre', detail: `blocked ${actionKey(cand)}: ${check.reason}` });
        if (check.lesson && notebook.addLesson(check.lesson, cfg.runId)) remember('lesson', check.lesson);
        messages.push({ role: 'assistant', content: reply.raw }, { role: 'user', content: `Rejected before running: ${check.reason}. Choose a different action.` });
      }
      if (!action) {
        action = { name: suggestion.name, args: suggestion.args };
        source = 'curriculum';
        reason = vetoed ? `model kept proposing blocked actions (${vetoed}); using plan step` : 'model gave no valid action; using plan step';
      }
    }
    pending = null;

    log.emit('decision', { step, source, goal: goalName(tracker), action, latency_ms: latencyMs, reason, ...(repaired ? { repaired } : {}), ...(thoughtAhead ? { think_ahead: true } : {}) });

    // start thinking about the next move now, from the predicted outcome of this one
    // (not while a completed intent still has steps queued: the next move is already known, no model call needed)
    if (thinkAheadOn && !macro.length && plan.length && sameStep(action, plan[0]) && Date.now() < deadline - 3000) {
      const sim = simulate(action, before.inventory, { tableNearby, house });
      const nextPlan = sim ? planFor(target, sim.inv, { tableNearby: sim.tableNearby, house: sim.house }) : [];
      if (sim && nextPlan.length) {
        const t2 = new MilestoneTracker(tracker.core);
        t2.reached = new Set(tracker.reached);
        t2.update(sim.inv, sim.house || {});
        const messages = [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: buildPrompt({ state: { ...before, inventory: sim.inv }, goal: goalName(t2), plan: nextPlan, lastReport: `${actionKey(action)} -> EFFECTIVE (expected)`, lessons: notebook.promptLessons(), forbidden: stuck.forbidden(step + 1), showPlan: true, house: sim.house, instruction }) },
        ];
        const ctrl = new AbortController();
        const promise = chatJSON({ host: cfg.ollamaHost, model: cfg.model, schema: stepSchema, messages, timeoutMs: Math.max(500, Math.min(LLM_TIMEOUT_MS, deadline - Date.now())), signal: ctrl.signal })
          .catch(() => ({ parsed: null, raw: '', latency_ms: 0, timedOut: true }));
        spec = { promise, abort: () => ctrl.abort(), planKey: planKey(nextPlan), tableNearby: sim.tableNearby, facts: factKey(sim.inv), verdict: null };
      }
    }

    // Spatial memory: if the resource is not in view but was seen before (same world), go there first.
    const category = action.name === 'collect' && RAW[generic(action.args.block)] ? generic(action.args.block) : null;
    const pre = async () => {
      if (!category || hasReachable(bot, action.args.block)) return;
      const loc = notebook.nearestResource(category, before.pos);
      if (loc) await runSkill(bot, 'goto', loc);
    };

    const out = await executeStep({ bot, log, classifier, tracker, step, action, latencyMs, before, handled: guardOn, pre: guardOn ? pre : null, deadline });
    const verdict = postcheck(action, before, out.after, out.result, out.movedBlocks, { before: house?.placed ?? 0, after: out.house?.placed ?? 0, total: out.house?.total });
    if (guardOn) log.emit('verification', { step, verdict: verdict.verdict, phase: 'post', detail: verdict.detail });
    lastReport = `${actionKey(action)} -> ${verdict.verdict.toUpperCase()}: ${verdict.detail}`;
    if (spec) spec.verdict = verdict.verdict;

    if (action.name === 'place' && verdict.verdict === 'effective') tableAt = out.after.pos;
    if (action.name === 'craft' && generic(action.args.item) === 'wooden_pickaxe' && verdict.verdict === 'effective' && !tracker.reached.has('stone_pickaxe')) pendingPickup = true;
    if (action.name === 'collect' && generic(action.args.block) === 'crafting_table') tableAt = null;
    if (action.name === 'craft' && out.result.error === 'unreachable') {
      tableAt = null;
      tableBanUntil = step + 8;
    }
    if (verdict.verdict === 'effective') seq.push(`${action.name}(${Object.values(action.args).join(',')})`);
    if (guardOn && category && verdict.verdict === 'effective' && notebook.rememberResource(category, out.after.pos)) {
      remember('fact', `${category} found near (${Math.round(out.after.pos.x)}, ${Math.round(out.after.pos.z)})`);
    }
    for (const m of out.fresh) {
      if (guardOn && notebook.addSkill(m, seq, cfg.runId)) remember('skill', `${m}: ${seq.join(' -> ')}`);
      seq = [];
    }
    if (guardOn && verdict.lesson && notebook.addLesson(verdict.lesson, cfg.runId)) remember('lesson', verdict.lesson);

    const invChanged = Object.keys(out.inventoryDelta).length > 0;
    const s = guardOn && stuck.record({ step, key: actionKey(action), verdict: verdict.verdict, invChanged, pos: out.after.pos, milestone: out.fresh.length > 0 });
    // Diagnosis: some failures say exactly what to do next; act on the reason instead of climbing the generic ladder.
    if (guardOn && !s && action.name === 'build' && out.result.error === 'no_space') {
      pending = { signal: 'no_flat_site', recovery: 'explore_reflex' };
      log.emit('stuck', { step, signal: 'no_flat_site', recovery: 'explore_reflex' });
      const lesson = 'build(house) needs a flat, clear 5x5 patch; when there is none here, move to open ground first.';
      if (notebook.addLesson(lesson, cfg.runId)) remember('lesson', lesson);
    }
    if (s) {
      log.emit('stuck', { step, signal: s.signal, recovery: s.recovery });
      pending = s;
      const lesson = `Repeating the same action without change (${action.name}) wastes time; change approach or explore.`;
      if (s.signal === 'repeat_no_effect' && notebook.addLesson(lesson, cfg.runId)) remember('lesson', lesson);
    }
    if (guardOn) notebook.save();
  }
  spec?.abort();
  return goalDone() ? 'completed' : 'timeout';
}
