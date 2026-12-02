// Blueprints: a house as an ordered list of block placements, plus the checks the harness needs around it.
// Pure functions (no bot), so the geometry is unit-tested. Coordinates are relative to the house origin:
// x = east, z = south, y = up; (0,0,0) is the north-west corner of the lowest wall layer.

/**
 * A simple hut: walls of `height` around a width x depth footprint, a 1x2 doorway in the middle of one wall,
 * and a flat roof. Order matters: every block is placed against one that already exists (ground, the layer
 * below, or a neighbouring roof block), so the list can be built front to back without scaffolding.
 */
export function hut({ width = 5, depth = 5, height = 3, door = 'south' } = {}) {
  if (width < 3 || depth < 3 || height < 2) throw new Error('hut must be at least 3x3 with walls 2 high');
  const doorCells = doorway({ width, depth, door });
  const blocks = [];
  for (let y = 0; y < height; y++) {
    for (const [x, z] of perimeter(width, depth)) {
      if (y < 2 && doorCells.some(([dx, dz]) => dx === x && dz === z)) continue;
      blocks.push({ x, y, z, part: 'wall' });
    }
  }
  // roof: start from the cells touching the walls and spiral inward, so each one has a placed neighbour
  const roof = [];
  for (let x = 0; x < width; x++) for (let z = 0; z < depth; z++) roof.push({ x, y: height, z, part: 'roof', ring: Math.min(x, z, width - 1 - x, depth - 1 - z) });
  roof.sort((a, b) => a.ring - b.ring || a.x - b.x || a.z - b.z);
  for (const { ring, ...b } of roof) blocks.push(b);
  return { name: `hut ${width}x${depth}`, width, depth, height, door, blocks, inside: { x: Math.floor(width / 2), z: Math.floor(depth / 2) } };
}

/**
 * The demo house, designed the way a player builds a nice starter house: a log frame (a pillar at every corner),
 * plank walls with a window in the middle of both side walls and the back wall (mirror-symmetric), a door in the
 * front, and a stepped pyramid roof. Build order: the frame, the walls layer by layer, the roof layer by layer from
 * the edge inward, and the door last (hung from outside). Every block has a placed block or the ground next to it
 * when its turn comes, so no scaffolding is ever needed.
 */
export function cottage({ width = 5, depth = 5, height = 3 } = {}) {
  if (width < 3 || depth < 3 || height < 3) throw new Error('cottage must be at least 3x3 with walls 3 high');
  const mx = Math.floor(width / 2);
  const mz = Math.floor(depth / 2);
  const door = { x: mx, z: depth - 1, side: 'south' };
  const windows = [{ x: mx, y: 1, z: 0 }, { x: 0, y: 1, z: mz }, { x: width - 1, y: 1, z: mz }];
  const isCorner = (x, z) => (x === 0 || x === width - 1) && (z === 0 || z === depth - 1);
  const isWindow = (x, y, z) => windows.some((w) => w.x === x && w.y === y && w.z === z);
  const blocks = [];
  for (const [x, z] of [[0, 0], [width - 1, 0], [width - 1, depth - 1], [0, depth - 1]]) {
    for (let y = 0; y < height; y++) blocks.push({ x, y, z, part: 'frame' });
  }
  for (let y = 0; y < height; y++) {
    for (const [x, z] of perimeter(width, depth)) {
      if (isCorner(x, z) || isWindow(x, y, z) || (x === door.x && z === door.z && y < 2)) continue;
      blocks.push({ x, y, z, part: 'wall' });
    }
  }
  let layers = 0;
  for (let k = 0; width - 1 - k >= k && depth - 1 - k >= k; k++, layers++) {
    const layer = [];
    for (let x = k; x <= width - 1 - k; x++) {
      for (let z = k; z <= depth - 1 - k; z++) layer.push({ x, y: height + k, z, part: 'roof', ring: Math.min(x - k, z - k, width - 1 - k - x, depth - 1 - k - z) });
    }
    layer.sort((a, b) => a.ring - b.ring || a.x - b.x || a.z - b.z);
    for (const { ring, ...b } of layer) blocks.push(b);
  }
  blocks.push({ x: door.x, y: 0, z: door.z, part: 'door' });
  return { name: `cottage ${width}x${depth}`, width, depth, height, totalHeight: height + layers, door, windows, blocks, inside: { x: mx, z: mz } };
}

