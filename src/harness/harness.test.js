import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RECIPES, RAW, planFor, countOf, generic, describeStep } from './knowledge.js';
import { precheck, postcheck, actionKey } from './verifier.js';
import { StuckDetector } from './stuck.js';
import { Notebook } from './memory.js';

/** Tiny game simulator: applies a plan to an inventory using the same recipe table. */
function simulate(steps, startInv, tableNearby = false) {
  const inv = { ...startInv };
  let table = tableNearby;
  const take = (item, n) => {
    let left = n;
    for (const k of Object.keys(inv)) if (generic(k) === generic(item) && left > 0) { const u = Math.min(inv[k], left); inv[k] -= u; left -= u; }
    assert.equal(left, 0, `ran out of ${item}`);
  };
  for (const s of steps) {
    if (s.name === 'collect') {
      const raw = Object.values(RAW).find((r) => r.block === s.args.block);
      if (raw.tools) assert.ok(raw.tools.some((t) => (inv[t] || 0) > 0), `mining ${s.args.block} without a tool`);
      const drop = s.args.block === 'log' ? 'oak_log' : s.args.block === 'stone' ? 'cobblestone' : s.args.block;
      inv[drop] = (inv[drop] || 0) + s.args.count;
    } else if (s.name === 'place') {
      take('crafting_table', 1);
      table = true;
    } else if (s.name === 'craft') {
      const g = generic(s.args.item);
      const r = RECIPES[g];
      if (r.table) assert.ok(table, `crafting ${g} without a table`);
      const times = Math.ceil(s.args.count / r.yields);
      for (const [ing, n] of Object.entries(r.needs)) take(ing, n * times);
      const name = g === 'planks' ? 'oak_planks' : g;
      inv[name] = (inv[name] || 0) + times * r.yields;
    }
  }
  return inv;
}

test('plan from nothing really produces a stone pickaxe', () => {
  const steps = planFor('stone_pickaxe', {});
  const inv = simulate(steps, {});
  assert.ok(inv.stone_pickaxe >= 1);
  assert.ok(steps.length <= 10, steps.map(describeStep).join(', '));
});

test('plan from nothing collects logs once, in one trip', () => {
  const steps = planFor('stone_pickaxe', {});
  assert.equal(steps.filter((s) => s.name === 'collect' && s.args.block === 'log').length, 1);
  assert.equal(steps[0].name, 'collect');
});

test('plan uses what is already in the inventory', () => {
  const start = { oak_planks: 9, stick: 4, crafting_table: 1 };
  const steps = planFor('wooden_pickaxe', start);
  assert.deepEqual(steps.map((s) => s.name), ['place', 'craft']);
  assert.ok(simulate(steps, start).wooden_pickaxe >= 1);
});

test('plan skips the table when one is nearby, and furnace is reachable too', () => {
  const start = { wooden_pickaxe: 1, oak_planks: 2 };
  const steps = planFor('furnace', start, { tableNearby: true });
  assert.ok(!steps.some((s) => s.name === 'place'));
  assert.ok(simulate(steps, start, true).furnace >= 1);
});

test('generic names collapse variants', () => {
  assert.equal(generic('dark_oak_log'), 'log');
  assert.equal(generic('spruce_planks'), 'planks');
  assert.equal(countOf({ oak_planks: 2, birch_planks: 3 }, 'planks'), 5);
});

const ctx = (over = {}) => ({ inv: {}, tableNearby: false, registry: { blocksByName: { dirt: 1 } }, forbidden: new Set(), ...over });

test('precheck blocks crafting without ingredients, with a lesson', () => {
  const r = precheck({ name: 'craft', args: { item: 'wooden_pickaxe', count: 1 } }, ctx({ inv: { oak_planks: 1 }, tableNearby: true }));
  assert.equal(r.ok, false);
  assert.match(r.reason, /missing ingredients/);
  assert.ok(r.lesson);
});

test('precheck blocks table recipes without a table, and mining without a pickaxe', () => {
  const inv = { oak_planks: 5, stick: 2 };
  assert.equal(precheck({ name: 'craft', args: { item: 'wooden_pickaxe', count: 1 } }, ctx({ inv })).ok, false);
  assert.equal(precheck({ name: 'craft', args: { item: 'wooden_pickaxe', count: 1 } }, ctx({ inv, tableNearby: true })).ok, true);
  assert.equal(precheck({ name: 'collect', args: { block: 'stone', count: 3 } }, ctx()).ok, false);
  assert.equal(precheck({ name: 'collect', args: { block: 'stone', count: 3 } }, ctx({ inv: { wooden_pickaxe: 1 } })).ok, true);
  assert.equal(precheck({ name: 'collect', args: { block: 'oak_log', count: 3 } }, ctx()).ok, true);
});

