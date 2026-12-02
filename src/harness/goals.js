// A new instruction from the player, mid-game ("forget the house, build a small castle"). The model reads it and
// proposes a goal, including a castle design (size, wall height, towers, battlements). The harness then decides what is
// really possible: a structure it has a blueprint for, an item it has a recipe for, and a design that fits reach,
// the wood in the bag and the time left. It answers in plain words, saying what it changed and why.
import { castle, cottage, fitCastle, materials } from '../build/blueprint.js';
import { RECIPES, RAW, generic, countOf } from './knowledge.js';

export const CRAFTABLE = [...Object.keys(RECIPES), ...Object.keys(RAW)];

export const GOAL_SCHEMA = {
  type: 'object',
  properties: {
    thought: { type: 'string' },
    kind: { type: 'string', enum: ['structure', 'item', 'unclear'] },
    structure: { type: 'string', enum: ['house', 'castle', 'other'] },
    item: { type: 'string' },
    size: { type: 'integer' },
    wall_height: { type: 'integer' },
    towers: { type: 'boolean' },
    battlements: { type: 'boolean' },
    reply: { type: 'string' },
  },
  required: ['thought', 'kind'],
};

export function goalPrompt(text, { inventory, secondsLeft, current }) {
  const inv = Object.entries(inventory).map(([k, v]) => `${k} x${v}`).join(', ') || 'empty';
  return [
    { role: 'system', content: 'You control a Minecraft player. The player just gave you a new instruction mid-game. Turn it into ONE goal. '
      + 'Structures you can build: "house" (a 5x5 wooden cottage with a door) or "castle" (a small wooden castle: corner towers, walls, '
      + 'a gate, battlements; you choose size 5 or 7, wall_height 2-4, towers and battlements true/false; "small" means size 5). '
      + `Items you can make: ${CRAFTABLE.join(', ')}. If the request is something else, kind "unclear" or structure "other". `
      + 'Reply with JSON only: {"thought": "<one short sentence>", "kind": "structure|item|unclear", "structure": "house|castle|other", '
      + '"item": "...", "size": 5, "wall_height": 3, "towers": true, "battlements": true, "reply": "<one short sentence to the player>"}' },
    { role: 'user', content: `Instruction: "${text}"\nCurrent goal: ${current}\nInventory: ${inv}\nTime left: ${Math.round(secondsLeft)} s` },
  ];
}

/** If the model does not answer in time, a plain reading of the words (so an instruction is never lost). */
export function fallbackParse(text) {
  const t = String(text).toLowerCase();
  if (/castle|fort|qila|kila/.test(t)) return { kind: 'structure', structure: 'castle', size: /big|large|bada/.test(t) ? 7 : 5, thought: 'read from the words' };
  if (/house|home|hut|ghar|cottage/.test(t)) return { kind: 'structure', structure: 'house', thought: 'read from the words' };
  const item = CRAFTABLE.find((k) => t.includes(k.replace('_', ' ')) || t.includes(k));
  if (item) return { kind: 'item', item, thought: 'read from the words' };
  return { kind: 'unclear', thought: 'could not tell what to do' };
}

/**
 * Decide what the instruction becomes. Returns {accepted, goal, label, notes, reply}.
 * goal: {type:'structure', name, plan} | {type:'item', item}.
 */
export function decideGoal(parsed, text, { inventory = {}, secondsLeft = Infinity } = {}) {
  const say = (s) => String(s || '').trim();
  const logs = countOf(inventory, 'log');
  const planks = countOf(inventory, 'planks');
  if (parsed?.kind === 'structure' && parsed.structure === 'castle') {
    const { plan, notes, estimateS } = fitCastle(parsed, { have: { logs, planks }, secondsLeft });
    const m = materials(plan);
    const d = plan.design;
    const label = `a small castle ${d.size}x${d.size}: ${d.towerExtra ? 'log towers at the corners' : 'log corner posts'}, walls ${d.wallHeight} high, a gate${d.battlements ? ', battlements' : ''}`;
    const need = `${m.frame} logs for the towers and ${m.planks} planks (${plan.blocks.length} blocks); in the bag: ${logs} logs, ${planks} planks`;
    return { accepted: true, goal: { type: 'structure', name: 'castle', plan }, label, notes, reply: `${say(parsed.reply) || 'Switching to a castle.'} Design: ${label}. Needs ${need}. About ${estimateS} s.` };
  }
  if (parsed?.kind === 'structure' && parsed.structure === 'house') {
    const plan = cottage({ width: 5, depth: 5, height: 3 });
    return { accepted: true, goal: { type: 'structure', name: 'house', plan }, label: 'the 5x5 cottage', notes: [], reply: `${say(parsed.reply) || 'Building the cottage.'} Design: the 5x5 cottage (log pillars, windows, pyramid roof, door).` };
  }
  if (parsed?.kind === 'item') {
    const item = generic(parsed.item);
    if (CRAFTABLE.includes(item)) {
      return { accepted: true, goal: { type: 'item', item }, label: `get ${item.replaceAll('_', ' ')}`, notes: [], reply: `${say(parsed.reply) || 'On it.'} New goal: ${item.replaceAll('_', ' ')}.` };
    }
  }
  const what = parsed?.structure === 'other' || parsed?.kind === 'item' ? `"${text}"` : 'that';
  return {
    accepted: false,
    goal: null,
    label: null,
    notes: [],
    reply: `I can't do ${what} yet. I can build a house or a small castle, or make: ${CRAFTABLE.map((k) => k.replaceAll('_', ' ')).join(', ')}. Carrying on with the current goal.`,
  };
}

export { castle };
