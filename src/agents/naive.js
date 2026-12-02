// The BASELINE. A typical "LLM in a loop": look at state, ask the model, run the action, repeat.
// No verification, no persistent memory, no stuck detection, no planning scaffold, no reflexes.
// It gets the same model, the same skills, the same text state and the same goal as the harness.
import { chatJSON } from '../llm/ollama.js';
import { readState } from '../bot/state.js';
import { actionsFor, executeStep, toAction } from './shared.js';
import { taskFor } from '../tasks.js';

const system = (task, help) => `You control a Minecraft player in survival mode (peaceful difficulty).
${task.goalText}
Each turn choose exactly ONE action. Available actions:
${help}
Reply with JSON only: {"thought": "<one short sentence, max 15 words>", "action": "${task.actions.join('|')}", "block"/"item"/"count"/"direction": ...}`;

function describe(state, recent) {
  const inv = Object.entries(state.inventory).map(([k, v]) => `${k} x${v}`).join(', ') || 'empty';
  const near = Object.entries(state.nearby_blocks).filter(([, v]) => v > 0).map(([k, v]) => `${k}:${v}`).join(', ') || 'nothing notable';
  const hist = recent.length ? recent.map((r) => `- ${r}`).join('\n') : '(none yet)';
  return `Position: ${state.pos.x}, ${state.pos.y}, ${state.pos.z} | Health ${state.health}/20 | Food ${state.food}/20
Inventory: ${inv}
Blocks within 16 of you: ${near}
Your last actions:
${hist}
What is your next action?`;
}

export async function runNaive({ bot, cfg, log, classifier, tracker, deadline }) {
  const task = taskFor(cfg.task);
  const { schema, help } = actionsFor(task);
  const SYSTEM = system(task, help);
  const recent = [];
  let step = 0;
  while (Date.now() < deadline && !tracker.coreDone()) {
    if (bot.health <= 0) return 'died';
    if (bot.lordstarStop || deadline - Date.now() < 500) break;
    // the player's words reach the naive agent too, as plain text in its prompt (it has no planner to act on them)
    while (bot.lordstarInbox?.length) {
      const msg = bot.lordstarInbox.shift();
      recent.push(`PLAYER SAYS: "${msg.text}"`);
      // Honest: the model reads it, but nothing turns it into a new goal (no designer, no blueprint but the task's own
      // house), so it is not "accepted" as a goal; the replay shows whether the model did anything with it.
      const reply = 'Passed to the model as text only: the model alone has no planner or designer to turn it into a new goal.';
      log.emit('instruction', { step: step + 1, text: msg.text, from: msg.from, accepted: false, reply, latency_ms: 0 });
      msg.resolve({ heard: msg.text, accepted: false, reply });
    }
    bot.lordstarInterrupt = false;
    step++;
    const before = readState(bot);
    log.emit('state', { step, ...before });

    const asked = Date.now();
    const reply = await chatJSON({
      host: cfg.ollamaHost,
      model: cfg.model,
      timeoutMs: Math.min(30000, deadline - Date.now()), // never wait for the model past the time limit
      schema,
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: describe(before, recent.slice(-6)) },
      ],
    }).catch((e) => ({ parsed: null, latency_ms: Date.now() - asked, error: e.message })); // the real time lost

    const action = toAction(reply.parsed);
    if (!action) {
      log.emit('decision', { step, source: 'llm', goal: 'ladder', action: { name: 'invalid_reply', args: {} }, latency_ms: reply.latency_ms, reason: reply.error || 'unparseable reply' });
      recent.push('(invalid reply) -> nothing happened');
      continue;
    }
    log.emit('decision', { step, source: 'llm', goal: 'ladder', action, latency_ms: reply.latency_ms, reason: String(reply.parsed.thought || '').slice(0, 160) });

    const { result } = await executeStep({ bot, log, classifier, tracker, step, action, latencyMs: reply.latency_ms, before, handled: false, deadline });
    recent.push(`${action.name}(${Object.values(action.args).join(', ')}) -> ${result.ok ? 'ok' : 'error: ' + result.error}`);
  }
  return tracker.coreDone() ? 'completed' : 'timeout';
}
