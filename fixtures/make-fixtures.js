// Generates SYNTHETIC sample runs so the dashboard/eval can be built before the real agent exists.
// Every run_start carries synthetic:true. These are NOT results and must never be shown as results.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'runs');
let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const between = (a, b) => Math.round(a + rnd() * (b - a));

const MILESTONES = [
  { name: 'log', goal: 'get wood', action: { name: 'collect', args: { block: 'oak_log', count: 4 } }, inv: { oak_log: 4 } },
  { name: 'planks', goal: 'make planks', action: { name: 'craft', args: { item: 'oak_planks', count: 8 } }, inv: { oak_planks: 8 } },
  { name: 'crafting_table', goal: 'make a crafting table', action: { name: 'craft', args: { item: 'crafting_table', count: 1 } }, inv: { oak_planks: 4, crafting_table: 1 } },
  { name: 'wooden_pickaxe', goal: 'make a wooden pickaxe', action: { name: 'craft', args: { item: 'wooden_pickaxe', count: 1 } }, inv: { oak_planks: 1, wooden_pickaxe: 1 } },
  { name: 'cobblestone', goal: 'mine stone', action: { name: 'collect', args: { block: 'stone', count: 3 } }, inv: { wooden_pickaxe: 1, cobblestone: 3 } },
  { name: 'stone_pickaxe', goal: 'make a stone pickaxe', action: { name: 'craft', args: { item: 'stone_pickaxe', count: 1 } }, inv: { wooden_pickaxe: 1, stone_pickaxe: 1 } },
  { name: 'furnace', goal: 'build a furnace', action: { name: 'craft', args: { item: 'furnace', count: 1 } }, inv: { stone_pickaxe: 1, furnace: 1 } },
];
const FILLER = [
  { name: 'goto', args: { x: 12, y: 64, z: -8 } },
  { name: 'collect', args: { block: 'oak_log', count: 4 } },
  { name: 'look_around', args: {} },
];

function diff(a, b) {
  const d = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const n = (b[k] || 0) - (a[k] || 0);
    if (n) d[k] = n;
  }
  return d;
}

function genRun({ mode, runIndex, fillers, tail, endReason }) {
  const harness = mode === 'harness';
  const runId = `${mode}-${runIndex}-20261201T10${String(runIndex).padStart(2, '0')}00`;
  const lines = [];
  let t = 0, step = 0, inv = {}, pos = { x: 0, y: 64, z: 0 }, sinceMilestone = 0, flat = 0;
  const emit = (type, o) => lines.push(JSON.stringify({ v: 1, run_id: runId, t, type, ...o }));

  emit('run_start', { mode, model: 'qwen3.5:9b', seed: 42, run_index: runIndex, time_limit_s: 300, synthetic: true });

  const doStep = (action, goal, source, ms) => {
    step++;
    const lat = between(3500, 9000);
    t += lat;
    emit('decision', { step, source, goal, action, latency_ms: lat });
    if (lat > 8000) emit('failure', { step, mode: 'latency_stall', detail: `decision took ${lat} ms`, handled: harness });
    t += between(800, 6000);
    const effective = !!ms;
    const next = effective ? ms.inv : inv;
    const moved = effective ? between(2, 14) : 0;
    emit('action_result', { step, action, ok: true, duration_ms: between(800, 6000), inventory_delta: diff(inv, next), moved_blocks: moved });
    if (effective) { pos = { x: pos.x + moved, y: 64, z: pos.z }; flat = 0; }
    else {
      flat++;
      emit('failure', { step, mode: 'no_effect_action', detail: 'inventory and position unchanged', handled: harness });
      if (flat >= 3) emit('failure', { step, mode: 'memory_loop', detail: `repeated ${action.name} ${flat}x`, handled: harness });
      if (rnd() < 0.15) emit('failure', { step, mode: 'perception_error', detail: 'believed target block was reachable', handled: harness });
    }
    if (harness) {
      emit('verification', { step, verdict: effective ? 'effective' : 'no_effect', detail: effective ? 'inventory changed as expected' : 'no state change after action' });
      if (!effective && flat >= 2) {
        emit('stuck', { step, signal: 'same_state_2_steps', recovery: 'replan_with_lesson' });
        emit('memory_write', { step, kind: 'lesson', text: `${action.name} did nothing from this position; move first` });
      }
    }
    inv = next;
    sinceMilestone++;
    if (sinceMilestone === 10) emit('failure', { step, mode: 'no_progress', detail: '10 steps without a milestone', handled: harness });
    emit('state', { step, pos, health: 20, food: 20 - Math.floor(step / 12), inventory: inv, nearby_blocks: { oak_log: between(0, 20), stone: between(0, 40) } });
  };

  fillers.forEach((n, i) => {
    for (let k = 0; k < n; k++) doStep(FILLER[between(0, FILLER.length - 1)], MILESTONES[i].goal, harness ? 'reflex' : 'llm', null);
    doStep(MILESTONES[i].action, MILESTONES[i].goal, harness ? 'curriculum' : 'llm', MILESTONES[i]);
    emit('milestone', { step, name: MILESTONES[i].name });
    if (harness && runIndex === 1) emit('memory_write', { step, kind: 'skill', text: `skill: ${MILESTONES[i].name} via ${MILESTONES[i].action.name}` });
    sinceMilestone = 0;
  });
  for (let k = 0; k < tail; k++) doStep(FILLER[k % 2], 'keep trying', 'llm', null);
  emit('run_end', { reason: endReason, milestones_reached: fillers.length, steps: step, elapsed_ms: t });

  const dir = path.join(OUT, runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'events.jsonl'), lines.join('\n') + '\n');
  return runId;
}

fs.rmSync(OUT, { recursive: true, force: true });
const made = [
  genRun({ mode: 'naive', runIndex: 1, fillers: [1, 2, 6], tail: 18, endReason: 'timeout' }),
  genRun({ mode: 'naive', runIndex: 2, fillers: [2, 3, 5, 9], tail: 6, endReason: 'timeout' }),
  genRun({ mode: 'harness', runIndex: 1, fillers: [2, 3, 1, 4, 3, 2, 3], tail: 0, endReason: 'completed' }),
  genRun({ mode: 'harness', runIndex: 2, fillers: [1, 1, 0, 2, 1, 1, 1], tail: 0, endReason: 'completed' }),
  genRun({ mode: 'harness', runIndex: 3, fillers: [0, 0, 0, 1, 0, 1, 0], tail: 0, endReason: 'completed' }),
];
console.log('SYNTHETIC fixtures written:', made.join(', '));
