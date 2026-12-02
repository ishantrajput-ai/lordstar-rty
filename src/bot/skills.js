// High-level skills the agent can call. Each returns {ok, error?} — deliberately terse, like most
// agent frameworks: the skill reports whether the call finished, NOT what changed.
import { haltPath, timeUp } from './path.js';
import pf from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { build as buildPlan, builtProgress, pickReachableSite } from '../build/builder.js';
import { HOUSE_PLAN, DOOR_PLANKS, emptyStatus } from '../tasks.js';
import { MAX_COLLECT } from '../harness/knowledge.js';

const { goals } = pf;

async function gotoGoal(bot, goal, ms = 30000) {
  if (timeUp(bot)) throw new Error('stopped'); // time is up or the player gave a new instruction: no new walk
  const p = bot.pathfinder.goto(goal);
  p.catch(() => {});
  let timer;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => {
      haltPath(bot);
      rej(new Error('timeout'));
    }, ms);
  });
  try {
    await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
  // mineflayer-pathfinder resolves goto() as a success when it finds NO path at all (an empty path), so "resolved"
  // does not mean "arrived": check the goal for real (seen live: explore "ok" in 0.3 s without moving, from a pit)
  if (goal.isEnd && !goal.isEnd(bot.entity.position.floored())) throw new Error('no_path');
}

function blockIds(bot, name) {
  const n = String(name || '').toLowerCase().trim().replace(/\s+/g, '_');
  const reg = bot.registry;
  if (['log', 'logs', 'wood', 'tree', 'trunk'].includes(n)) {
    return Object.values(reg.blocksByName).filter((b) => b.name.endsWith('_log')).map((b) => b.id);
  }
  const alias = { cobblestone: 'stone', coal: 'coal_ore', iron: 'iron_ore', raw_iron: 'iron_ore' };
  const b = reg.blocksByName[alias[n] || n];
  return b ? [b.id] : [];
}

const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/**
 * Matching blocks that touch open air (reachable without tunnelling), best first. "Best" is how a person picks:
 * near, and at a height you can reach from the ground (the base of a tree, not a log up in the canopy; stone on a
 * slope, not at the bottom of a pit).
 */
function reachableCandidates(bot, ids, n = 4) {
  const exposed = (b) =>
    FACES.some(([x, y, z]) => {
      const n2 = bot.blockAt(b.position.offset(x, y, z));
      return n2 && (n2.name === 'air' || n2.name === 'cave_air');
    });
  const me = bot.entity.position;
  const cost = (b) => {
    const dx = b.position.x + 0.5 - me.x;
    const dz = b.position.z + 0.5 - me.z;
    const dy = b.position.y - Math.floor(me.y);
    return Math.hypot(dx, dz) + 3 * Math.max(0, dy - 2) + 2 * Math.max(0, -dy - 1);
  };
  return bot.findBlocks({ matching: ids, maxDistance: 48, count: Math.max(16, n * 4), useExtraInfo: exposed })
    .map((p) => bot.blockAt(p))
    .filter(Boolean)
    .sort((a, b) => cost(a) - cost(b))
    .slice(0, n);
}

const findReachable = (bot, ids) => reachableCandidates(bot, ids, 1)[0] || null;

const centre = (b) => b.position.offset(0.5, 0.5, 0.5);
const inReach = (bot, b) => bot.entity.position.distanceTo(centre(b)) <= 4.4 && bot.canSeeBlock(b);

/** Get within digging reach of a block without wasting time: skip walking when already close, cap each attempt. */
async function approach(bot, block, budgetMs) {
  if (inReach(bot, block)) return true;
  const t0 = Date.now();
  try {
    await gotoGoal(bot, new goals.GoalLookAtBlock(block.position, bot.world, { reach: 4 }), Math.min(6000, budgetMs));
    return true;
  } catch (e) {
    // still searching after 6 s: the block is walled in (leaves, a cliff); a person picks another one
    if (e.message === 'timeout') return close(bot, block);
  }
  const left = budgetMs - (Date.now() - t0);
  if (left > 2000) {
    await gotoGoal(bot, new goals.GoalNear(block.position.x, block.position.y, block.position.z, 3), Math.min(6000, left)).catch(() => {});
  }
  // Close enough to dig is what counts: the server checks distance, not line of sight (requiring sight left stone
  // "never reachable" and the pathfinder tunnelled the bot into a pit). A block that still fails to dig is
  // blacklisted for the rest of the trip by collect().
  return close(bot, block);
}
const close = (bot, block) => bot.entity.position.distanceTo(centre(block)) <= 4.6;