test('precheck rejects banned repeats and placing what you do not have', () => {
  const a = { name: 'collect', args: { block: 'log', count: 1 } };
  assert.equal(precheck(a, ctx({ forbidden: new Set([actionKey(a)]) })).ok, false);
  assert.equal(precheck({ name: 'place', args: { block: 'crafting_table' } }, ctx()).ok, false);
});

test('postcheck judges by inventory, not by the skill saying ok', () => {
  const stone = { name: 'collect', args: { block: 'stone', count: 4 } };
  assert.equal(postcheck(stone, { inventory: {} }, { inventory: { dirt: 4 } }, { ok: true }, 0).verdict, 'partial');
  assert.equal(postcheck(stone, { inventory: {} }, { inventory: {} }, { ok: true }, 0).verdict, 'no_effect');
  assert.equal(postcheck(stone, { inventory: {} }, { inventory: { cobblestone: 4 } }, { ok: true }, 0).verdict, 'effective');
  assert.equal(postcheck({ name: 'craft', args: { item: 'planks', count: 4 } }, { inventory: { oak_log: 1 } }, { inventory: { oak_planks: 4 } }, { ok: true }, 0).verdict, 'effective');
});

test('stuck detector escalates and resets on progress', () => {
  const d = new StuckDetector();
  const bad = (step) => d.record({ step, key: 'collect:x', verdict: 'no_effect', invChanged: false, pos: { x: 0, y: 64, z: 0 }, milestone: false });
  assert.equal(bad(1), null);
  const s1 = bad(2);
  assert.equal(s1.signal, 'repeat_no_effect');
  assert.equal(s1.recovery, 'forbid_and_hint');
  assert.ok(d.forbidden(3).has('collect:x'));
  assert.equal(bad(3).recovery, 'explore_reflex');
  assert.equal(bad(4).recovery, 'follow_plan');
  assert.equal(d.record({ step: 5, key: 'y', verdict: 'effective', invChanged: true, pos: { x: 9, y: 64, z: 0 }, milestone: true }), null);
});

test('notebook persists lessons, skills and resources across instances', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-'));
  const a = new Notebook(dir);
  assert.equal(a.addLesson('mining needs a pickaxe', 'r1'), true);
  assert.equal(a.addLesson('mining needs a pickaxe', 'r1'), false);
  assert.equal(a.addSkill('log', ['collect(log,3)'], 'r1'), true);
  assert.equal(a.rememberResource('log', { x: 10, y: 64, z: 5 }), true);
  assert.equal(a.rememberResource('log', { x: 12, y: 64, z: 6 }), false);
  a.save();
  const b = new Notebook(dir);
  b.load();
  assert.deepEqual(b.promptLessons(), ['mining needs a pickaxe']);
  assert.deepEqual(b.nearestResource('log', { x: 0, z: 0 }), { x: 10, y: 64, z: 5 });
  b.reset();
  assert.deepEqual(new Notebook(dir).promptLessons(), []);
});

test('precheck vetoes hoarding: collecting a resource the plan no longer needs', () => {
  const inv = { oak_log: 3 };
  const plan = planFor('stone_pickaxe', inv);
  assert.ok(!plan.some((s) => s.name === 'collect' && s.args.block === 'log'), 'plan should not ask for more logs');
  const veto = precheck({ name: 'collect', args: { block: 'oak_log', count: 3 } }, ctx({ inv, plan }));
  assert.equal(veto.ok, false);
  assert.match(veto.reason, /already have enough log/);
  // when the plan does need logs, collecting them is fine
  const empty = planFor('stone_pickaxe', {});
  assert.equal(precheck({ name: 'collect', args: { block: 'log', count: 3 } }, ctx({ inv: {}, plan: empty })).ok, true);
  // the carried-table pickup is not a raw resource and must never be vetoed as redundant
  assert.equal(precheck({ name: 'collect', args: { block: 'crafting_table', count: 1 } }, ctx({ inv, plan, registry: { blocksByName: { crafting_table: 1 } } })).ok, true);
});

test('ablation: without recipe knowledge, craft and tool rules are not applied', () => {
  const r = precheck({ name: 'craft', args: { item: 'wooden_pickaxe', count: 1 } }, ctx({ knowledge: false }));
  assert.equal(r.ok, true);
  assert.equal(precheck({ name: 'collect', args: { block: 'stone', count: 3 } }, ctx({ knowledge: false })).ok, true);
});

test('a short collection is partial, not effective', () => {
  const v = postcheck({ name: 'collect', args: { block: 'log', count: 30 } }, { inventory: {} }, { inventory: { oak_log: 1 } }, { ok: false, error: 'unreachable' }, 3);
  assert.equal(v.verdict, 'partial');
  assert.equal(postcheck({ name: 'collect', args: { block: 'log', count: 3 } }, { inventory: {} }, { inventory: { oak_log: 3 } }, { ok: true }, 3).verdict, 'effective');
});
