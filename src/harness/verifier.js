// Verification, both sides of every action:
//  precheck  - is this action even possible right now? (rejects futile actions BEFORE they cost game time)
//  postcheck - did it actually change the world the way it should? (never trust the skill's own "ok")
import { RECIPES, RAW, generic, countOf, hasAnyTool, toolFor, recipeText, describeStep, planFor, MAX_COLLECT } from './knowledge.js';
import { EMPTY_HOUSE, HOUSE_NEED } from '../tasks.js';
import { woodReady } from '../classifier.js';

export const actionKey = (a) => `${a.name}:${JSON.stringify(a.args || {})}`;

export function precheck(action, { inv, tableNearby, registry, forbidden = new Set(), plan = null, knowledge = true, house = null }) {
  const key = actionKey(action);
  if (forbidden.has(key)) {
    return { ok: false, reason: `${key} already failed with no effect recently; choose something different` };
  }
  const a = action.args || {};

  if (action.name === 'craft') {
    if (!knowledge) return { ok: true }; // ablation: no recipe knowledge
    const g = generic(a.item);
    const r = RECIPES[g];
    if (!r) return { ok: false, reason: `I don't know how to craft "${a.item}". Craftable: ${Object.keys(RECIPES).join(', ')}` };
    const times = Math.max(1, Math.ceil((Number(a.count) || 1) / r.yields));
    const missing = Object.entries(r.needs)
      .filter(([ing, n]) => countOf(inv, ing) < n * times)
      .map(([ing, n]) => `${ing} ${countOf(inv, ing)}/${n * times}`);
    if (missing.length) return { ok: false, reason: `missing ingredients for ${g}: ${missing.join(', ')}`, lesson: `Recipe: ${recipeText(g)}. Check the ingredients before crafting.` };
    if (r.table && !tableNearby) return { ok: false, reason: `${g} needs a crafting table nearby; place one first`, lesson: `${g} can only be crafted next to a placed crafting table.` };
    return { ok: true };
  }

  if (action.name === 'collect') {
    const g = generic(a.block);
    if (!knowledge) return registry?.blocksByName?.[String(a.block || '').toLowerCase()] || RAW[g] ? { ok: true } : { ok: false, reason: `unknown block "${a.block}"` };
    // Redundancy: verification asks "did it work?", not "was it needed?". If the plan has no collect step for this
    // resource, we already hold enough of it and gathering more only burns time (seen live: 23 logs hoarded).
    if (RAW[g] && plan && plan.length && !plan.some((st) => st.name === 'collect' && generic(st.args.block) === g)) {
      return {
        ok: false,
        reason: `you already have enough ${g} for the plan; do the next step instead: ${describeStep(plan[0])}`,
        lesson: `Do not collect more ${g} than the plan needs; once materials are enough, follow the plan's next step.`,
      };
    }
    const tools = toolFor(g);
    if (tools && !hasAnyTool(inv, tools)) {
      return { ok: false, reason: `mining ${a.block} needs ${tools[0]} first (you have none)`, lesson: `Mining ${RAW[g].block} needs a ${tools[0]} in the inventory; without it nothing is dropped.` };
    }
    if (!RAW[g] && !registry?.blocksByName?.[String(a.block || '').toLowerCase()]) {
      return { ok: false, reason: `unknown block "${a.block}"` };
    }
    return { ok: true };
  }

  if (action.name === 'build') {
    if (!/house|hut|home|shelter|cottage|castle|fort|tower|structure|building/.test(String(a.item || '').toLowerCase())) return { ok: false, reason: `I can only build the structure of the current goal (a house or a castle), not "${a.item}"` };
    const wood = countOf(inv, 'planks') + countOf(inv, 'log');
    const h = house || EMPTY_HOUSE;
    const structureLeft = h.frameLeft + h.plankLeft;
    if (structureLeft === 0 && h.doorLeft > 0 && countOf(inv, 'door') < 1) {
      return { ok: false, reason: `the house stands; only the door is missing: craft a door first. Next: ${plan?.[0] ? describeStep(plan[0]) : 'craft(door)'}` };
    }
    if (structureLeft > 0 && wood < 1) return { ok: false, reason: 'you have no wood blocks; collect logs and craft planks first', lesson: 'build(house) uses planks and logs from the inventory; get the wood before building.' };
    if (!knowledge) return { ok: true };
    if (structureLeft > 0 && !woodReady(inv, h)) {
      const ready = countOf(inv, 'planks') + Math.min(countOf(inv, 'log'), h.frameLeft);
      return {
        ok: false,
        reason: `the house still needs ${structureLeft} blocks (${h.frameLeft} logs for the pillars, ${h.plankLeft} planks) and you have ${ready} ready; get all the wood first so it is built in one go. Next: ${plan?.[0] ? describeStep(plan[0]) : 'collect(log)'}`,
        lesson: `Gather all the wood (${HOUSE_NEED.frame} pillar logs + ${HOUSE_NEED.planks} planks) before build(house); a half-built house wastes trips.`,
      };
    }
    return { ok: true };
  }

  if (action.name === 'place') {
    if (countOf(inv, a.block) < 1) return { ok: false, reason: `you have no ${a.block} to place; craft it first`, lesson: `place() only works with a block already in the inventory; craft it first.` };
    // Carry the table to where it is needed: if the plan first goes mining with a tool (stone, ore) and only then
    // places the table, placing it here leaves it behind (seen live: a second table, 40 s lost).
    if (knowledge && generic(a.block) === 'crafting_table' && plan?.length) {
      const at = plan.findIndex((st) => st.name === 'place' && generic(st.args.block) === 'crafting_table');
      const mine = plan.slice(0, Math.max(0, at)).find((st) => st.name === 'collect' && RAW[generic(st.args.block)]?.tools);
      if (at > 0 && mine) {
        return {
          ok: false,
          reason: `carry the crafting table: ${describeStep(mine)} first, then place it next to the stone`,
          lesson: 'Carry the crafting table to the mining spot and place it there; placing it before walking away leaves it behind.',
        };
      }
    }
    return { ok: true };
  }
  return { ok: true };
}

