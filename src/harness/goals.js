// A new instruction from the player, mid-game ("forget the house, build a small castle"). The model reads it and
// proposes a goal, including a castle design (size, wall height, towers, battlements). The harness then decides what is
// really possible: a structure it has a blueprint for, an item it has a recipe for, and a design that fits reach,
// the wood in the bag and the time left. It answers in plain words, saying what it changed and why.
import { castle, cottage, fitCastle, materials } from '../build/blueprint.js';
import { RECIPES, RAW, generic, countOf } from './knowledge.js';
import { HOUSE_PLAN } from '../tasks.js';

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
      + 'The player may write Hinglish: "banao" = build, "ghar" = house, "qila" = castle, "chota" = small, "bada" = big, '
      + '"chhodo" / "rehne do" / "mat banao" = cancel that thing, "wapas" = back to. When the player cancels one thing and asks for '
      + 'another, the goal is the NEW thing. '
      + `Items you can make: ${CRAFTABLE.join(', ')}. If the request is something else, kind "unclear" or structure "other". `
      + 'Reply with JSON only: {"thought": "<one short sentence>", "kind": "structure|item|unclear", "structure": "house|castle|other", '
      + '"item": "...", "size": 5, "wall_height": 3, "towers": true, "battlements": true, "reply": "<one short sentence to the player>"}' },
    { role: 'user', content: `Instruction: "${text}"\nCurrent goal: ${current}\nInventory: ${inv}\nTime left: ${Math.round(secondsLeft)} s` },
  ];
}

