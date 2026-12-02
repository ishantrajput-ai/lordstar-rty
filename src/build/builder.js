// Builds a blueprint in the real world, one verified block at a time.
// The bot walks to the middle of the footprint and places every block from there (a 5x5 house is fully in reach),
// each one against a block that already exists. After every placement the world is read back: a block only
// counts if it is really there. The door is hung last, from outside, and the bot steps back to look at the house.
import { haltPath, timeUp, unstick } from '../bot/path.js';
import pf from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { assignMaterials, placeAt, progress, supportFaces } from './blueprint.js';

const { goals } = pf;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isSolid = (b) => !!b && b.boundingBox === 'block' && !/leaves/.test(b.name);
const isFree = (b) => !!b && b.boundingBox === 'empty' && !['water', 'lava'].includes(b.name);
export const isPlanks = (b) => !!b && b.name.endsWith('_planks');
export const isWood = (b) => !!b && (b.name.endsWith('_planks') || b.name.endsWith('_log'));
export const isDoor = (b) => !!b && b.name.endsWith('_door') && !b.name.includes('trap');
/** Blocks a placement simply replaces; anything else in the way (a flower, a sapling) must be broken first. */
const REPLACEABLE = new Set(['air', 'cave_air', 'void_air', 'short_grass', 'grass', 'tall_grass', 'fern', 'large_fern', 'snow', 'vine', 'dead_bush']);

const woodItems = (bot) => bot.inventory.items().filter((i) => i.name.endsWith('_planks') || i.name.endsWith('_log'));

function worldProbe(bot) {
  return {
    solidAt: (x, y, z) => isSolid(bot.blockAt(new Vec3(x, y, z))),
    freeAt: (x, y, z) => isFree(bot.blockAt(new Vec3(x, y, z))),
  };
}

/** Ground a player levels by hand without a tool (a bump of dirt is dug away; stone is not). */
const DIGGABLE = new Set(['dirt', 'grass_block', 'coarse_dirt', 'podzol', 'rooted_dirt', 'mycelium', 'sand', 'red_sand', 'gravel', 'moss_block', 'snow_block', 'clay', 'mud', 'dirt_path']);
const MAX_DIGS = 8;
const MAX_FILLS = 3;

/**
 * The best building site around the bot, chosen the way a player would. The ground under the footprint may be
 * uneven by one block: a bump of dirt is dug away, a dip under a wall is filled (a dip inside the room is left).
 * Nothing solid (a trunk, rock) may stand inside the house's volume; leaves may (an overhanging canopy is cut while
 * building); there must be a doorstep outside the door. Cost = distance + 2 per leaf to cut + 2 per bump to dig
 * + 1.5 per dip to fill: the cheapest site wins. Column facts are read once each, so a 49x49 search stays cheap.
 * Returns {x, y, z, clear, dig, fill} or null.
 */
export function findSite(bot, plan, radius = 24) {
  return findSites(bot, plan, radius, 1)[0] || null;
}

/**
 * The `k` cheapest sites, best first (see findSite). A site's floor must be within 3 blocks of the bot's feet and
 * each block of climb costs like 3 blocks of walking: a flat patch on top of a cliff next to you is not "near".
 */