/**
 * Action repair: the model picked the right KIND of move but a wrong detail. Instead of a veto (which costs another
 * model call), fix the detail and say so. Only repairs that cannot change the intent:
 *  - planks of a wood species we do not hold -> planks of the species we do hold (any planks work in every recipe)
 *  - a gather/craft count smaller than the plan needs -> the plan's count (one trip instead of several)
 *  - a gather count bigger than the plan's first trip when an axe comes next -> the first trip's count
 *    (chop a few logs by hand, make the axe, chop the rest twice as fast)
 *  - planks that would eat the logs the house keeps whole for its corner pillars -> the plan's count
 * @returns {null | {action, note}}
 */
export function repair(action, { inv = {}, plan = [] } = {}) {
  const a = { ...(action.args || {}) };
  const notes = [];
  if (action.name === 'craft' && generic(a.item) === 'planks') {
    // the craft skill turns every kind of log into planks, so count all the wood, whatever its species
    const said = String(a.item || 'planks').toLowerCase().trim().replace(/\s+/g, '_');
    const species = said.endsWith('_planks') ? said.slice(0, -'_planks'.length) : null;
    const allLogs = Object.entries(inv).filter(([k]) => k.endsWith('_log')).reduce((n, [, v]) => n + v, 0);
    if (species && !(inv[`${species}_log`] > 0) && allLogs > 0) {
      a.item = 'planks';
      notes.push(`${said} -> planks from the wood you hold (no ${species}_log)`);
    }
    const step = plan.find((st) => st.name === 'craft' && generic(st.args.item) === 'planks');
    const asked = Number(a.count) || 1;
    const want = step ? Math.min(step.args.count, allLogs * 4) : 0;
    if (want > asked) {
      notes.push(`count ${asked} -> ${want} (the plan needs ${step.args.count} planks)`);
      a.count = want;
    } else if (step && asked > step.args.count && plan.some((st) => st.name === 'build') && allLogs * 4 > step.args.count) {
      notes.push(`count ${asked} -> ${step.args.count} (the other logs stay whole for the corner pillars)`);
      a.count = step.args.count;
    } else if (allLogs > 0 && asked > allLogs * 4) {
      notes.push(`count ${asked} -> ${allLogs * 4} (${allLogs} logs make ${allLogs * 4})`);
      a.count = allLogs * 4;
    }
  }
  if (action.name === 'collect' && generic(a.block) === 'log' && !hasAnyTool(inv, ['wooden_axe', 'stone_axe', 'iron_axe'])) {
    // The plan makes the axe from what is already in the bag (only crafting/placing before it), and only then chops:
    // chopping everything by hand first is the slow way round. Make the axe now (its sub-steps are completed after).
    const ax = plan.findIndex((st) => st.name === 'craft' && generic(st.args.item) === 'wooden_axe');
    const chop = plan.findIndex((st) => st.name === 'collect' && generic(st.args.block) === 'log');
    if (ax >= 0 && (chop < 0 || ax < chop) && plan.slice(0, ax).every((st) => st.name === 'craft' || st.name === 'place')) {
      return { action: { name: 'craft', args: { item: 'wooden_axe', count: 1 } }, note: `collect(log, ${Number(a.count) || 1}) by hand -> make the wooden axe first (the plan has the wood for it; it chops twice as fast)` };
    }
  }
  if (action.name === 'collect' && RAW[generic(a.block)]) {
    const step = plan.find((st) => st.name === 'collect' && generic(st.args.block) === generic(a.block));
    const asked = Number(a.count) || 1;
    const want = step ? Math.min(step.args.count, MAX_COLLECT) : 0;
    const axeNext = generic(a.block) === 'log' && plan.some((st) => st.name === 'craft' && generic(st.args.item) === 'wooden_axe');
    if (want > asked) {
      notes.push(`count ${asked} -> ${want} (the plan needs ${step.args.count}; one trip instead of ${want - asked + 1})`);
      a.count = want;
    } else if (step && axeNext && asked > step.args.count) {
      notes.push(`count ${asked} -> ${step.args.count} (axe first: the other logs then chop twice as fast)`);
      a.count = step.args.count;
    }
  }
  return notes.length ? { action: { name: action.name, args: a }, note: notes.join('; ') } : null;
}