/** Perimeter cells of a rectangle, walked clockwise so neighbours are adjacent in the list. */
export function perimeter(width, depth) {
  const cells = [];
  for (let x = 0; x < width; x++) cells.push([x, 0]);
  for (let z = 1; z < depth; z++) cells.push([width - 1, z]);
  for (let x = width - 2; x >= 0; x--) cells.push([x, depth - 1]);
  for (let z = depth - 2; z >= 1; z--) cells.push([0, z]);
  return cells;
}

function doorway({ width, depth, door }) {
  const mx = Math.floor(width / 2);
  const mz = Math.floor(depth / 2);
  return { south: [[mx, depth - 1]], north: [[mx, 0]], east: [[width - 1, mz]], west: [[0, mz]] }[door] || [[mx, depth - 1]];
}

/**
 * Materials: the frame is logs (one log per block), walls and roof are planks (4 planks per log), plus the doors.
 * `logs` is the wood to chop for the blocks (door and tools not included).
 */
export function materials(plan, { planksPerLog = 4 } = {}) {
  const n = (part) => plan.blocks.filter((b) => b.part === part).length;
  const frame = n('frame');
  const planks = n('wall') + n('roof');
  return { frame, planks, doors: n('door'), blocks: plan.blocks.length, logs: frame + Math.ceil(planks / planksPerLog) };
}

/**
 * Which item to use for each part, so that every part is ONE kind of wood whenever the bag allows it (a patchwork
 * wall looks wrong): the frame takes the biggest pile of logs; the walls, then the roof, take the pile of planks that
 * fits them best (the smallest pile that covers the whole part, which leaves a second wood for the roof).
 * Returns ordered item names per part: first choice first, then the fallbacks.
 * @param {{frame?:number, wall?:number, roof?:number}} need blocks still to place per part
 */
export function assignMaterials(need, inv) {
  const pile = (suffix) => Object.entries(inv).filter(([k, v]) => k.endsWith(suffix) && v > 0).map(([name, n]) => ({ name, n }));
  const fit = (stock, n) => {
    const enough = stock.filter((s) => s.n >= n).sort((a, b) => a.n - b.n)[0];
    const order = [...(enough ? [enough] : []), ...stock.filter((s) => s !== enough).sort((a, b) => b.n - a.n)];
    let left = n;
    for (const s of order) {
      const used = Math.min(s.n, left);
      s.n -= used;
      left -= used;
    }
    return order.map((s) => s.name);
  };
  const frameLogs = fit(pile('_log').sort((a, b) => b.n - a.n), need.frame || 0);
  const planks = pile('_planks');
  const wall = fit(planks, need.wall || 0);
  const roof = fit(planks, need.roof || 0);
  const anyPlanks = pile('_planks').sort((a, b) => b.n - a.n).map((s) => s.name);
  const uniq = (list) => [...new Set(list)];
  return { frame: uniq([...frameLogs, ...anyPlanks]), wall: uniq([...wall, ...anyPlanks]), roof: uniq([...roof, ...anyPlanks]) };
}

/** Absolute world positions for a plan placed at `origin` (the north-west corner at floor level). */
export function placeAt(plan, origin) {
  return plan.blocks.map((b) => ({ ...b, x: origin.x + b.x, y: origin.y + b.y, z: origin.z + b.z }));
}

/**
 * The six neighbours a block can be placed against, in preference order: below first (ground or the layer
 * under it), then the sides. Returns the face vector from the reference block towards the target.
 */
export function supportFaces() {
  return [
    { dx: 0, dy: -1, dz: 0, face: [0, 1, 0] },
    { dx: 1, dy: 0, dz: 0, face: [-1, 0, 0] },
    { dx: -1, dy: 0, dz: 0, face: [1, 0, 0] },
    { dx: 0, dy: 0, dz: 1, face: [0, 0, -1] },
    { dx: 0, dy: 0, dz: -1, face: [0, 0, 1] },
    { dx: 0, dy: 1, dz: 0, face: [0, -1, 0] },
  ];
}

