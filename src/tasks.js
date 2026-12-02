// The goals an agent can be given. Both modes get the same task text, actions and scoring; the harness
// additionally gets a plan computed from the task's target.
import { cottage, materials } from './build/blueprint.js';

export const HOUSE_PLAN = cottage({ width: 5, depth: 5, height: 3 });
/** {frame, planks, doors, blocks, logs}: 12 frame logs, 66 planks, 1 door, 79 blocks, 29 logs to chop */
export const HOUSE_NEED = materials(HOUSE_PLAN);
export const DOOR_PLANKS = 6; // one craft = 6 planks of ONE wood species -> 3 doors

export const TASKS = {
  pickaxe: {
    goalText:
      'Progress as far as you can through this ladder: get logs, make planks, make a crafting table, make a wooden pickaxe, ' +
      'mine cobblestone, make a stone pickaxe, make a furnace.',
    core: ['log', 'planks', 'crafting_table', 'wooden_pickaxe', 'cobblestone', 'stone_pickaxe'],
    target: 'stone_pickaxe',
    actions: ['collect', 'craft', 'place', 'explore'],
  },
  house: {
    goalText:
      'Build a wooden cottage: 5x5, walls 3 high with log pillars at the corners, three windows, a pyramid roof and a door. ' +
      `It takes ${HOUSE_NEED.frame} logs for the pillars, ${HOUSE_NEED.planks} planks for the walls and roof (one log crafts into 4 planks) ` +
      `and an oak_door (${DOOR_PLANKS} planks of one wood, crafted at a crafting table). ` +
      'Get the wood, craft the door, then call build(house): it builds as much as your materials allow and hangs the door last.',
    core: ['log', 'planks', 'house_materials', 'house_walls', 'house_roof', 'house_door'],
    target: 'house',
    actions: ['collect', 'craft', 'place', 'explore', 'build'],
  },
};

export function taskFor(name) {
  const t = TASKS[name || 'pickaxe'];
  if (!t) throw new Error(`unknown task "${name}" (known: ${Object.keys(TASKS).join(', ')})`);
  return t;
}

/** What still has to be placed for a blueprint that has not been started (any structure, not only the house). */
export function emptyStatus(plan) {
  const m = materials(plan);
  return { structure: plan.kind ?? 'house', placed: 0, total: m.blocks, frameLeft: m.frame, plankLeft: m.planks, doorLeft: m.doors, foundation: false, walls: false, roof: false, door: false, origin: null };
}

/** What still has to be placed when no house has been started. */
export const EMPTY_HOUSE = Object.freeze({
  placed: 0,
  total: HOUSE_NEED.blocks,
  frameLeft: HOUSE_NEED.frame,
  plankLeft: HOUSE_NEED.planks,
  doorLeft: HOUSE_NEED.doors,
  foundation: false,
  walls: false,
  roof: false,
  door: false,
  origin: null,
});
