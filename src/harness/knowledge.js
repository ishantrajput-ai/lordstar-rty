// Recipe knowledge + a dependency planner. This is the harness's "textbook": it turns a goal item and the
// current inventory into the exact ordered steps and the exact missing materials.
// Generic names: "log" = any *_log, "planks" = any *_planks.
import { EMPTY_HOUSE } from '../tasks.js';

export const MAX_COLLECT = 32; // one trip gathers a whole build's wood
export const AXES = ['wooden_axe', 'stone_axe', 'iron_axe'];
/** Chopping by hand takes 3 s a log, with a wooden axe 1.5 s: below this many logs the axe costs more than it saves. */
export const AXE_WORTH_LOGS = 10;

export const RECIPES = {
  planks: { yields: 4, needs: { log: 1 } },
  stick: { yields: 4, needs: { planks: 2 } },
  crafting_table: { yields: 1, needs: { planks: 4 } },
  door: { yields: 3, needs: { planks: 6 }, table: true }, // the 6 planks must be ONE wood species
  wooden_axe: { yields: 1, needs: { planks: 3, stick: 2 }, table: true },
  wooden_pickaxe: { yields: 1, needs: { planks: 3, stick: 2 }, table: true },
  stone_pickaxe: { yields: 1, needs: { cobblestone: 3, stick: 2 }, table: true },
  furnace: { yields: 1, needs: { cobblestone: 8 }, table: true },
};

const ANY_PICKAXE = ['wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe'];
export const RAW = {
  log: { block: 'log' },
  cobblestone: { block: 'stone', tools: ANY_PICKAXE },
  coal: { block: 'coal_ore', tools: ANY_PICKAXE },
  raw_iron: { block: 'iron_ore', tools: ['stone_pickaxe', 'iron_pickaxe'] },
};

/** Maps any item/block name an agent might say to our generic item name. */
export function generic(name) {
  const n = String(name || '').toLowerCase().trim().replace(/\s+/g, '_');
  if (n === 'logs' || n === 'wood' || n === 'tree' || n.endsWith('_log')) return 'log';
  if (n === 'plank' || n === 'wood_planks' || n.endsWith('_planks')) return 'planks';
  if (n === 'sticks') return 'stick';
  if (n === 'table' || n === 'workbench') return 'crafting_table';
  if (n === 'door' || n === 'doors' || (n.endsWith('_door') && !n.includes('trap') && n !== 'iron_door')) return 'door';
  if (n === 'axe' || n === 'wood_axe') return 'wooden_axe';
  if (n === 'stone' || n === 'cobble') return 'cobblestone';
  if (n === 'coal_ore') return 'coal';
  if (n === 'iron_ore' || n === 'iron') return 'raw_iron';
  return n;
}

export function countOf(inv, item) {
  const g = generic(item);
  let total = 0;
  for (const [name, n] of Object.entries(inv)) if (generic(name) === g) total += n;
  return total;
}

export function hasAnyTool(inv, tools) {
  return tools.some((t) => (inv[t] || 0) > 0);
}

export function toolFor(name) {
  return RAW[generic(name)]?.tools || null;
}

export function recipeText(item) {
  const r = RECIPES[generic(item)];
  if (!r) return null;
  const parts = Object.entries(r.needs).map(([k, v]) => `${v} ${k}`).join(' + ');
  return `${generic(item)} = ${parts}${r.table ? ' (at a crafting table)' : ''}`;
}

/**
 * Ordered steps to obtain `target` from `inventory`.
 * @returns {{name:string,args:object,why:string}[]}
 */
export function planFor(target, inventory, { tableNearby = false, house = null } = {}) {
  const v = {};
  for (const [k, n] of Object.entries(inventory)) v[k] = n;
  const steps = [];
  let table = tableNearby;

  const have = (item) => countOf(v, item);
  const add = (item, n) => {
    v[item] = (v[item] || 0) + n;
  };
  const take = (item, n) => {
    const g = generic(item);
    let left = n;
    for (const key of Object.keys(v)) {
      if (generic(key) !== g || left <= 0) continue;
      const used = Math.min(v[key], left);
      v[key] -= used;
      left -= used;
    }
  };

  function ensureTable() {
    if (table) return;
    if (have('crafting_table') < 1) ensure('crafting_table', 1);
    steps.push({ name: 'place', args: { block: 'crafting_table' }, why: 'a crafting table must be nearby' });
    take('crafting_table', 1);
    table = true;
  }

  function ensure(item, qty) {
    const g = generic(item);
    const h = have(g);
    if (h >= qty) return;
    const need = qty - h;
    const raw = RAW[g];
    if (raw) {
      if (raw.tools && !hasAnyTool(v, raw.tools)) ensure(raw.tools[0], 1); // a tool is needed, not consumed
      steps.push({ name: 'collect', args: { block: raw.block, count: need }, why: `need ${need} more ${g}` });
      add(g, need);
      return;
    }
    const r = RECIPES[g];
    if (!r) return;
    const crafts = Math.ceil(need / r.yields);
    for (const [ing, n] of Object.entries(r.needs)) {
      ensure(ing, n * crafts);
      take(ing, n * crafts); // reserve so sibling ingredients cannot double-count it
    }
    if (r.table) ensureTable();
    steps.push({ name: 'craft', args: { item: g, count: crafts * r.yields }, why: `need ${need} more ${g}` });
    add(g, crafts * r.yields);
  }

  if (target === 'house') {
    // what still has to stand in the world (read from the world each step; nothing yet = EMPTY_HOUSE)
    const h = house || EMPTY_HOUSE;
    const doorNeeded = h.doorLeft > 0 && have('door') < 1;
    const what = h.structure ?? 'house';
    const build = { name: 'build', args: { item: what }, why: `${h.total - h.placed} of ${h.total} ${what} blocks still to place` };
    if (!h.frameLeft && !h.plankLeft) return h.doorLeft > 0 ? [...(doorNeeded ? craftDoor() : []), build] : [];
    // Phase 1, one visit to the crafting table: the door first (it needs 6 planks of ONE wood, so it gets the
    // first planks), then a wooden axe when a big chopping job is ahead: an expert makes the axe before chopping
    // 20+ logs, because every log then takes half the time.
    const logsAhead = Math.max(0, h.frameLeft + Math.ceil(h.plankLeft / 4) - have('log') - Math.floor(have('planks') / 4));
    if (doorNeeded) ensure('door', 1);
    if (!hasAnyTool(v, AXES) && logsAhead >= AXE_WORTH_LOGS) ensure('wooden_axe', 1);
    // one log stays in the bag: if the planks come out split across two woods, it tops up the one a recipe needs
    if (steps.length && have('log') < 1) ensure('log', 1);
    const tools = mergeSteps(steps.splice(0));
    // Phase 2, one trip: planks for walls and roof, then logs kept whole for the corner pillars.
    if (h.plankLeft) {
      ensure('planks', h.plankLeft);
      take('planks', h.plankLeft);
    }
    if (h.frameLeft) {
      ensure('log', h.frameLeft);
      take('log', h.frameLeft);
    }
    return [...tools, ...mergeSteps(steps), build];
  }
  ensure(target, 1);
  return mergeSteps(steps);

  function craftDoor() {
    ensure('door', 1);
    return mergeSteps(steps.splice(0));
  }
}