async function collect(bot, { block, count = 1 }) {
  const ids = blockIds(bot, block);
  if (!ids.length) return { ok: false, error: 'unknown_item' };
  const times = Math.max(1, Math.min(Number(count) || 1, MAX_COLLECT)); // one trip for a whole build's wood
  let done = 0;
  const drops = [];
  let digFailures = 0;
  // The bag decides, not the swings: success means the wanted item really arrived.
  const finish = async (r) => {
    for (const at of drops.splice(0)) await pickUpDrops(bot, at); // never leave chopped wood on the ground
    if (r.ok && held() - start <= 0) return { ok: false, error: 'nothing_collected' };
    return r;
  };
  const trace = process.env.LORDSTAR_TRACE ? (...m) => console.error('[collect]', ...m) : () => {};
  // Count what lands in the bag, not what was swung at: a log whose drop stays up in the leaves is not wood in hand.
  const DROPS = { stone: 'cobblestone', coal_ore: 'coal', iron_ore: 'raw_iron' };
  const wanted = new Set(ids.map((id) => bot.registry.blocks[id]?.name).flatMap((n) => [n, DROPS[n]]).filter(Boolean));
  const held = () => bot.inventory.items().filter((i) => wanted.has(i.name)).reduce((a, i) => a + i.count, 0);
  const start = held();
  let extra = 0;
  const bad = new Set(); // blocks we could not walk to: never try the same one twice in a trip
  for (let i = 0; i < times + 12; i++) {
    if (timeUp(bot)) break; // the clock stopped: no more digging
    if (done >= times + extra) {
      for (const at of drops.splice(0)) await pickUpDrops(bot, at);
      const short = times - (held() - start);
      if (short <= 0 || extra >= 4) break;
      extra += short; // drops stuck up in the leaves: chop a few more instead of coming back later
      trace(`short by ${short}: chopping ${short} more`);
    }
    const tFind = Date.now();
    const candidates = reachableCandidates(bot, ids, 4 + bad.size).filter((c) => !bad.has(String(c.position))).slice(0, 4);
    const tWalk = Date.now();
    if (!candidates.length) return finish(done ? { ok: true } : { ok: false, error: 'no_block_nearby' });
    // One unreachable tree must not sink the whole action: try the next-nearest ones, within a time budget.
    const started = Date.now();
    let target = null;
    for (const c of candidates) {
      if (Date.now() - started > 30000 || timeUp(bot)) break;
      if (await approach(bot, c, 14000)) {
        target = c;
        break;
      }
      bad.add(String(c.position));
    }
    if (!target) {
      if (done) return finish({ ok: true });
      if (timeUp(bot)) return finish({ ok: false, error: 'deadline' }); // stopped on purpose, not boxed in
      await unstick(bot); // boxed in? shake loose so the next attempt can path again
      return { ok: false, error: 'unreachable' };
    }
    const fresh = bot.blockAt(target.position);
    if (!fresh || !ids.includes(fresh.type)) continue;
    const tool = bot.pathfinder.bestHarvestTool?.(fresh);
    if (tool) await bot.equip(tool, 'hand').catch(() => {});
    // Mining while the feet are off the ground takes 5x longer, and mineflayer fixes the dig time when the swing
    // starts (seen live: 8 s instead of 1.5 s for a log, right after a jump). Land first: a person does too.
    for (let w = 0; w < 12 && !bot.entity.onGround; w++) await sleep(50);
    if (timeUp(bot)) break;
    const tDig = Date.now();
    try {
      await bot.dig(fresh);
      trace(`#${done + 1} find ${tWalk - tFind}ms walk ${tDig - tWalk}ms dig ${Date.now() - tDig}ms (${tool?.name || 'hand'}, dy ${fresh.position.y - Math.floor(bot.entity.position.y)})`);
    } catch {
      // one bad block (out of sight, changed under us) must not end the trip, and is never tried again this trip
      bad.add(String(target.position));
      if (++digFailures > 3) return finish(done ? { ok: true } : { ok: false, error: 'unreachable' });
      continue;
    }
    done++;
    drops.push(target.position.offset(0.5, 0.5, 0.5));
    // chop the whole trunk first, then pick everything up in one go (drops fall to the foot of the tree)
    const next = done < times + extra ? reachableCandidates(bot, ids, 1)[0] : null;
    if (!next || !inReach(bot, next)) {
      const tPick = Date.now();
      for (const at of drops.splice(0)) await pickUpDrops(bot, at);
      trace(`pickup ${Date.now() - tPick}ms`);
    }
  }
  return finish({ ok: true });
}

