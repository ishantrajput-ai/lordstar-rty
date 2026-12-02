// Smoke test for skills + planner, no LLM involved: executes the recipe plan for a stone pickaxe step by step
// against a live server and prints what really changed. When a step fails it explores to new terrain and retries,
// like the harness's stuck recovery. Usage: node scripts/skill-smoke.js [target]
import { loadConfig } from '../src/config.js';
import { connectBot } from '../src/bot/connect.js';
import { readState } from '../src/bot/state.js';
import { houseStatus, runSkill } from '../src/bot/skills.js';
import { planFor, describeStep } from '../src/harness/knowledge.js';
import { diffInventory } from '../src/events.js';

const cfg = loadConfig([]);
const target = process.argv[2] || 'stone_pickaxe';
const { bot } = await connectBot({ host: cfg.mcHost, port: cfg.mcPort, version: cfg.mcVersion });
if (target === 'house') bot.lordstarTask = 'house';
const started = Date.now();
const dirs = ['north', 'east', 'south', 'west'];
let d = 0;
let done = false;
for (let round = 0; round < 16; round++) {
  const before = readState(bot);
  const house = houseStatus(bot);
  const plan = planFor(target, before.inventory, { tableNearby: before.nearby_blocks.crafting_table > 0, house });
  if (!plan.length) {
    console.log(`PLAN COMPLETE in ${Math.round((Date.now() - started) / 1000)} s. inventory:`, JSON.stringify(before.inventory), house ? `house ${house.placed}/${house.total}` : '');
    done = true;
    break;
  }
  const step = plan[0];
  const t0 = Date.now();
  const result = await runSkill(bot, step.name, step.args);
  await new Promise((r) => setTimeout(r, 400));
  const after = readState(bot);
  const h = houseStatus(bot);
  console.log(`[${round}] ${describeStep(step)} -> ${JSON.stringify(result)} ${Date.now() - t0}ms delta=${JSON.stringify(diffInventory(before.inventory, after.inventory))}${h && step.name === 'build' ? ` house=${h.placed}/${h.total} frameLeft=${h.frameLeft} plankLeft=${h.plankLeft} doorLeft=${h.doorLeft}` : ''}`);
  if (!result.ok) {
    const dir = dirs[d++ % 4];
    const ex = await runSkill(bot, 'explore', { direction: dir });
    console.log(`    recovery: explore ${dir} -> ${JSON.stringify(ex)}`);
  }
}
bot.quit();
setTimeout(() => process.exit(done ? 0 : 1), 300);