/** Collect the same resource in one trip; craft the same item in one go (all raw gathering is safe to hoist). */
function mergeSteps(steps) {
  const out = [];
  for (const s of steps) {
    const mergeable = s.name === 'collect' || (s.name === 'craft' && s.args.item === 'planks');
    const prev = mergeable
      ? out.find((o) => o.name === s.name && (s.name === 'collect' ? o.args.block === s.args.block : o.args.item === s.args.item))
      : null;
    if (prev) prev.args.count += s.args.count;
    else out.push({ ...s, args: { ...s.args } });
  }
  return out;
}

/**
 * Predict the inventory after a step succeeds, from the recipes (used to think one move ahead while the body is
 * busy). Returns null when the step cannot be predicted or would not succeed from this inventory.
 * @returns {null | {inv:object, tableNearby:boolean, house:object|null}}
 */
export function simulate(step, inventory, { tableNearby = false, house = null } = {}) {
  const inv = { ...inventory };
  const a = step.args || {};
  // predicted items get the concrete names the game would use (oak_log, birch_planks...) so prompts stay natural
  const concrete = (g) => {
    const keys = Object.keys(inv);
    const plankKey = () => keys.find((k) => k.endsWith('_planks')) || (keys.find((k) => k.endsWith('_log')) || 'oak_log').replace(/_log$/, '_planks');
    if (g === 'log') return keys.find((k) => k.endsWith('_log')) || 'oak_log';
    if (g === 'planks') return plankKey();
    if (g === 'door') return plankKey().replace(/_planks$/, '_door');
    return g;
  };
  const take = (item, n) => {
    const g = generic(item);
    let left = n;
    for (const key of Object.keys(inv)) {
      if (generic(key) !== g || left <= 0) continue;
      const used = Math.min(inv[key], left);
      inv[key] -= used;
      left -= used;
      if (!inv[key]) delete inv[key];
    }
    return left === 0;
  };
  if (step.name === 'collect') {
    const g = generic(a.block);
    if (!RAW[g]) return null;
    const key = concrete(g);
    inv[key] = (inv[key] || 0) + Math.max(1, Math.min(MAX_COLLECT, Number(a.count) || 1));
    return { inv, tableNearby, house };
  }
  if (step.name === 'craft') {
    const g = generic(a.item);
    const r = RECIPES[g];
    if (!r || (r.table && !tableNearby)) return null;
    const times = Math.max(1, Math.ceil((Number(a.count) || 1) / r.yields));
    const key = concrete(g); // decide the species before the logs are used up
    for (const [ing, n] of Object.entries(r.needs)) if (!take(ing, n * times)) return null;
    inv[key] = (inv[key] || 0) + times * r.yields;
    return { inv, tableNearby, house };
  }
  if (step.name === 'place' && generic(a.block) === 'crafting_table') {
    if (!take('crafting_table', 1)) return null;
    return { inv, tableNearby: true, house };
  }
  if (step.name === 'build' && generic(a.item) !== 'door') {
    const h = house || EMPTY_HOUSE;
    const logs = Math.min(countOf(inv, 'log'), h.frameLeft);
    if (!take('log', logs) || !take('planks', h.frameLeft - logs + h.plankLeft)) return null;
    const hung = h.doorLeft > 0 && take('door', 1);
    const doorLeft = hung ? 0 : h.doorLeft;
    return { inv, tableNearby, house: { ...h, placed: h.total - doorLeft, frameLeft: 0, plankLeft: 0, doorLeft, foundation: true, walls: true, roof: true, door: doorLeft === 0 } };
  }
  return null;
}

export function describeStep(s) {
  const a = s.args;
  if (s.name === 'build') return `build(${a.item})`;
  return s.name === 'collect' ? `collect(${a.block}, ${a.count})` : s.name === 'craft' ? `craft(${a.item}, ${a.count})` : s.name === 'place' ? `place(${a.block})` : `${s.name}(${a.direction || ''})`;
}