/**
 * Walk onto the items a dig dropped. A log broken high up falls to the ground and a block mined on a slope can
 * roll away, so "step onto where the block was" misses drops; follow the actual item entities instead (bounded).
 * Drops resting up in the leaves are left there, as a player would: climbing for one log costs more than it gives.
 */
async function pickUpDrops(bot, around, budgetMs = 2500) {
  const t0 = Date.now();
  await sleep(200); // the drop entity spawns a moment after the block breaks
  const tried = new Set();
  while (Date.now() - t0 < budgetMs && !bot.lordstarStop && !bot.lordstarInterrupt) {
    const feet = bot.entity.position.y;
    const drops = Object.values(bot.entities)
      .filter((e) => e.name === 'item' && e.position && e.position.distanceTo(around) < 6 && !tried.has(e.id))
      .filter((e) => e.position.y - feet < 1.6 && feet - e.position.y < 4.5) // not up in the leaves; downhill is fine
      .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
    if (!drops.length) return;
    const d = drops[0];
    if (d.position.distanceTo(bot.entity.position) < 1) {
      await sleep(120); // inside pickup range: the server is handing it over
      continue;
    }
    tried.add(d.id); // one walk per drop: if it could not be reached, do not keep trying
    const p = d.position.floored();
    await gotoGoal(bot, new goals.GoalBlock(p.x, p.y, p.z), Math.max(400, Math.min(1500, budgetMs - (Date.now() - t0)))).catch(() => {});
    await sleep(80);
  }
}

function normalizeItemName(bot, item) {
  const n = String(item || '').toLowerCase().trim().replace(/\s+/g, '_');
  if (n === 'planks' || n === 'plank' || n === 'wood_planks') {
    const log = bot.inventory.items().find((i) => i.name.endsWith('_log'));
    return log ? log.name.replace('_log', '_planks') : 'oak_planks';
  }
  if (n === 'table' || n === 'workbench') return 'crafting_table';
  if (n === 'sticks') return 'stick';
  if (n === 'axe' || n === 'wood_axe') return 'wooden_axe';
  if (n === 'door' || n === 'doors' || n === 'wooden_door' || (n.endsWith('_door') && n !== 'iron_door' && !n.includes('trap'))) {
    // a door takes 6 planks of ONE wood: the species asked for if there is enough of it, else the biggest pile
    const piles = new Map();
    for (const i of bot.inventory.items()) if (i.name.endsWith('_planks')) piles.set(i.name, (piles.get(i.name) || 0) + i.count);
    const asked = n.endsWith('_door') && n !== 'wooden_door' ? n.replace(/_door$/, '_planks') : null;
    if (asked && (piles.get(asked) || 0) >= DOOR_PLANKS) return n;
    const best = [...piles].sort((a, b) => b[1] - a[1])[0];
    return best ? best[0].replace(/_planks$/, '_door') : 'oak_door';
  }
  return n;
}