// What the player is dropping does not count: "forget the house, build a castle", "castle chhodo, ghar banao".
const DROP_BEFORE = /\b(forget|cancel|stop|skip|instead of|not|no more|don't build|dont build|mat)\s+(?:building\s+|making\s+|doing\s+|with\s+)?(the\s+|a\s+|that\s+)?(\w+)/g;
const DROP_AFTER = /(\w+)\s+(chhodo|chodo|choddo|chhod do|chod do|rehne do|rahne do|mat banao|cancel|nahi)\b/g;
const CASTLE_WORDS = /castle|fort|qila|kila/;
const HOUSE_WORDS = /house|home|hut|ghar|cottage/;

/** The structures the player is explicitly dropping ("castle rehne do" -> castle). */
export function droppedStructures(text) {
  const t = String(text).toLowerCase();
  const out = new Set();
  for (const re of [DROP_BEFORE, DROP_AFTER]) {
    for (const m of t.matchAll(re)) {
      const word = re === DROP_BEFORE ? m[3] : m[1];
      if (CASTLE_WORDS.test(word)) out.add('castle');
      if (HOUSE_WORDS.test(word)) out.add('house');
    }
  }
  return out;
}

/** If the model does not answer in time, a plain reading of the words (so an instruction is never lost). */
export function fallbackParse(text) {
  const t = String(text).toLowerCase().replace(DROP_BEFORE, ' ').replace(DROP_AFTER, ' ');
  if (CASTLE_WORDS.test(t)) return { kind: 'structure', structure: 'castle', size: /big|large|bada/.test(t) ? 7 : 5, thought: 'read from the words' };
  if (HOUSE_WORDS.test(t)) return { kind: 'structure', structure: 'house', thought: 'read from the words' };
  const item = CRAFTABLE.find((k) => t.includes(k.replace('_', ' ')) || t.includes(k));
  if (item) return { kind: 'item', item, thought: 'read from the words' };
  return { kind: 'unclear', thought: 'could not tell what to do' };
}

/**
 * The model's reading, checked against the words. A small model can miss a cancel ("castle rehne do, wapas ghar banao"
 * read as "build the castle", seen live on 2 Dec): if it picked the very structure the player is dropping, or said
 * "unclear" while the words name something we can do, the plain reading of the words wins. Returns {reading, overruled}.
 */
export function checkReading(parsed, text) {
  const words = fallbackParse(text);
  if (!parsed?.kind) return { reading: words, overruled: null };
  if (parsed.kind === 'unclear' && words.kind !== 'unclear') return { reading: words, overruled: 'the model was unsure; read from the words' };
  if (parsed.kind === 'structure' && droppedStructures(text).has(parsed.structure) && words.structure !== parsed.structure) {
    // the player names what to drop and maybe what to do instead; with nothing instead, it is a plain cancel
    const instead = words.kind !== 'unclear' ? words : { kind: 'cancel', structure: parsed.structure, thought: 'the player only cancelled' };
    return { reading: instead, overruled: `the model read "${parsed.structure}", but the player is dropping the ${parsed.structure}` };
  }
  if (words.kind === 'unclear' && droppedStructures(text).size && parsed.kind !== 'structure') {
    return { reading: { kind: 'cancel', structure: [...droppedStructures(text)][0], thought: 'the player only cancelled' }, overruled: null };
  }
  return { reading: parsed, overruled: null };
}

/**
 * Decide what the instruction becomes. Returns {accepted, goal, label, notes, reply}.
 * goal: {type:'structure', name, plan} | {type:'item', item}.
 */
export function decideGoal(parsed, text, { inventory = {}, secondsLeft = Infinity, current = 'the current goal', original = 'the original task' } = {}) {
  const say = (s) => String(s || '').trim();
  const logs = countOf(inventory, 'log');
  const planks = countOf(inventory, 'planks');
  if (parsed?.kind === 'structure' && parsed.structure === 'castle') {
    const { plan, notes, estimateS } = fitCastle(parsed, { have: { logs, planks }, secondsLeft });
    const m = materials(plan);
    const d = plan.design;
    const label = `a ${d.size > 5 ? "big" : "small"} castle ${d.size}x${d.size}: ${d.towerExtra ? 'log towers at the corners' : 'log corner posts'}, walls ${d.wallHeight} high, a gate${d.battlements ? ', battlements' : ''}`;
    const need = `${m.frame} logs for the towers and ${m.planks} planks (${plan.blocks.length} blocks); in the bag: ${logs} logs, ${planks} planks`;
    return { accepted: true, goal: { type: 'structure', name: 'castle', plan }, label, notes, reply: `${say(parsed.reply) || 'Switching to a castle.'} Design: ${label}. Needs ${need}. About ${estimateS} s.` };
  }
  if (parsed?.kind === 'structure' && parsed.structure === 'house') {
    const plan = HOUSE_PLAN; // the task's own house: going back to it counts its milestones (house_walls ... house_door)
    return { accepted: true, goal: { type: 'structure', name: 'house', plan }, label: 'the 5x5 cottage', notes: [], reply: `${say(parsed.reply) || 'Building the cottage.'} Design: the 5x5 cottage (log pillars, windows, pyramid roof, door).` };
  }
  if (parsed?.kind === 'item') {
    const item = generic(parsed.item);
    if (CRAFTABLE.includes(item)) {
      return { accepted: true, goal: { type: 'item', item }, label: `get ${item.replaceAll('_', ' ')}`, notes: [], reply: `${say(parsed.reply) || 'On it.'} New goal: ${item.replaceAll('_', ' ')}.` };
    }
  }
  if (parsed?.kind === 'cancel') {
    // "cancel the castle" with nothing instead: stop that and go back to the task's own goal
    return { accepted: true, cancel: true, goal: null, label: null, notes: [], reply: `Stopped the ${parsed.structure || 'request'}. Back to: ${original}.` };
  }
  return {
    accepted: false,
    goal: null,
    label: null,
    notes: [],
    // honest and short (it is read aloud on the replay): never the model's own reply here, which may promise the impossible
    reply: `I can't do "${String(text).slice(0, 60)}": I have no blueprint or recipe for it. I can build a house or a castle, or craft tools. Still on: ${current}.`,
  };
}

export { castle };
