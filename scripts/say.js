#!/usr/bin/env node
// Tell the running agent something: `npm run say -- "build a small castle instead"`.
// Prints what the agent understood and what it will do (the harness checks the request against reach, wood and time).
const text = process.argv.slice(2).join(' ').trim();
if (!text) {
  console.error('Usage: npm run say -- "build a small castle instead"');
  process.exit(1);
}
const port = Number(process.env.LORDSTAR_CONTROL_PORT || 3010);
try {
  const res = await fetch(`http://127.0.0.1:${port}/say`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  const out = await res.json();
  if (out.error) throw new Error(out.error);
  console.log(`You:     ${text}`);
  console.log(`Agent:   ${out.reply}`);
  if (out.plan) console.log(`Plan:    ${out.plan}`);
  if (out.notes?.length) console.log(`Checked: ${out.notes.join('; ')}`);
} catch (e) {
  console.error(`No agent is listening on port ${port} (${e.message}). Start a run first.`);
  process.exit(1);
}
