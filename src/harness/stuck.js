// Stuck detection and an escalating recovery ladder. All code, no LLM: a model that is stuck cannot be
// trusted to notice that it is stuck.
const DIRECTIONS = ['north', 'east', 'south', 'west'];

export class StuckDetector {
  constructor() {
    this.hist = [];
    this.level = 0;
    this.dirIdx = 0;
    this.banned = new Map(); // action key -> last step it is banned
  }

  /** Keys currently banned (repeatedly useless). */
  forbidden(step) {
    return new Set([...this.banned].filter(([, until]) => until >= step).map(([k]) => k));
  }

  nextDirection() {
    return DIRECTIONS[this.dirIdx++ % DIRECTIONS.length];
  }

  /** @returns {null | {signal:string, recovery:'forbid_and_hint'|'explore_reflex'|'follow_plan'}} */
  record({ step, key, verdict, invChanged, pos, milestone }) {
    this.hist.push({ key, verdict, invChanged, pos });
    if (this.hist.length > 6) this.hist.shift();

    if (milestone || (verdict === 'effective' && invChanged)) {
      this.level = 0;
      return null;
    }
    const h = this.hist;
    const last2 = h.slice(-2);
    let signal = null;
    if (last2.length === 2 && last2[0].key === last2[1].key && last2.every((x) => x.verdict !== 'effective')) {
      signal = 'repeat_no_effect';
      this.banned.set(key, step + 4);
    } else if (h.length >= 4 && h.slice(-4).every((x) => !x.invChanged)) {
      signal = 'idle_4_steps';
    } else if (h.length >= 3 && h.slice(-3).every((x) => !x.invChanged && dist(x.pos, h.at(-1).pos) < 1)) {
      signal = 'position_frozen';
    }
    if (!signal) return null;
    this.level++;
    const recovery = this.level === 1 ? 'forbid_and_hint' : this.level === 2 ? 'explore_reflex' : 'follow_plan';
    if (this.level >= 3) this.level = 0;
    return { signal, recovery };
  }
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