/**
 * Is a site buildable? `solidAt(x,y,z)` and `freeAt(x,y,z)` are callbacks into the world (true/false).
 * Needs solid ground under the whole footprint and free space for walls, roof and a standing player.
 */
export function siteOk(plan, origin, { solidAt, freeAt }) {
  const tall = plan.totalHeight ?? plan.height + 1;
  for (let x = 0; x < plan.width; x++) {
    for (let z = 0; z < plan.depth; z++) {
      if (!solidAt(origin.x + x, origin.y - 1, origin.z + z)) return false;
      for (let y = 0; y < tall; y++) if (!freeAt(origin.x + x, origin.y + y, origin.z + z)) return false;
    }
  }
  return true;
}

/**
 * Progress for the scoreboard and the verifier: which blocks really exist in the world right now.
 * `isPlaced(x, y, z, part)` reads the world and must check the right material for the part (a log pillar, a plank
 * wall, a whole door). `isOpen(x, y, z)`, when given, checks the openings: a window that got filled in is not the
 * blueprint, so the house is not complete (and the walls not done) until every window is open again.
 */
export function progress(plan, origin, isPlaced, isOpen = null) {
  const abs = placeAt(plan, origin);
  const has = abs.map((b) => Boolean(isPlaced(b.x, b.y, b.z, b.part)));
  const windowsBlocked = isOpen ? (plan.windows || []).filter((w) => !isOpen(origin.x + w.x, origin.y + w.y, origin.z + w.z)).length : 0;
  const left = (parts) => abs.filter((b, i) => parts.includes(b.part) && !has[i]).length;
  const total = (parts) => abs.filter((b) => parts.includes(b.part)).length;
  const share = (parts) => (total(parts) ? (total(parts) - left(parts)) / total(parts) : 1);
  const placed = has.filter(Boolean).length;
  return {
    placed,
    total: abs.length,
    walls: windowsBlocked ? Math.min(share(['frame', 'wall']), 0.99) : share(['frame', 'wall']),
    windowsBlocked,
    roof: share(['roof']),
    frameLeft: left(['frame']),
    plankLeft: left(['wall', 'roof']),
    doorLeft: left(['door']),
    foundation: abs.every((b, i) => b.y !== origin.y || b.part === 'door' || has[i]),
    complete: placed === abs.length && windowsBlocked === 0,
    missing: abs.filter((b, i) => !has[i]),
  };
}

/**
 * A small castle: log towers at the four corners (taller than the walls), plank curtain walls, a two-high gate in the
 * middle of the south wall, and battlements (every other block) along the top. Same parts as the cottage, so the same
 * builder, materials and verification apply: towers are 'frame' (logs), walls and battlements are 'wall' (planks), the
 * gate cells are openings that must stay open.
 */
export function castle({ size = 5, wallHeight = 3, towerExtra = 1, battlements = true } = {}) {
  if (size < 5 || size % 2 === 0) throw new Error('castle size must be odd and at least 5');
  if (wallHeight < 2) throw new Error('castle walls must be at least 2 high');
  const mid = Math.floor(size / 2);
  const gate = [{ x: mid, y: 0, z: size - 1 }, { x: mid, y: 1, z: size - 1 }];
  const isCorner = (x, z) => (x === 0 || x === size - 1) && (z === 0 || z === size - 1);
  const isGate = (x, y, z) => gate.some((g) => g.x === x && g.y === y && g.z === z);
  const towerTop = wallHeight + towerExtra;
  const blocks = [];
  for (const [x, z] of [[0, 0], [size - 1, 0], [size - 1, size - 1], [0, size - 1]]) {
    for (let y = 0; y < towerTop; y++) blocks.push({ x, y, z, part: 'frame' });
  }
  for (let y = 0; y < wallHeight; y++) {
    for (const [x, z] of perimeter(size, size)) {
      if (isCorner(x, z) || isGate(x, y, z)) continue;
      blocks.push({ x, y, z, part: 'wall' });
    }
  }
  if (battlements) {
    // every other block between the towers, mirror-symmetric on each side
    for (const [x, z] of perimeter(size, size)) {
      if (isCorner(x, z)) continue;
      const along = z === 0 || z === size - 1 ? x : z;
      if (along % 2 === 1) blocks.push({ x, y: wallHeight, z, part: 'wall' });
    }
  }
  return {
    name: `castle ${size}x${size}`,
    kind: 'castle',
    width: size,
    depth: size,
    height: wallHeight,
    totalHeight: Math.max(towerTop, wallHeight + (battlements ? 1 : 0)),
    door: null,
    windows: gate, // openings the verifier requires open (here: the gate)
    blocks,
    inside: { x: mid, z: mid },
    design: { size, wallHeight, towerExtra, battlements },
  };
}