async function craft(bot, { item, count = 1, single = false }) {
  const said = String(item || '').toLowerCase().trim().replace(/\s+/g, '_');
  if (!single && (said === 'planks' || said === 'plank' || said === 'wood_planks' || said.endsWith('_planks'))) {
    const logsOfSpecies = said.endsWith('_planks') && bot.inventory.items().some((i) => i.name === said.replace(/_planks$/, '_log'));
    const otherLogs = bot.inventory.items().some((i) => i.name.endsWith('_log') && i.name !== said.replace(/_planks$/, '_log'));
    // a generic request, or a species we do not hold enough of while other wood is in the bag: use all the wood
    if (!logsOfSpecies || otherLogs) {
      const before = bot.inventory.items().filter((i) => i.name.endsWith('_planks')).reduce((a, i) => a + i.count, 0);
      return craftPlanksTo(bot, before + Math.max(1, Number(count) || 1));
    }
  }
  const name = normalizeItemName(bot, item);
  const data = bot.registry.itemsByName[name];
  if (!data) return { ok: false, error: 'unknown_item' };

  // Crafting clicks inventory slots; do it standing still, after item pickups have settled.
  haltPath(bot);
  await new Promise((r) => setTimeout(r, 700));

  let table = null;
  let recipes = bot.recipesFor(data.id, null, 1, null);
  if (!recipes.length) {
    const tableId = bot.registry.blocksByName.crafting_table.id;
    table = bot.findBlock({ matching: tableId, maxDistance: 32 });
    if (table) {
      const reach = () => bot.entity.position.distanceTo(table.position.offset(0.5, 0.5, 0.5));
      if (reach() > 3.5) {
        try {
          await gotoGoal(bot, new goals.GoalNear(table.position.x, table.position.y, table.position.z, 2), 20000);
        } catch {
          if (reach() > 4.5) return { ok: false, error: 'unreachable' };
        }
      }
      recipes = bot.recipesFor(data.id, null, 1, table);
    }
  }
  // Every recipe wants ONE kind of planks (3 oak, not 2 oak + 1 birch): when the bag holds enough planks but split
  // across woods, turn a log of the right wood into planks first, as a player would (seen live: an axe failed on
  // 2 oak + 2 birch planks, and 29 logs were then chopped by hand).
  if (!recipes.length && (await topUpPlanks(bot, data, table))) recipes = bot.recipesFor(data.id, null, 1, table);
  if (!recipes.length) {
    const exists = bot.recipesAll(data.id, null, true).length > 0;
    if (!exists) return { ok: false, error: 'unknown_item' };
    return { ok: false, error: table || bot.recipesAll(data.id, null, false).length ? 'missing_ingredients' : 'no_crafting_table' };
  }
  const recipe = bestFit(bot, recipes);
  const per = recipe.result?.count || 1;
  const wanted = Math.max(1, Math.min(Math.ceil((Number(count) || 1) / per), 32));
  // Never ask for more crafts than the ingredients cover: if the materials run out half way, the leftovers stay in
  // the crafting grid and the next click crafts whatever they make (one plank left = a button).
  const times = Math.min(wanted, maxCrafts(bot, recipe));
  if (times < 1) return { ok: false, error: 'missing_ingredients' };
  // One craft per call: asked for N at once, mineflayer moves the whole ingredient stack into the crafting grid,
  // crafts once and then reports the ingredient missing (seen live: 13 calls of 4 planks each, 110 s lost).
  const countId = (id) => bot.inventory.items().filter((i) => i.type === id).reduce((a, i) => a + i.count, 0);
  const before = new Map();
  for (const i of bot.inventory.items()) before.set(i.type, (before.get(i.type) || 0) + i.count);
  const used = new Map();
  let made = 0;
  for (let i = 0; i < times; i++) {
    if (timeUp(bot)) break; // the clock stopped
    if (!table) await cleanGrid(bot); // anything left in the 2x2 grid would be crafted into something else
    const fresh = bestFit(bot, bot.recipesFor(data.id, null, 1, table));
    if (!fresh) break;
    try {
      await bot.craft(fresh, 1, table || undefined);
      made++;
      for (const d of fresh.delta || []) if (d.count < 0) used.set(d.id, (used.get(d.id) || 0) - d.count);
    } catch {
      break;
    }
    await sleep(90); // let the server's slot updates land before the next click is planned from them
  }
  if (made === 0) return { ok: false, error: 'missing_ingredients' };
  // what the inventory must hold now: ingredients down by exactly what was used, the result up by what was made
  const expected = new Map([...used].map(([id, n]) => [id, (before.get(id) || 0) - n]));
  expected.set(data.id, (before.get(data.id) || 0) + per * made);
  // the inventory never confirmed the craft: say so instead of reporting success on mineflayer's word
  if (!(await settleIngredients(bot, expected, countId))) return { ok: false, error: 'inventory_not_confirmed' };
  return made < wanted ? { ok: false, error: 'missing_ingredients' } : { ok: true };
}

/**
 * After crafting, mineflayer's own copy of the inventory can briefly be missing the leftover ingredients it put
 * back (seen live: 6 planks -> 2 sticks showed 0 planks for seconds, so the plan chopped a log it did not need).
 * Wait until every ingredient is back to what the recipe left; if it is still short, close the inventory screen,
 * which makes the server hand back anything left in the crafting grid and resend the slots.
 */