/**
 * Intent completion: the model asked for an item we can make RIGHT NOW from what we hold, but skipped sub-steps
 * (sticks first, a table placed first). A person just does the sub-steps; so does the harness, instead of a veto
 * and another model call. Only crafting and placing from the inventory: never gathering, never walking.
 * @returns {null | {name,args}[]} the ordered steps, ending with the requested item
 */
export function completeIntent(action, { inv = {}, tableNearby = false, plan = null } = {}) {
  let target = null;
  if (action.name === 'craft') target = generic(action.args?.item);
  if (action.name === 'place' && generic(action.args?.block) === 'crafting_table' && countOf(inv, 'crafting_table') < 1) target = 'crafting_table';
  if (!target || !RECIPES[target]) return null;
  const onlyCrafting = (list) => list.every((st) => st.name === 'craft' || st.name === 'place');
  // The plan already orders the table visit (e.g. the door before the axe, so the door gets planks of one wood):
  // when the wanted item is in it behind craft/place steps only, follow the plan's order up to it.
  const at = plan ? plan.findIndex((st) => st.name === 'craft' && generic(st.args.item) === target) : -1;
  if (at >= 1 && onlyCrafting(plan.slice(0, at + 1))) {
    const chain = plan.slice(0, at + 1).map((st) => ({ name: st.name, args: { ...st.args } }));
    // asked to PLACE the table: the chain ends with placing it, not just crafting it
    if (action.name === 'place') chain.push({ name: 'place', args: { block: 'crafting_table' } });
    return chain;
  }
  const steps = planFor(target, inv, { tableNearby });
  if (action.name === 'place') steps.push({ name: 'place', args: { block: 'crafting_table' } });
  if (steps.length < 2 || !onlyCrafting(steps)) return null;
  return steps.map((st) => ({ name: st.name, args: { ...st.args } }));
}

