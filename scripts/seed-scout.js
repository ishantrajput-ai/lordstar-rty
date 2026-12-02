// Scores world seeds for the demo: we want open terrain with easy trees and exposed stone near spawn.
// Usage: node scripts/seed-scout.js 1 2 3 ...   (restarts the local Minecraft server for each seed)
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { connectBot } from '../src/bot/connect.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = loadConfig([]);
const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

for (const seed of process.argv.slice(2)) {
  try {
    execFileSync('bash', [path.join(root, 'server/reset-world.sh'), seed], { stdio: 'pipe' });
    const { bot } = await connectBot({ host: cfg.mcHost, port: cfg.mcPort, version: cfg.mcVersion });
    const exposed = (b) => FACES.some(([x, y, z]) => ['air', 'cave_air'].includes(bot.blockAt(b.position.offset(x, y, z))?.name));
    const ids = (test) => Object.values(bot.registry.blocksByName).filter((b) => test(b.name)).map((b) => b.id);
    const near = (matching, maxDistance, count) => bot.findBlocks({ matching, maxDistance, count, useExtraInfo: exposed });
    const p = bot.entity.position;
    const dist = (v) => Math.round(Math.hypot(v.x - p.x, v.z - p.z));

    const logIds = ids((n) => n.endsWith('_log'));
    const logs = near(logIds, 32, 200);
    const kinds = {};
    for (const v of logs) { const n = bot.blockAt(v).name; kinds[n] = (kinds[n] || 0) + 1; }
    const darkOak = kinds.dark_oak_log || 0;
    const stone = near(ids((n) => n === 'stone'), 40, 100);
    const water = bot.findBlocks({ matching: ids((n) => n === 'water'), maxDistance: 16, count: 100 }).length;
    const below = bot.blockAt(p.offset(0, -1, 0))?.name;
    const nearestStone = stone.length ? Math.min(...stone.map(dist)) : 99;
    const nearestLog = logs.length ? Math.min(...logs.map(dist)) : 99;

    // prefer: logs close, not dark oak, stone close, little water, standing on solid ground
    const score = Math.min(logs.length, 40) - darkOak * 2 + Math.min(stone.length, 40) - nearestStone - nearestLog - water * 0.5 - (below === 'water' ? 100 : 0);
    console.log(JSON.stringify({ seed, score: Math.round(score), logs: logs.length, darkOak, nearestLog, stone: stone.length, nearestStone, water, below, kinds }));
    bot.quit();
    await new Promise((r) => setTimeout(r, 500));
  } catch (e) {
    console.log(JSON.stringify({ seed, error: String(e.message).slice(0, 80) }));
  }
}
process.exit(0);