export function findSites(bot, plan, radius = 24, k = 4) {
  const p = bot.entity.position.floored();
  const tall = plan.totalHeight ?? plan.height + 1;
  const lo = p.y - 10;
  const hi = p.y + 10 + tall;
  // o open, l leaves, d solid and diggable by hand, s other solid, x anything else (water, lava, fences, unloaded)
  const kindOf = (b) => (!b ? 'x' : /leaves/.test(b.name) ? 'l' : isFree(b) ? 'o' : isSolid(b) ? (DIGGABLE.has(b.name) ? 'd' : 's') : 'x');
  const columns = new Map();
  const column = (x, z) => {
    const key = `${x},${z}`;
    if (columns.has(key)) return columns.get(key);
    const kinds = [];
    for (let y = lo; y <= hi; y++) kinds.push(kindOf(bot.blockAt(new Vec3(x, y, z))));
    const k = (y) => (y < lo || y > hi ? 'x' : kinds[y - lo]);
    let surface = null; // the highest standing level near the bot: solid below, open (or leaves) here
    for (let y = p.y + 10; y > lo && surface === null; y--) if ('ds'.includes(k(y - 1)) && 'ol'.includes(k(y))) surface = y;
    const col = surface === null ? null : { s: surface, k };
    columns.set(key, col);
    return col;
  };
  const roofTop = (dx, dz) => plan.height + Math.min(dx, dz, plan.width - 1 - dx, plan.depth - 1 - dz);
  const onRing = (dx, dz) => dx === 0 || dz === 0 || dx === plan.width - 1 || dz === plan.depth - 1;
  // what it takes to put column (dx, dz) of the house on floor y0; null = impossible
  const cell = (col, y0, dx, dz) => {
    if (!col || col.s < y0 - 1 || col.s > y0 + 1) return null;
    const { s, k } = col;
    const dig = s === y0 + 1 ? 1 : 0;
    if (dig && k(y0) !== 'd') return null;
    let leaves = 0;
    for (let y = y0 + dig; y < y0 + tall; y++) {
      const c = k(y);
      if (c === 'l') leaves += y - y0 <= roofTop(dx, dz) ? 1 : 0;
      else if (c !== 'o') return null;
    }
    // the door needs ground under it: never a dip in the door's column
    if (s === y0 - 1 && plan.door && dx === plan.door.x && dz === plan.door.z) return null;
    return { leaves, dig, fill: s === y0 - 1 && onRing(dx, dz) ? 1 : 0 };
  };
  // the doorstep must be really free (the door is hung from there, and leaves outside the house are not cleared)
  const free = (x, y, z) => (column(x, z)?.k(y) ?? 'x') === 'o';
  const standable = (x, y, z) => [y - 1, y, y + 1].some((f) => 'ds'.includes(column(x, z)?.k(f - 1) ?? 'x') && free(x, f, z) && free(x, f + 1, z));
  const offsets = [];
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) offsets.push([dx, dz]);
  offsets.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
  const step = plan.door ? { x: plan.door.x, z: plan.door.z + 1 } : null;
  const found = []; // the k best so far, sorted by score
  const worst = () => (found.length < k ? Infinity : found[found.length - 1].score);
  for (const [dx, dz] of offsets) {
    const dist = Math.hypot(dx, dz);
    if (dist >= worst()) break; // every site further away costs at least its distance
    const x0 = p.x + dx;
    const z0 = p.z + dz;
    const mid = column(x0 + plan.inside.x, z0 + plan.inside.z);
    if (!mid) continue;
    for (const y0 of [mid.s, mid.s - 1, mid.s + 1]) {
      if (Math.abs(y0 - p.y) > 3) continue;
      let sum = { leaves: 0, dig: 0, fill: 0 };
      for (let x = 0; x < plan.width && sum; x++) {
        for (let z = 0; z < plan.depth && sum; z++) {
          const c = cell(column(x0 + x, z0 + z), y0, x, z);
          sum = c ? { leaves: sum.leaves + c.leaves, dig: sum.dig + c.dig, fill: sum.fill + c.fill } : null;
        }
      }
      if (!sum || sum.dig > MAX_DIGS || sum.fill > MAX_FILLS) continue;
      if (step && !standable(x0 + step.x, y0, z0 + step.z)) continue;
      const score = dist + 3 * Math.abs(y0 - p.y) + 2 * sum.leaves + 2 * sum.dig + 1.5 * sum.fill;
      if (score >= worst()) continue;
      // one entry per footprint position (its best floor), so the k choices are k different places
      const same = found.findIndex((f) => f.site.x === x0 && f.site.z === z0);
      if (same >= 0 && found[same].score <= score) continue;
      if (same >= 0) found.splice(same, 1);
      found.push({ score, site: { x: x0, y: y0, z: z0, clear: sum.leaves, dig: sum.dig, fill: sum.fill } });
      found.sort((a, b) => a.score - b.score);
      if (found.length > k) found.pop();
    }
  }
  return found.map((f) => f.site);
}

/**
 * Can the bot walk to `goal` from where it stands? Asks the pathfinder for a whole path, bounded in time (the search
 * runs synchronously, so keep `ms` small). 'success' only: a search that ran out of time proves nothing.
 */
export function canReach(bot, goal, ms = 2000) {
  const pf = bot.pathfinder;
  if (!pf?.getPathFromTo || !pf.movements) return true; // tests / no pathfinder: assume yes
  try {
    const search = pf.getPathFromTo(pf.movements, bot.entity.position, goal, { timeout: ms });
    const t0 = Date.now();
    let step = search.next();
    while (!step.done && step.value?.result?.status === 'partial' && Date.now() - t0 < ms) step = search.next();
    return step.value?.result?.status === 'success';
  } catch {
    return true; // unknown: let the walk itself decide
  }
}

