/** Structured world state, read straight from the game API (no screenshots). */

export function inventoryMap(bot) {
  const inv = {};
  for (const it of bot.inventory.items()) inv[it.name] = (inv[it.name] || 0) + it.count;
  return inv;
}

const WATCH = {
  log: (n) => n.endsWith('_log'),
  stone: (n) => n === 'stone',
  coal_ore: (n) => n === 'coal_ore',
  iron_ore: (n) => n === 'iron_ore',
  water: (n) => n === 'water',
  crafting_table: (n) => n === 'crafting_table',
  furnace: (n) => n === 'furnace',
};

export function nearbyBlocks(bot, radius = 16) {
  const out = {};
  for (const [label, test] of Object.entries(WATCH)) {
    const ids = Object.values(bot.registry.blocksByName)
      .filter((b) => test(b.name))
      .map((b) => b.id);
    out[label] = bot.findBlocks({ matching: ids, maxDistance: radius, count: 64 }).length;
  }
  return out;
}

export function readState(bot) {
  const p = bot.entity.position;
  return {
    pos: { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, z: Math.round(p.z * 10) / 10 },
    health: Math.round(bot.health ?? 20),
    food: Math.round(bot.food ?? 20),
    inventory: inventoryMap(bot),
    nearby_blocks: nearbyBlocks(bot),
  };
}

export function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