/** Farthest block from the eyes of a player standing in the middle (server reach is 6 blocks; we keep 5.4). */
export function maxReach(plan) {
  const eye = { x: plan.inside.x + 0.5, y: 1.62, z: plan.inside.z + 0.5 };
  return Math.max(...plan.blocks.map((b) => Math.hypot(b.x + 0.5 - eye.x, b.y + 0.5 - eye.y, b.z + 0.5 - eye.z)));
}
export const REACH_LIMIT = 5.4;

/**
 * Turn a design the model asked for into one that can really be built here and now, and say what changed and why:
 * every block within reach of the middle, and the job (chopping what is missing, placing every block) inside the time
 * left. Shrinks in a fixed order (battlements, then tower height, then wall height, then size). Returns
 * {plan, notes, estimateS}. `have` = {logs, planks} in the bag; `secondsLeft` = time left in the run.
 */
export function fitCastle(asked = {}, { have = { logs: 0, planks: 0 }, secondsLeft = Infinity } = {}) {
  const notes = [];
  const clampInt = (v, lo, hi, d) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Math.round(Number(v)) : d));
  let d = {
    size: clampInt(asked.size, 5, 7, 5),
    wallHeight: clampInt(asked.wall_height ?? asked.wallHeight, 2, 4, 3),
    towerExtra: asked.towers === false ? 0 : clampInt(asked.tower_extra ?? asked.towerExtra, 0, 2, 1),
    battlements: asked.battlements !== false,
  };
  if (d.size % 2 === 0) d.size += 1;
  if (Number(asked.size) > 7) notes.push(`size ${asked.size} -> 7 (the largest that is in reach from the middle)`);
  const askedWalls = Number(asked.wall_height ?? asked.wallHeight);
  if (askedWalls > 4) notes.push(`walls ${askedWalls} -> 4 high (the highest that is in reach from the middle)`);
  const estimate = (plan) => {
    const m = materials(plan);
    const logsToChop = Math.max(0, m.frame - have.logs) + Math.max(0, Math.ceil((m.planks - have.planks - Math.max(0, have.logs - m.frame) * 4) / 4));
    return 25 + logsToChop * 3.6 + plan.blocks.length * 0.45; // seconds: setup, chopping with an axe, placing
  };
  const shrink = [
    ['battlements', (x) => (x.battlements ? { ...x, battlements: false } : null), 'battlements dropped'],
    ['towerExtra', (x) => (x.towerExtra > 0 ? { ...x, towerExtra: x.towerExtra - 1 } : null), 'towers lowered by one'],
    ['wallHeight', (x) => (x.wallHeight > 2 ? { ...x, wallHeight: x.wallHeight - 1 } : null), 'walls lowered by one'],
    ['size', (x) => (x.size > 5 ? { ...x, size: x.size - 2 } : null), 'made two blocks narrower'],
  ];
  let plan = castle(d);
  // reach first (a block out of reach can never be placed), then time
  for (const why of ['reach', 'time']) {
    const bad = () => (why === 'reach' ? maxReach(plan) > REACH_LIMIT : estimate(plan) > secondsLeft * 0.85);
    for (const [, step, label] of shrink) {
      while (bad()) {
        const next = step(d);
        if (!next) break;
        d = next;
        plan = castle(d);
        notes.push(`${label} (${why === 'reach' ? 'every block must be in reach from the middle' : 'to finish in the time left'})`);
      }
    }
  }
  return { plan, notes, estimateS: Math.round(estimate(plan)) };
}