/** The first of the cheapest sites the bot can actually walk into (null when none is reachable). */
export function pickReachableSite(bot, plan, radius = 24, budgetMs = 8000) {
  const t0 = Date.now();
  for (const s of findSites(bot, plan, radius, 10)) {
    const left = budgetMs - (Date.now() - t0);
    if (left < 300) break;
    if (canReach(bot, new goals.GoalNear(s.x + plan.inside.x, s.y, s.z + plan.inside.z, 1), Math.min(2000, left))) return s;
    console.error(`[build] site at ${s.x},${s.y},${s.z} has no path from here; trying the next one`);
  }
  return null;
}

/**
 * Level the footprint before the first block: dig away bumps (solid ground at floor level), and fill dips under the
 * walls with a spare non-wood block (dirt from the bumps, cobblestone). Never with planks or logs: every one of
 * those is counted for the house itself. With no filler a dip just stays (the wall is held by its neighbours); the
 * site finder never accepts a dip under the door, which needs ground.
 */
async function level(bot, plan, origin) {
  for (let x = 0; x < plan.width; x++) {
    for (let z = 0; z < plan.depth; z++) {
      if (timeUp(bot)) return;
      const bump = bot.blockAt(new Vec3(origin.x + x, origin.y, origin.z + z));
      if (bump && isSolid(bump) && !isWood(bump)) await bot.dig(bump, true).catch(() => {});
    }
  }
  const fillers = () => bot.inventory.items().filter((i) => DIGGABLE.has(i.name) || ['cobblestone', 'stone'].includes(i.name));
  for (const [x, z] of perimeterCells(plan)) {
    if (timeUp(bot)) return;
    const pos = new Vec3(origin.x + x, origin.y - 1, origin.z + z);
    if (isSolid(bot.blockAt(pos))) continue;
    const below = bot.blockAt(pos.offset(0, -1, 0));
    if (!isSolid(below)) continue;
    const item = fillers()[0];
    if (!item) return;
    await clearCell(bot, pos);
    await bot.equip(item, 'hand').catch(() => {});
    await bot.placeBlock(below, new Vec3(0, 1, 0)).catch(() => {});
  }
}

function perimeterCells(plan) {
  const cells = [];
  for (let x = 0; x < plan.width; x++) for (let z = 0; z < plan.depth; z++) if (x === 0 || z === 0 || x === plan.width - 1 || z === plan.depth - 1) cells.push([x, z]);
  return cells;
}

const isLog = (b) => !!b && b.name.endsWith('_log');
const half = (b) => {
  try {
    return b.getProperties?.().half ?? null;
  } catch {
    return null;
  }
};
/** A whole door: the lower half here and the matching upper half on top (a half door is not a door). */
export const isWholeDoor = (lower, upper) => isDoor(lower) && isDoor(upper) && lower.name === upper.name
  && (half(lower) ?? 'lower') === 'lower' && (half(upper) ?? 'upper') === 'upper';
/** Each part in its own material: pillars are logs, walls and roof are planks. */
const PART_OK = { frame: isLog, wall: isPlanks, roof: isPlanks };

/**
 * What stands of the blueprint, read from the world with the blueprint's exact materials, the whole door and open
 * windows. Returns null when part of the house is in a chunk that is not loaded: unknown is not "absent".
 */
export function builtProgress(bot, plan, origin) {
  const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
  for (const b of placeAt(plan, origin)) if (!at(b.x, b.y, b.z)) return null;
  return progress(
    plan,
    origin,
    (x, y, z, part) => (part === 'door' ? isWholeDoor(at(x, y, z), at(x, y + 1, z)) : PART_OK[part]?.(at(x, y, z)) ?? isWood(at(x, y, z))),
    (x, y, z) => isFree(at(x, y, z)),
  );
}

/** Clear what a placement cannot replace (a flower, a sapling, leaves of an overhanging tree): quick to break, but in the way. */
async function clearCell(bot, pos) {
  const cur = bot.blockAt(pos);
  const inTheWay = cur && ((cur.boundingBox === 'empty' && !REPLACEABLE.has(cur.name) && !['water', 'lava'].includes(cur.name)) || /leaves/.test(cur.name));
  if (inTheWay && !timeUp(bot)) await bot.dig(cur, true).catch(() => {});
}

/**
 * Place one block of the blueprint's material for its part (logs for pillars, planks for walls and roof; among
 * those, the first available item in `prefer`), then read it back. False if the right material is not in the bag.
 */