async function settleIngredients(bot, expected, countId, ms = 2500) {
  const t0 = Date.now();
  let closed = false;
  while (Date.now() - t0 < ms) {
    if ([...expected].every(([id, n]) => countId(id) >= n)) return true;
    if (!closed && Date.now() - t0 > 700 && !bot.currentWindow) {
      closed = true;
      try {
        bot.closeWindow(bot.inventory);
        bot.inventory.selectedItem = null; // the server puts the carried stack back into the inventory on close
      } catch {
        /* nothing open */
      }
    }
    await sleep(100);
  }
  console.error('[craft] inventory still short after crafting:', JSON.stringify([...expected].map(([id, n]) => [bot.registry.items[id]?.name, countId(id), n])));
  return false;
}

/** Empty the cursor and the 2x2 crafting grid back into the inventory (both must be empty before a craft). */
async function cleanGrid(bot) {
  const inv = bot.inventory;
  try {
    if (inv.selectedItem) await bot.putSelectedItemRange(inv.inventoryStart, inv.inventoryEnd, inv, null);
    for (let slot = 1; slot <= 4; slot++) if (inv.slots[slot]) await bot.putAway(slot);
  } catch {
    /* best effort: the craft itself reports what happened */
  }
}

/**
 * Of the recipe variants we can afford (one per kind of wood), take the one that fits best: the one leaving the least
 * of its ingredients behind. A small pile gets used up and the big piles stay whole for the recipes that need 3 or 6
 * planks of one wood (an axe, a door).
 */
function bestFit(bot, recipes) {
  if (!recipes?.length) return null;
  const have = (id) => bot.inventory.items().filter((i) => i.type === id).reduce((a, i) => a + i.count, 0);
  const leftover = (r) => (r.delta || []).filter((d) => d.count < 0).reduce((a, d) => a + have(d.id) + d.count, 0);
  return [...recipes].sort((a, b) => leftover(a) - leftover(b))[0];
}

/**
 * The bag has planks, but no single wood covers the recipe: craft the missing planks from a log of the wood that
 * needs the fewest logs. Returns true when planks were made (the caller then looks for the recipe again).
 */
async function topUpPlanks(bot, data, table) {
  const count = (pred) => bot.inventory.items().filter(pred).reduce((a, i) => a + i.count, 0);
  let best = null;
  for (const r of bot.recipesAll(data.id, null, table || null)) {
    const need = new Map();
    for (const d of r.delta || []) if (d.count < 0) need.set(d.id, (need.get(d.id) || 0) - d.count);
    let logs = 0;
    const make = [];
    let ok = true;
    for (const [id, n] of need) {
      const short = n - count((i) => i.type === id);
      if (short <= 0) continue;
      const name = bot.registry.items[id]?.name || '';
      const log = name.replace(/_planks$/, '_log');
      if (!name.endsWith('_planks') || count((i) => i.name === log) < Math.ceil(short / 4)) {
        ok = false;
        break;
      }
      logs += Math.ceil(short / 4);
      make.push([name, short]);
    }
    if (ok && make.length && (!best || logs < best.logs)) best = { logs, make };
  }
  if (!best) return false;
  for (const [name, short] of best.make) await craft(bot, { item: name, count: short, single: true });
  return true;
}

/** How many times a recipe can run with what the inventory holds right now. */
function maxCrafts(bot, recipe) {
  const need = new Map();
  for (const d of recipe.delta || []) if (d.count < 0) need.set(d.id, (need.get(d.id) || 0) - d.count);
  let max = Infinity;
  for (const [id, n] of need) {
    const have = bot.inventory.items().filter((i) => i.type === id).reduce((a, i) => a + i.count, 0);
    max = Math.min(max, Math.floor(have / n));
  }
  return max === Infinity ? 0 : max;
}

/**
 * Planks from mixed wood: one craft per species, SMALLEST pile first, until the count is reached (any planks work
 * in every recipe the agent uses). Smallest first leaves the biggest pile of logs whole, so the logs a build keeps
 * for its pillars are all one wood.
 */
