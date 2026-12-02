import fs from 'node:fs';
import path from 'node:path';

/** Append-only writer for runs/<run_id>/events.jsonl (contract: docs/EVENTS.md). */
export class EventLog {
  constructor({ runsDir, runId }) {
    this.runId = runId;
    this.dir = path.join(runsDir, runId);
    fs.mkdirSync(this.dir, { recursive: true });
    this.file = path.join(this.dir, 'events.jsonl');
    // 'wx': refuse to overwrite earlier evidence if this run id already exists
    fs.closeSync(fs.openSync(this.file, 'wx'));
    this.t0 = performance.now();
    this.counts = {};
  }

  now() {
    return Math.round(performance.now() - this.t0);
  }

  emit(type, fields = {}) {
    // run_end is the last line, always: anything a still-running skill reports afterwards is dropped
    if (this.closed) return null;
    if (type === 'run_end') this.closed = true;
    if (type === 'run_start') this.t0 = performance.now(); // contract: t is ms since run_start
    const event = { v: 1, run_id: this.runId, t: type === 'run_start' ? 0 : this.now(), type, ...fields };
    fs.appendFileSync(this.file, JSON.stringify(event) + '\n');
    this.counts[type] = (this.counts[type] || 0) + 1;
    return event;
  }
}

export function diffInventory(before, after) {
  const d = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const n = (after[k] || 0) - (before[k] || 0);
    if (n) d[k] = n;
  }
  return d;
}