async function placeOne(bot, target, prefer) {
  const pos = new Vec3(target.x, target.y, target.z);
  const right = PART_OK[target.part] || isWood;
  if (right(bot.blockAt(pos))) return true;
  if (timeUp(bot)) return false;
  await clearCell(bot, pos);
  for (const s of supportFaces()) {
    const ref = bot.blockAt(pos.offset(s.dx, s.dy, s.dz));
    if (!isSolid(ref)) continue;
    if (timeUp(bot)) return false;
    const items = woodItems(bot).filter((i) => right({ name: i.name }));
    const item = prefer.map((n) => items.find((i) => i.name === n)).find(Boolean) || items[0];
    if (!item) return false;
    if (bot.heldItem?.name !== item.name) await bot.equip(item, 'hand').catch(() => {});
    let threw = false;
    try {
      await bot.placeBlock(ref, new Vec3(...s.face));
    } catch {
      threw = true; // the placement packet may still have landed: read the world back below
    }
    if (threw) await sleep(80);
    if (right(bot.blockAt(pos))) return true;
  }
  return false;
}

async function walkTo(bot, goal, ms) {
  if (timeUp(bot)) return false; // time is up or the player gave a new instruction
  const t0 = Date.now();
  const walk = bot.pathfinder.goto(goal);
  let timer;
  let err = await Promise.race([walk.then(() => null, (e) => e), new Promise((r) => { timer = setTimeout(() => r(new Error('timeout')), ms); })]);
  clearTimeout(timer);
  // goto() also "succeeds" when no path exists at all: only arriving counts
  if (!err && goal.isEnd && !goal.isEnd(bot.entity.position.floored())) err = new Error('no path');
  if (err) {
    haltPath(bot);
    console.error(`[build] walk failed after ${Date.now() - t0} ms: ${err.message}`);
    await sleep(300);
  }
  return !err;
}

/**
 * Never let the pathfinder dig through the house: by default it may break a block to shorten a path, and a wall
 * plank is a cheap shortcut out of a closed room. Registered once per site.
 */
export function protectSite(bot, plan, origin) {
  const m = bot.pathfinder?.movements;
  if (!m?.exclusionAreasBreak || bot.lordstarProtected === `${origin.x},${origin.y},${origin.z}`) return;
  const tall = plan.totalHeight ?? plan.height + 1;
  // Called from inside the pathfinder's search for every block it might break. It must never throw: for an unloaded
  // chunk the pathfinder passes a stub with no position or name, and an exception here kills path finding for the
  // rest of the run (seen live: the bot froze for 250 s after the first build call).
  m.exclusionAreasBreak.push((b) => {
    try {
      const p = b?.position;
      if (!p || typeof b.name !== 'string') return 0;
      const inside = p.x >= origin.x && p.x < origin.x + plan.width && p.z >= origin.z && p.z < origin.z + plan.depth && p.y >= origin.y && p.y < origin.y + tall;
      return inside && (isWood(b) || isDoor(b)) ? 1000 : 0; // leaves in the way may still be cut
    } catch {
      return 0;
    }
  });
  bot.lordstarProtected = `${origin.x},${origin.y},${origin.z}`;
}

/**
 * Build `plan` at `origin`. Returns {ok, placed, total, error?}. Stops at the deadline or when the wood runs out.
 * Blocks that fail (an animal in the way, no support yet) are retried in later rounds.
 */
