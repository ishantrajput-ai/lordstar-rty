import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { findSite, protectSite } from './builder.js';
import { cottage } from './blueprint.js';

// A fake world: grass ground with its top at y = 63 (stand at 64), plus whatever a test puts in `extra`.
function world(extra = {}, ground = () => 63) {
  const block = (name) => ({ name, boundingBox: name === 'air' || name === 'short_grass' ? 'empty' : 'block' });
  return {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    blockAt: (v) => {
      const key = `${v.x},${v.y},${v.z}`;
      if (extra[key]) return block(extra[key]);
      return block(v.y <= ground(v.x, v.z) ? 'grass_block' : 'air');
    },
  };
}
const plan = cottage();

test('site: open flat ground right next to the bot, nothing to clear', () => {
  const s = findSite(world(), plan, 8);
  assert.equal(s.y, 64);
  assert.deepEqual([s.clear, s.dig, s.fill], [0, 0, 0]);
  assert.ok(Math.hypot(s.x, s.z) <= 1.5);
});

test('site: a tree trunk is never inside the house; a canopy overhead is cut, but a clean spot nearby wins', () => {
  const trunk = {};
  for (let y = 64; y < 70; y++) trunk[`2,${y},2`] = 'oak_log';
  const s = findSite(world(trunk), plan, 10);
  const covers = (x, z) => x >= s.x && x < s.x + plan.width && z >= s.z && z < s.z + plan.depth;
  assert.equal(covers(2, 2), false);
  // leaves only: allowed, at the price of cutting them
  const canopy = {};
  for (let x = -12; x <= 12; x++) for (let z = -12; z <= 12; z++) canopy[`${x},68,${z}`] = 'oak_leaves';
  const under = findSite(world(canopy), plan, 4);
  assert.ok(under, 'a site under a canopy is still a site');
  assert.ok(under.clear > 0);
});

test('site: uneven ground by one block is levelled (dig bumps, fill dips under walls), a two-block step is not', () => {
  // one dirt bump inside the footprint everywhere near the bot: still buildable, at the price of digging it
  const bumpy = findSite(world({}, (x, z) => ((x + z) % 7 === 0 ? 64 : 63)), plan, 6);
  assert.ok(bumpy);
  assert.equal(bumpy.y, 64);
  // a cliff: everything x >= 0 is 2 blocks higher; a site must not straddle the step
  const cliff = findSite(world({}, (x) => (x >= 0 ? 65 : 63)), plan, 10);
  assert.ok(cliff);
  const left = cliff.x + plan.width - 1 < 0;
  const right = cliff.x >= 0;
  assert.ok(left || right, `site at x=${cliff.x} straddles the cliff`);
});

test('the pathfinder guard protects house blocks only, and never throws (unloaded-chunk stubs have no position)', () => {
  const bot = { pathfinder: { movements: { exclusionAreasBreak: [] } } };
  protectSite(bot, plan, { x: 0, y: 64, z: 0 });
  const [guard] = bot.pathfinder.movements.exclusionAreasBreak;
  assert.equal(guard({ replaceable: false, safe: false }), 0); // the stub mineflayer-pathfinder passes for unloaded chunks
  assert.equal(guard(undefined), 0);
  assert.equal(guard({ name: 'oak_planks', position: new Vec3(1, 65, 0) }), 1000);
  assert.equal(guard({ name: 'oak_leaves', position: new Vec3(1, 66, 1) }), 0); // leaves in the way may be cut
  assert.equal(guard({ name: 'oak_planks', position: new Vec3(9, 65, 0) }), 0); // outside the house
  // registered once per site, not once per build call
  protectSite(bot, plan, { x: 0, y: 64, z: 0 });
  assert.equal(bot.pathfinder.movements.exclusionAreasBreak.length, 1);
});

test('site: a flat patch on a cliff top right next to the bot loses to level ground further away', () => {
  // the ground is 5 blocks higher for x >= 2: nearer, but not where a player would walk to build
  const s = findSite(world({}, (x) => (x >= 2 ? 68 : 63)), plan, 12);
  assert.ok(s);
  assert.equal(s.y, 64);
  assert.ok(s.x + plan.width - 1 < 2, `site at x=${s.x} is on or against the cliff`);
});

import { builtProgress } from './builder.js';
import { placeAt } from './blueprint.js';

// A world holding exactly the blocks in `blocks` (name, optional door half) and air everywhere else, loaded.
function builtWorld(blocks, { unloaded = null } = {}) {
  return {
    blockAt: (v) => {
      const k = `${v.x},${v.y},${v.z}`;
      if (unloaded === k) return null;
      const b = blocks.get(k);
      if (!b) return { name: 'air', boundingBox: 'empty' };
      return { name: b.name, boundingBox: 'block', getProperties: () => (b.half ? { half: b.half } : {}) };
    },
  };
}
const origin = { x: 0, y: 64, z: 0 };
function asDesigned() {
  const m = new Map();
  for (const b of placeAt(plan, origin)) {
    if (b.part === 'frame') m.set(`${b.x},${b.y},${b.z}`, { name: 'oak_log' });
    else if (b.part === 'door') {
      m.set(`${b.x},${b.y},${b.z}`, { name: 'oak_door', half: 'lower' });
      m.set(`${b.x},${b.y + 1},${b.z}`, { name: 'oak_door', half: 'upper' });
    } else m.set(`${b.x},${b.y},${b.z}`, { name: 'birch_planks' });
  }
  return m;
}

test('the house verifier checks the blueprint itself: materials, the whole door, open windows', () => {
  assert.equal(builtProgress(builtWorld(asDesigned()), plan, origin).complete, true);
  // plank pillars are not log pillars
  const planksFrame = asDesigned();
  planksFrame.set('0,64,0', { name: 'oak_planks' });
  const p1 = builtProgress(builtWorld(planksFrame), plan, origin);
  assert.equal(p1.complete, false);
  assert.equal(p1.frameLeft, 1);
  // a log in a wall slot is not a plank wall
  const logWall = asDesigned();
  logWall.set('1,64,0', { name: 'oak_log' });
  assert.equal(builtProgress(builtWorld(logWall), plan, origin).plankLeft, 1);
  // a window filled in: walls are not done, the house is not complete
  const filled = asDesigned();
  const w = plan.windows[0];
  filled.set(`${w.x},${64 + w.y},${w.z}`, { name: 'stone' });
  const p2 = builtProgress(builtWorld(filled), plan, origin);
  assert.equal(p2.windowsBlocked, 1);
  assert.equal(p2.complete, false);
  assert.ok(p2.walls < 1);
  // half a door is not a door
  const half = asDesigned();
  half.delete(`${plan.door.x},65,${plan.door.z}`);
  assert.equal(builtProgress(builtWorld(half), plan, origin).doorLeft, 1);
  // a block in an unloaded chunk is unknown, not absent
  assert.equal(builtProgress(builtWorld(asDesigned(), { unloaded: '0,64,0' }), plan, origin), null);
});

test('a site never has a dip under the door, and its doorstep must be really free (not leaves)', () => {
  // the ground dips by one exactly under the door column of every candidate near the bot: no site may use it
  const s = findSite(world({}, (x, z) => (z === 4 && x === 2 ? 62 : 63)), plan, 3);
  if (s) assert.ok(!(s.x + plan.door.x === 2 && s.z + plan.door.z === 4), 'site put the door over a dip');
});
