import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignMaterials, cottage, hut, materials, perimeter, placeAt, progress, siteOk } from './blueprint.js';

test('a 5x5 hut has 46 wall blocks (doorway left open) and a 25-block roof', () => {
  const plan = hut();
  assert.equal(plan.blocks.filter((b) => b.part === 'wall').length, 16 * 3 - 2);
  assert.equal(plan.blocks.filter((b) => b.part === 'roof').length, 25);
  assert.deepEqual(materials(plan), { frame: 0, planks: 71, doors: 0, blocks: 71, logs: 18 });
  // doorway at the middle of the south wall, two blocks high, roof above it closed
  const at = (x, y, z) => plan.blocks.some((b) => b.x === x && b.y === y && b.z === z);
  assert.equal(at(2, 0, 4), false);
  assert.equal(at(2, 1, 4), false);
  assert.equal(at(2, 2, 4), true);
});

test('every block is placed against something that already exists (ground, a lower block or a neighbour)', () => {
  const plan = hut({ width: 5, depth: 6, height: 3, door: 'east' });
  const placed = new Set();
  const key = (x, y, z) => `${x},${y},${z}`;
  for (const b of plan.blocks) {
    const supported = b.y === 0
      || placed.has(key(b.x, b.y - 1, b.z))
      || [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => placed.has(key(b.x + dx, b.y, b.z + dz)));
    assert.ok(supported, `block ${key(b.x, b.y, b.z)} has no support when it is placed`);
    placed.add(key(b.x, b.y, b.z));
  }
});

test('perimeter walks the ring once', () => {
  const ring = perimeter(4, 3);
  assert.equal(ring.length, 10);
  assert.equal(new Set(ring.map(String)).size, 10);
});

test('siteOk needs flat solid ground and free air; progress reads the real world', () => {
  const plan = hut({ width: 3, depth: 3, height: 2 });
  const origin = { x: 10, y: 64, z: 10 };
  const flat = { solidAt: (x, y) => y === 63, freeAt: (x, y) => y >= 64 };
  assert.equal(siteOk(plan, origin, flat), true);
  assert.equal(siteOk(plan, origin, { ...flat, freeAt: (x, y, z) => !(x === 11 && y === 65 && z === 11) }), false);

  const world = new Set(placeAt(plan, origin).slice(0, 5).map((b) => `${b.x},${b.y},${b.z}`));
  const p = progress(plan, origin, (x, y, z) => world.has(`${x},${y},${z}`));
  assert.equal(p.placed, 5);
  assert.equal(p.complete, false);
  assert.equal(p.missing.length, plan.blocks.length - 5);
});

const key = (x, y, z) => `${x},${y},${z}`;

test('the cottage: log pillars, symmetric windows, a pyramid roof and a door, 79 blocks', () => {
  const plan = cottage();
  const parts = (p) => plan.blocks.filter((b) => b.part === p);
  assert.equal(parts('frame').length, 12);
  assert.equal(parts('wall').length, 31); // 12 per layer x 3, minus a 2-high doorway and 3 windows
  assert.equal(parts('roof').length, 25 + 9 + 1);
  assert.equal(parts('door').length, 1);
  assert.equal(plan.totalHeight, 6);
  assert.deepEqual(materials(plan), { frame: 12, planks: 66, doors: 1, blocks: 79, logs: 29 });
  // the windows mirror each other across the house and sit at eye level; the cells stay open
  const at = new Set(plan.blocks.map((b) => key(b.x, b.y, b.z)));
  for (const w of plan.windows) assert.equal(at.has(key(w.x, w.y, w.z)), false);
  assert.deepEqual(plan.windows.map((w) => [w.x, w.y, w.z]), [[2, 1, 0], [0, 1, 2], [4, 1, 2]]);
  // left-right symmetry of the whole shell (x -> 4 - x), door included
  const shell = plan.blocks.filter((b) => b.part !== 'door').map((b) => key(b.x, b.y, b.z));
  for (const k of shell) {
    const [x, y, z] = k.split(',').map(Number);
    assert.ok(at.has(key(4 - x, y, z)), `${k} has no mirror block`);
  }
  // the door is last, in the doorway, and the lintel above it is closed
  assert.deepEqual(plan.blocks.at(-1), { x: 2, y: 0, z: 4, part: 'door' });
  assert.equal(at.has(key(2, 1, 4)), false);
  assert.equal(at.has(key(2, 2, 4)), true);
});

test('cottage: every block has support when its turn comes (no scaffolding)', () => {
  const plan = cottage();
  const placed = new Set();
  for (const b of plan.blocks.filter((x) => x.part !== 'door')) {
    const supported = b.y === 0 || placed.has(key(b.x, b.y - 1, b.z)) || [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => placed.has(key(b.x + dx, b.y, b.z + dz)));
    assert.ok(supported, `block ${key(b.x, b.y, b.z)} (${b.part}) has no support`);
    placed.add(key(b.x, b.y, b.z));
  }
});

test('materials are assigned so each part is one kind of wood when possible', () => {
  // two woods: the walls get the pile that fits them best, the roof the other one -> a two-tone house
  const two = assignMaterials({ frame: 12, wall: 31, roof: 35 }, { oak_log: 12, oak_planks: 36, birch_planks: 32 });
  assert.equal(two.frame[0], 'oak_log');
  assert.equal(two.wall[0], 'birch_planks');
  assert.equal(two.roof[0], 'oak_planks');
  // the frame falls back to planks when there are no logs left
  assert.deepEqual(assignMaterials({ frame: 12, wall: 31, roof: 35 }, { spruce_planks: 90 }).frame, ['spruce_planks']);
  // logs: the biggest pile becomes the pillars
  assert.equal(assignMaterials({ frame: 12 }, { birch_log: 4, oak_log: 13 }).frame[0], 'oak_log');
});

test('progress reads parts separately: a door counts only as a door', () => {
  const plan = cottage();
  const origin = { x: 0, y: 64, z: 0 };
  const shell = new Set(placeAt(plan, origin).filter((b) => b.part !== 'door').map((b) => key(b.x, b.y, b.z)));
  const p = progress(plan, origin, (x, y, z, part) => part !== 'door' && shell.has(key(x, y, z)));
  assert.equal(p.frameLeft, 0);
  assert.equal(p.plankLeft, 0);
  assert.equal(p.doorLeft, 1);
  assert.equal(p.walls, 1);
  assert.equal(p.roof, 1);
  assert.equal(p.complete, false);
  assert.equal(p.foundation, true);
});