async function craftPlanksTo(bot, totalWanted) {
  const have = () => bot.inventory.items().filter((i) => i.name.endsWith('_planks')).reduce((a, i) => a + i.count, 0);
  let left = totalWanted - have();
  const species = bot.inventory.items().filter((i) => i.name.endsWith('_log'))
    .reduce((m, i) => m.set(i.name, (m.get(i.name) || 0) + i.count), new Map());
  if (!species.size) return { ok: false, error: 'missing_ingredients' };
  for (const [log] of [...species].sort((a, b) => a[1] - b[1])) {
    if (left <= 0) break;
    await craft(bot, { item: log.replace(/_log$/, '_planks'), count: left, single: true });
    left = totalWanted - have();
  }
  return left <= 0 ? { ok: true } : { ok: false, error: 'missing_ingredients' };
}

async function place(bot, { block }) {
  if (timeUp(bot)) return { ok: false, error: 'deadline' };
  const name = String(block || '').toLowerCase().trim().replace(/\s+/g, '_');
  const item = bot.inventory.items().find((i) => i.name === name);
  if (!item) return { ok: false, error: 'not_in_inventory' };
  await bot.equip(item, 'hand');
  const base = bot.entity.position.floored();
  const ring = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];
  for (const dy of [0, 1, -1]) {
    for (const [dx, dz] of ring) {
      const ground = bot.blockAt(base.offset(dx, dy - 1, dz));
      const spot = bot.blockAt(base.offset(dx, dy, dz));
      // grass, flowers and air are all replaceable; liquids are not
      const free = (b) => b && b.boundingBox === 'empty' && !['water', 'lava'].includes(b.name);
      if (ground && ground.boundingBox === 'block' && free(spot)) {
        try {
          await bot.placeBlock(ground, new Vec3(0, 1, 0));
          return { ok: true };
        } catch {
          /* try the next candidate */
        }
      }
    }
  }
  // Boxed in (a pit, a narrow tunnel): a player digs a cell of the wall at foot level and puts the block there.
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (timeUp(bot)) break;
    const spot = bot.blockAt(base.offset(dx, 0, dz));
    const ground = bot.blockAt(base.offset(dx, -1, dz));
    const diggable = spot && spot.boundingBox === 'block' && !/_log$|_planks$|crafting_table|furnace|chest|bedrock/.test(spot.name) && bot.canDigBlock?.(spot);
    if (!diggable || !ground || ground.boundingBox !== 'block') continue;
    const tool = bot.pathfinder.bestHarvestTool?.(spot);
    if (tool) await bot.equip(tool, 'hand').catch(() => {});
    try {
      await bot.dig(spot, true);
      const fresh = bot.inventory.items().find((i) => i.name === name);
      if (!fresh) return { ok: false, error: 'not_in_inventory' };
      await bot.equip(fresh, 'hand');
      await bot.placeBlock(ground, new Vec3(0, 1, 0));
      return { ok: true };
    } catch {
      /* try the next side */
    }
  }
  return { ok: false, error: 'no_space' };
}

const DIRS = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Last-resort movement that does NOT use the pathfinder: when the pathfinder says "unreachable" for everything
 * (boxed in by trees/leaves), a recovery that depends on it cannot work. Turn randomly, clear leaves in front,
 * and push forward while jumping.
 */
async function unstick(bot) {
  haltPath(bot);
  for (let i = 0; i < 3; i++) {
    await bot.look(Math.random() * Math.PI * 2, 0, true);
    const ahead = bot.blockAtCursor(4);
    if (ahead && /leaves/.test(ahead.name)) await bot.dig(ahead).catch(() => {});
    bot.setControlState('forward', true);
    bot.setControlState('sprint', true);
    bot.setControlState('jump', true);
    await sleep(1400);
    for (const c of ['forward', 'sprint', 'jump']) bot.setControlState(c, false);
  }
}

async function explore(bot, { direction }) {
  const d = DIRS[String(direction || '').toLowerCase()] || DIRS.north;
  // try a few distances/offsets before giving up: a single blocked target should not defeat the whole skill
  for (const [dist, jitter] of [[20, 0], [12, 6], [28, -8]]) {
    if (timeUp(bot)) return { ok: false, error: 'deadline' };
    const p = bot.entity.position;
    const x = p.x + d[0] * dist + (d[0] === 0 ? jitter : 0);
    const z = p.z + d[1] * dist + (d[1] === 0 ? jitter : 0);
    try {
      await gotoGoal(bot, new goals.GoalNearXZ(x, z, 4), 20000);
      return { ok: true };
    } catch {
      /* try the next target */
    }
  }
  if (timeUp(bot)) return { ok: false, error: 'deadline' };
  await unstick(bot);
  return { ok: false, error: 'unreachable' };
}