function gained(before, after) {
  const out = {};
  for (const [k, n] of Object.entries(after)) if (n > (before[k] || 0)) out[k] = n - (before[k] || 0);
  return out;
}

export function postcheck(action, before, after, result, movedBlocks, house = null) {
  const a = action.args || {};
  const g = gained(before.inventory, after.inventory);
  const gainedText = Object.entries(g).map(([k, n]) => `${k} x${n}`).join(', ');

  if (action.name === 'build' && house) {
    // judged from the blocks that really stand in the world, not from the skill's answer
    const gainedBlocks = house.after - house.before;
    if (house.total && house.after >= house.total) return { verdict: 'effective', detail: `house complete: ${house.after}/${house.total} blocks verified in the world` };
    if (gainedBlocks > 0) return { verdict: 'partial', detail: `placed ${gainedBlocks} blocks (${house.after}/${house.total}); ${result.error || 'not finished'}` };
    return { verdict: 'no_effect', detail: `no new house blocks: ${result.error || 'nothing placed'}`, lesson: 'build(house) placed nothing; check planks and that the site is reachable.' };
  }
  // the inventory decides, not the skill's answer: a craft can make 52 planks and still report an error
  const anyGain = Object.keys(g).length > 0;
  if (!result.ok && !(anyGain && (action.name === 'collect' || action.name === 'craft'))) return { verdict: 'no_effect', detail: `failed: ${result.error}` };

  if (action.name === 'collect') {
    const want = generic(a.block);
    const got = Object.entries(g).filter(([k]) => generic(k) === want).reduce((n, [, v]) => n + v, 0);
    const asked = Math.max(1, Number(a.count) || 1);
    // fewer than asked is progress, not success (the plan and the stuck ladder must see the difference)
    if (got > 0 && got < asked && !result.ok) return { verdict: 'partial', detail: `collected ${got} of ${asked} ${want}: ${result.error}` };
    if (got > 0) return { verdict: 'effective', detail: `collected ${gainedText}${got < asked ? ` (${got} of ${asked})` : ''}` };
    if (gainedText) return { verdict: 'partial', detail: `expected ${want} but got ${gainedText}`, lesson: `collect(${a.block}) can return unrelated items (${gainedText}); judge by inventory, not by "ok".` };
    return { verdict: 'no_effect', detail: `nothing collected for ${a.block}`, lesson: `collect(${a.block}) may do nothing when no ${a.block} is reachable; explore to new terrain.` };
  }
  if (action.name === 'craft') {
    const want = generic(a.item);
    const made = countOf(after.inventory, want) - countOf(before.inventory, want);
    if (made <= 0) return { verdict: 'no_effect', detail: `${want} count did not increase` };
    return result.ok ? { verdict: 'effective', detail: `crafted ${made} ${want}` } : { verdict: 'partial', detail: `crafted ${made} ${want}, then: ${result.error}` };
  }
  if (action.name === 'place') {
    return countOf(after.inventory, a.block) < countOf(before.inventory, a.block)
      ? { verdict: 'effective', detail: `placed ${a.block}` }
      : { verdict: 'no_effect', detail: `${a.block} was not placed` };
  }
  if (action.name === 'explore') {
    if (movedBlocks >= 5) return { verdict: 'effective', detail: `moved ${movedBlocks} blocks` };
    if (movedBlocks >= 1) return { verdict: 'partial', detail: `only moved ${movedBlocks} blocks` };
    return { verdict: 'no_effect', detail: 'did not move' };
  }
  return { verdict: 'no_effect', detail: 'unknown action' };
}
