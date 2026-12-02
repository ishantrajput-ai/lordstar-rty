// Prints a compact timeline of a run: node scripts/trace-run.js <events.jsonl> [fromSeconds] [toSeconds]
import fs from 'node:fs';

const [file, from = '0', to = '9999'] = process.argv.slice(2);
const lo = Number(from) * 1000;
const hi = Number(to) * 1000;
const events = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
for (const x of events) {
  if (x.t < lo || x.t > hi) continue;
  const s = `${String(Math.round(x.t / 1000)).padStart(4)}s `;
  if (x.type === 'decision') console.log(`${s}DECIDE ${x.source} ${x.action.name}${JSON.stringify(x.action.args)} (${x.latency_ms}ms) ${(x.reason || '').slice(0, 50)}`);
  else if (x.type === 'action_result') console.log(`${s}   -> ok=${x.ok}${x.error ? ` err=${x.error}` : ''} moved=${x.moved_blocks} TOOK=${Math.round(x.duration_ms / 1000)}s ${JSON.stringify(x.inventory_delta)}`);
  else if (x.type === 'stuck') console.log(`${s}   STUCK ${x.signal} -> ${x.recovery}`);
  else if (x.type === 'verification') console.log(`${s}   verify ${x.phase || ''} ${x.verdict} ${x.detail.slice(0, 80)}`);
}