/** Internal (not offered to the model): travel to a remembered location. */
async function goto(bot, { x, y, z }) {
  try {
    await gotoGoal(bot, new goals.GoalNear(x, y, z, 3), 40000);
  } catch {
    return { ok: false, error: 'unreachable' };
  }
  return { ok: true };
}

/** True if a block of this kind is currently reachable (touches open air) within 48 blocks. */
export function hasReachable(bot, name) {
  const ids = blockIds(bot, name);
  return ids.length > 0 && !!findReachable(bot, ids);
}

/**
 * build(house): picks a flat site the first time (and remembers it on the bot, so a later call continues the
 * same house), walks inside the footprint and places the blocks one by one, reading every block back; with a door
 * in the bag it hangs the door last, from outside.
 */
/** The structure this run is building now: the house by default, or what the player asked for later (a castle). */
export function currentBlueprint(bot) {
  return bot.lordstarBlueprint?.plan ?? HOUSE_PLAN;
}

async function build(bot, { item = 'house' } = {}) {
  if (!/house|hut|home|shelter|cottage|castle|fort|tower|structure|building/.test(String(item).toLowerCase())) return { ok: false, error: 'unknown_item' };
  if (timeUp(bot)) return { ok: false, error: 'deadline' };
  const hasWood = bot.inventory.items().some((i) => i.name.endsWith('_planks') || i.name.endsWith('_log'));
  const hasDoor = bot.inventory.items().some((i) => i.name.endsWith('_door'));
  if (!hasWood && !(hasDoor && bot.lordstarHouse)) return { ok: false, error: 'missing_ingredients' };
  const blueprint = currentBlueprint(bot);
  // the player changed what to build: the new structure gets its own site (the old one stays as it is)
  if (bot.lordstarHouse && bot.lordstarHouse.plan !== blueprint) bot.lordstarHouse = null;
  if (!bot.lordstarHouse) {
    const origin = pickReachableSite(bot, blueprint);
    if (!origin) return { ok: false, error: 'no_space' };
    bot.lordstarHouse = { plan: blueprint, origin };
  }
  const { plan, origin } = bot.lordstarHouse;
  const r = await buildPlan(bot, plan, origin, { deadline: bot.lordstarDeadline ?? Infinity });
  // Nothing built and the site cannot be reached: forget it, so the next call picks a site near where the bot is.
  // Only when the world was really read (an unloaded chunk is "unknown", not "nothing built").
  if (!r.ok && r.placed === 0 && !r.unknown && r.error === 'unreachable') bot.lordstarHouse = null;
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}

/**
 * What really stands of the house right now, read from the world. For the house task with no site picked yet it
 * is the empty house (everything still to place); for other tasks null.
 */
export function houseStatus(bot) {
  const building = bot.lordstarTask === 'house' || Boolean(bot.lordstarBlueprint);
  if (!building) return null;
  if (!bot.lordstarHouse || bot.lordstarHouse.plan !== currentBlueprint(bot)) return emptyStatus(currentBlueprint(bot));
  const { plan, origin } = bot.lordstarHouse;
  const p = builtProgress(bot, plan, origin);
  if (!p) return bot.lordstarHouseLast ?? emptyStatus(plan); // the site is in an unloaded chunk: last known state
  const walls = p.walls === 1;
  const roof = walls && p.roof === 1;
  const status = {
    structure: plan.kind ?? 'house',
    placed: p.placed,
    total: p.total,
    frameLeft: p.frameLeft,
    plankLeft: p.plankLeft,
    doorLeft: p.doorLeft,
    foundation: p.foundation,
    walls,
    roof,
    door: p.complete, // the whole blueprint: exact materials, a whole door, open windows
    origin,
  };
  bot.lordstarHouseLast = status;
  return status;
}

export const SKILLS = { collect, craft, place, explore, goto, build };

/** Runs a skill and never throws. */
export async function runSkill(bot, name, args = {}) {
  const fn = SKILLS[name];
  if (!fn) return { ok: false, error: 'unknown_action' };
  try {
    return await fn(bot, args);
  } catch (e) {
    return { ok: false, error: `exception: ${String(e.message).slice(0, 80)}` };
  }
}