export async function build(bot, plan, origin, { deadline = Infinity, onProgress = () => {} } = {}) {
  // (src/bot/path.js explains why the pathfinder is never stopped with stop())
  protectSite(bot, plan, origin);
  const inside = { x: origin.x + plan.inside.x, y: origin.y, z: origin.z + plan.inside.z };
  const centre = new Vec3(inside.x + 0.5, inside.y, inside.z + 0.5);
  const todo = placeAt(plan, origin).filter((b) => b.part !== 'door');
  const p0 = builtProgress(bot, plan, origin);
  if (!p0) return { ok: false, error: 'unreachable', placed: 0, total: plan.blocks.length, unknown: true }; // not loaded yet
  if (p0.frameLeft + p0.plankLeft > 0 || p0.windowsBlocked > 0) {
    // Every block must be in reach from where the bot stands, so it has to get (almost) to the middle: any room cell
    // next to the centre will do (the centre itself may be a bump or a dip until the ground is levelled).
    for (const ms of [12000, 10000]) {
      if (bot.entity.position.distanceTo(centre) <= 1.5) break;
      const from = bot.entity.position.clone();
      if (await walkTo(bot, new goals.GoalNear(inside.x, inside.y, inside.z, 1), ms)) continue;
      // the pathfinder had a path but the body barely moved: boxed in (seen live: up in the leaves after chopping)
      if (!timeUp(bot) && bot.entity.position.distanceTo(from) < 2) await unstick(bot, 2);
    }
    if (bot.entity.position.distanceTo(centre) > 1.5) return { ok: false, error: timeUp(bot) ? 'deadline' : 'unreachable', ...count(bot, plan, origin) };

    // a player levels the ground first: bumps dug away, dips under the walls filled
    if (p0.placed === 0) await level(bot, plan, origin);
    // leaves of an overhanging tree inside the rooms or in a window: cut them, the house is not a hedge
    for (let x = 0; x < plan.width; x++) {
      for (let z = 0; z < plan.depth; z++) {
        for (let y = 0; y < plan.height; y++) {
          const opening = (plan.windows || []).some((w) => w.x === x && w.y === y && w.z === z)
            || (plan.door && x === plan.door.x && z === plan.door.z && y < 2); // both door cells: the door needs them
          const room = x > 0 && z > 0 && x < plan.width - 1 && z < plan.depth - 1;
          const cell = new Vec3(origin.x + x, origin.y + y, origin.z + z);
          if ((room || opening) && /leaves/.test(bot.blockAt(cell)?.name || '')) await clearCell(bot, cell);
          // a window filled with anything (a block, a misplaced plank) is dug open again
          const win = (plan.windows || []).some((w) => w.x === x && w.y === y && w.z === z);
          if (win && !isFree(bot.blockAt(cell)) && !timeUp(bot)) await bot.dig(bot.blockAt(cell), true).catch(() => {});
        }
      }
    }
    // one kind of wood per part when the bag allows it (decided once, from what is in the bag now)
    const inv = {};
    for (const i of woodItems(bot)) inv[i.name] = (inv[i.name] || 0) + i.count;
    const missing = (part) => p0.missing.filter((b) => b.part === part).length;
    const prefer = assignMaterials({ frame: missing('frame'), wall: missing('wall'), roof: missing('roof') }, inv);
    let left = todo;
    for (let round = 0; round < 3 && left.length; round++) {
      const failed = [];
      for (const b of left) {
        if (Date.now() > deadline || timeUp(bot)) return { ok: false, error: 'deadline', ...count(bot, plan, origin) };
        if (!(await placeOne(bot, b, prefer[b.part] || []))) failed.push(b);
      }
      onProgress(count(bot, plan, origin));
      // the right material for a part ran out (no logs left for a pillar, no planks for a wall): say so plainly
      const short = failed.find((b) => !woodItems(bot).some((i) => (PART_OK[b.part] || isWood)({ name: i.name })));
      if (short) return { ok: false, error: 'missing_ingredients', ...count(bot, plan, origin) };
      left = failed;
      if (left.length) await sleep(400); // an animal in the way moves on; a block placed later gives support
    }
  }
  const p1 = builtProgress(bot, plan, origin);
  if (!p1 || p1.frameLeft + p1.plankLeft > 0 || p1.windowsBlocked > 0) return { ok: false, error: 'incomplete', ...count(bot, plan, origin) };
  if (timeUp(bot)) return { ok: false, error: 'deadline', ...count(bot, plan, origin) };
  if (p1.doorLeft > 0) {
    if (!bot.inventory.items().some((i) => isDoor({ name: i.name }))) return { ok: false, error: 'missing_door', ...count(bot, plan, origin) };
    await hangDoor(bot, plan, origin);
  }
  const c = count(bot, plan, origin);
  return c.complete ? { ok: true, ...c } : { ok: false, error: timeUp(bot) ? 'deadline' : 'incomplete', ...c };
}

