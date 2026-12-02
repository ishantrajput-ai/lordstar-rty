// Shared by BOTH modes so the naive-vs-harness comparison is fair:
// - milestone tracker: judged from the real inventory, never from what the agent claims
// - failure classifier: assigns each bad step to one of the five failure modes

// Inventory milestones (judged from the real inventory) and world milestones (judged from the real blocks).
export const MILESTONES = [
  ['log', (n) => n.some((k) => k.endsWith('_log'))],
  ['planks', (n) => n.some((k) => k.endsWith('_planks'))],
  ['crafting_table', (n) => n.includes('crafting_table')],
  ['wooden_pickaxe', (n) => n.includes('wooden_pickaxe')],
  ['cobblestone', (n) => n.includes('cobblestone')],
  ['stone_pickaxe', (n) => n.includes('stone_pickaxe')],
  ['furnace', (n) => n.includes('furnace')],
  ['iron_ore', (n) => n.includes('raw_iron') || n.includes('iron_ore')],
  ['iron_ingot', (n) => n.includes('iron_ingot')],
  ['iron_pickaxe', (n) => n.includes('iron_pickaxe')],
  // house task: all the wood ready (planks, plus logs for the pillars; blocks already standing count too), then what
  // really stands in the world. `w` = houseStatus(): {total, frameLeft, plankLeft, foundation, walls, roof, door}.
  ['house_materials', (n, inv, w) => w.total !== undefined && woodReady(inv, w)],
  ['house_foundation', (n, inv, w) => Boolean(w.foundation)],
  ['house_walls', (n, inv, w) => Boolean(w.walls)],
  ['house_roof', (n, inv, w) => Boolean(w.roof)],
  ['house_door', (n, inv, w) => Boolean(w.door)],
];
export const CORE_SIX = MILESTONES.slice(0, 6).map(([name]) => name);

const sum = (inv, suffix) => Object.entries(inv).filter(([k]) => k.endsWith(suffix)).reduce((a, [, v]) => a + v, 0);
/** The builder's rule (src/build/builder.js PART_OK): pillars are logs, walls and roof are planks; neither stands in for the other. */
export const woodReady = (inv, w) => sum(inv, '_log') >= (w.frameLeft || 0) && sum(inv, '_planks') >= (w.plankLeft || 0);

export class MilestoneTracker {
  /** @param {string[]} core the milestones that complete the task (default: the stone-pickaxe ladder) */
  constructor(core = CORE_SIX) {
    this.core = core;
    this.reached = new Set();
  }

  /**
   * Returns names newly reached given the current inventory map and, for build tasks, the real world:
   * world = houseStatus() (see src/bot/skills.js).
   */
  update(inventory, world = {}) {
    const names = Object.keys(inventory).filter((k) => inventory[k] > 0);
    const fresh = [];
    for (const [name, test] of MILESTONES) {
      if (!this.reached.has(name) && test(names, inventory, world)) {
        this.reached.add(name);
        fresh.push(name);
      }
    }
    return fresh;
  }

  coreDone() {
    return this.core.every((m) => this.reached.has(m));
  }

  /** The first core milestone not reached yet. */
  next() {
    return this.core.find((m) => !this.reached.has(m)) || null;
  }
}

const PERCEPTION_ERRORS = new Set(['no_block_nearby', 'missing_ingredients', 'no_crafting_table', 'not_in_inventory', 'unknown_item']);

export class FailureClassifier {
  constructor() {
    this.recentKeys = [];
    this.recentChanged = [];
    this.sinceMilestone = 0;
  }

  /**
   * @param {object} s {action, result:{ok,error}, inventoryDelta, movedBlocks, latencyMs, gotMilestone}
   * @returns {{mode:string, detail:string}[]}
   */
  classify(s) {
    const out = [];
    const key = `${s.action.name}:${JSON.stringify(s.action.args || {})}`;
    this.recentKeys.push(key);
    if (this.recentKeys.length > 3) this.recentKeys.shift();

    const changed = Object.keys(s.inventoryDelta || {}).length > 0 || (s.movedBlocks || 0) >= 1;
    this.recentChanged.push(changed);
    if (this.recentChanged.length > 3) this.recentChanged.shift();

    if (s.latencyMs > 8000) out.push({ mode: 'latency_stall', detail: `decision took ${s.latencyMs} ms` });

    if (s.result.ok && !changed) {
      out.push({ mode: 'no_effect_action', detail: 'reported ok but inventory and position are unchanged' });
    } else if (!s.result.ok && PERCEPTION_ERRORS.has(s.result.error)) {
      out.push({ mode: 'perception_error', detail: `believed action was possible, but: ${s.result.error}` });
    }

    const looped = this.recentKeys.length === 3 && this.recentKeys.every((k) => k === key) && this.recentChanged.every((c) => !c);
    if (looped) out.push({ mode: 'memory_loop', detail: `repeated ${key} 3 times with no effect` });

    if (s.gotMilestone) this.sinceMilestone = 0;
    else {
      this.sinceMilestone++;
      if (this.sinceMilestone % 10 === 0) out.push({ mode: 'no_progress', detail: `${this.sinceMilestone} steps without a new milestone` });
    }
    return out;
  }
}