/** Walk out through the doorway, turn round and hang the door from the doorstep (from inside if the way out is blocked). */
async function hangDoor(bot, plan, origin) {
  const d = new Vec3(origin.x + plan.door.x, origin.y, origin.z + plan.door.z);
  // the doorstep: the nearest standable cell 1-2 blocks out from the door (the site finder made sure one exists)
  const steps = [];
  for (const dz of [2, 1, 3]) for (const dy of [0, 1, -1]) steps.push(d.offset(0, dy, dz));
  const step = steps.find((c) => isSolid(bot.blockAt(c.offset(0, -1, 0))) && isFree(bot.blockAt(c)) && isFree(bot.blockAt(c.offset(0, 1, 0))));
  const outside = step ? await walkTo(bot, new goals.GoalBlock(step.x, step.y, step.z), 6000) || await walkTo(bot, new goals.GoalNear(step.x, step.y, step.z, 1), 4000) : false;
  if (!outside) console.error('[build] could not step outside: hanging the door from inside');
  for (let attempt = 0; attempt < 3 && !isWholeDoor(bot.blockAt(d), bot.blockAt(d.offset(0, 1, 0))); attempt++) {
    if (timeUp(bot)) return;
    const door = bot.inventory.items().find((i) => isDoor({ name: i.name }));
    if (!door) return;
    // a door is two blocks tall: both cells must be clear (a leaf in the upper one blocks it)
    await clearCell(bot, d);
    await clearCell(bot, d.offset(0, 1, 0));
    if (timeUp(bot)) return;
    await bot.equip(door, 'hand').catch(() => {});
    await bot.lookAt(d.offset(0.5, 0.5, 0.5), true).catch(() => {});
    await bot.placeBlock(bot.blockAt(d.offset(0, -1, 0)), new Vec3(0, 1, 0)).catch(() => {});
    await sleep(150);
  }
}

/**
 * The finishing shot for the recording, picked like a photographer would: a spot 7-11 blocks out, preferring a
 * three-quarter view of the front (door, a side window and the roof all in frame), with nothing between the eye and
 * the house (no leaves, no tall grass), and solid ground to stand on. Best effort and bounded; never changes the world.
 */
export async function admire(bot, plan, origin, budgetMs = 9000) {
  const t0 = Date.now();
  const mid = new Vec3(origin.x + plan.width / 2, origin.y + 2.6, origin.z + plan.depth / 2);
  const box = (v) => v.x >= origin.x && v.x < origin.x + plan.width && v.z >= origin.z && v.z < origin.z + plan.depth && v.y >= origin.y && v.y < origin.y + (plan.totalHeight ?? plan.height + 1);
  // the whole house must be in view, not just its middle: look along five lines, to the centre and to each corner
  const h = origin.y + (plan.totalHeight ?? plan.height + 1) / 2;
  const targets = [mid, ...[[0, 0], [plan.width, 0], [0, plan.depth], [plan.width, plan.depth]].map(([x, z]) => new Vec3(origin.x + x, h, origin.z + z))];
  const ray = (eye, to) => {
    let blocked = 0;
    const steps = Math.ceil(eye.distanceTo(to) * 4);
    for (let i = 1; i < steps; i++) {
      const v = eye.plus(to.minus(eye).scaled(i / steps)).floored();
      if (box(v)) break; // reached the house itself
      const b = bot.blockAt(v);
      if (b && !['air', 'cave_air', 'void_air'].includes(b.name)) blocked++;
    }
    return blocked;
  };
  const clearSight = (eye) => targets.reduce((n, t) => n + ray(eye, t), 0);
  const standAt = (x, z) => {
    for (const dy of [0, 1, -1, 2, -2, 3, -3]) {
      const y = origin.y + dy;
      const feet = bot.blockAt(new Vec3(x, y, z));
      const head = bot.blockAt(new Vec3(x, y + 1, z));
      if (isSolid(bot.blockAt(new Vec3(x, y - 1, z))) && feet?.name === 'air' && head?.name === 'air') return new Vec3(x, y, z);
    }
    return null;
  };
  const dirs = [[-0.6, 0.8], [0.6, 0.8], [0, 1], [-1, 0], [1, 0], [-0.6, -0.8], [0.6, -0.8], [0, -1]];
  let best = null;
  dirs.forEach(([dx, dz], rank) => {
    for (const dist of [9, 8, 10, 7, 11]) {
      const spot = standAt(Math.floor(mid.x + dx * dist), Math.floor(mid.z + dz * dist));
      if (!spot) continue;
      const blocked = clearSight(spot.offset(0.5, 1.62, 0.5));
      const score = blocked * 10 + rank + Math.abs(dist - 9) * 0.3;
      if (!best || score < best.score) best = { score, spot };
    }
  });
  if (best) await walkTo(bot, new goals.GoalBlock(best.spot.x, best.spot.y, best.spot.z), Math.max(1500, budgetMs - (Date.now() - t0)));
  await bot.lookAt(mid, true).catch(() => {});
}

function count(bot, plan, origin) {
  const p = builtProgress(bot, plan, origin);
  return p ? { placed: p.placed, total: p.total, complete: p.complete } : { placed: 0, total: plan.blocks.length, complete: false, unknown: true };
}
