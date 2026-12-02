// Playtest report: what a game developer wants after an update, read ONLY from the run's event log.
// The AI + harness plays the build; this turns its log into findings: did the goal work, where did play get stuck,
// which actions failed and why, what the world really contains, how fast the agent decided. Nothing is invented:
// every line points at an event (time and step).

const clock = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const act = (a) => (a ? `${a.name}(${Object.values(a.args || {}).join(', ')})` : '?');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** @param {object[]} events one run's events.jsonl, in file order */
export function playtestReport(events) {
  const start = events.find((e) => e.type === 'run_start') || {};
  const end = events.find((e) => e.type === 'run_end') || null;
  const decisions = events.filter((e) => e.type === 'decision');
  const results = events.filter((e) => e.type === 'action_result');
  const posAt = new Map(events.filter((e) => e.type === 'state').map((e) => [e.step, e.pos]));
  const where = (step) => {
    const p = posAt.get(step);
    return p ? ` at (${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)})` : '';
  };
  const findings = [];
  const add = (severity, t, step, title, detail) => findings.push({ severity, t, step, title, detail });

  for (const e of events.filter((x) => x.type === 'stuck')) {
    add('high', e.t, e.step, `Play got stuck${where(e.step)}`, `${e.signal.replaceAll('_', ' ')}; the harness recovered by ${e.recovery.replaceAll('_', ' ')}`);
  }
  const failed = new Map();
  for (const r of results) {
    if (r.ok || ['interrupted', 'deadline'].includes(r.error)) continue;
    const key = `${r.action.name}: ${r.error}`;
    if (!failed.has(key)) failed.set(key, { first: r, n: 0 });
    failed.get(key).n++;
  }
  for (const [key, { first, n }] of failed) {
    add(/unreachable|no_space|no_block/.test(key) ? 'medium' : 'low', first.t, first.step, `Action failed: ${key}${n > 1 ? ` (${n}x)` : ''}`, `first seen on ${act(first.action)}${where(first.step)}`);
  }
  for (const r of results.filter((x) => x.ok && x.duration_ms > 45000)) {
    add('low', r.t, r.step, `Slow: ${act(r.action)} took ${Math.round(r.duration_ms / 1000)} s`, `moved ${r.moved_blocks} blocks; check resource density or pathing${where(r.step)}`);
  }
  const blocked = events.filter((e) => e.type === 'verification' && e.phase === 'pre');
  for (const b of blocked.slice(0, 5)) add('info', b.t, b.step, 'Harness blocked a futile move before it ran', b.detail);
  for (const d of decisions.filter((x) => x.repaired).slice(0, 5)) add('info', d.t, d.step, `Harness repaired ${act(d.repaired.from)} -> ${act(d.action)}`, d.repaired.note);
  const order = { high: 0, medium: 1, low: 2, info: 3 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || a.t - b.t);

  const builds = results.filter((r) => r.built);
  const built = builds.at(-1)?.built || null;
  const instructions = events.filter((e) => e.type === 'instruction');
  const goalNow = [...instructions].reverse().find((e) => e.accepted && e.goal)?.goal;
  const task = start.task === 'house' ? 'build a 5x5 cottage' : 'craft a stone pickaxe';
  const llm = decisions.filter((d) => d.source === 'llm');
  const meanLatency = llm.length ? Math.round(llm.reduce((n, d) => n + d.latency_ms, 0) / llm.length) : null;
  const ahead = decisions.filter((d) => d.think_ahead).length;
  const passed = end?.reason === 'completed';

  const summary = {
    run_id: start.run_id,
    synthetic: Boolean(start.synthetic),
    agent: start.mode === 'naive' ? 'model alone' : 'model + Lordstar harness',
    model: start.model,
    world: `Minecraft 1.20.4, seed ${start.seed}`,
    task,
    goal: goalNow || task,
    verdict: !end ? 'UNFINISHED' : passed ? 'PASS' : 'FAIL',
    ending: end?.reason ?? 'still running',
    time: end ? clock(end.elapsed_ms) : null,
    time_limit_s: start.time_limit_s,
    steps: decisions.length,
    built,
    milestones: events.filter((e) => e.type === 'milestone').map((e) => ({ name: e.name, at: clock(e.t) })),
    instructions: instructions.map((e) => ({ at: clock(e.t), text: e.text, accepted: e.accepted, reply: e.reply, latency_ms: e.latency_ms })),
    decision_latency_ms: meanLatency,
    decided_while_moving: ahead,
    model_decisions: llm.length,
    findings,
  };
  return { summary, markdown: toMarkdown(summary), html: toHtml(summary) };
}

function toMarkdown(s) {
  const lines = [
    `# Playtest report: ${s.verdict}`,
    s.synthetic ? '**SYNTHETIC DATA**' : null,
    `${s.agent} · ${s.model} · ${s.world}`,
    '',
    `- Goal: ${s.goal}${s.goal !== s.task ? ` (changed mid-game; started as: ${s.task})` : ''}`,
    `- Result: ${s.ending}${s.time ? ` in ${s.time}` : ''} (limit ${s.time_limit_s} s), ${s.steps} decisions`,
    s.built ? `- Verified in the world: ${s.built.placed}/${s.built.total} blocks` : null,
    s.decision_latency_ms !== null ? `- Model: ${s.model_decisions} decisions, mean ${(s.decision_latency_ms / 1000).toFixed(1)} s, ${s.decided_while_moving} decided while the body was moving` : null,
    '',
    ...(s.instructions.length ? ['## Player instructions', ...s.instructions.map((i) => `- ${i.at} "${i.text}" -> ${i.accepted ? 'taken' : 'not taken'}: ${i.reply}`), ''] : []),
    '## Findings for the developer',
    ...(s.findings.length ? s.findings.map((f) => `- **${f.severity}** ${clock(f.t)} (step ${f.step}) ${f.title}: ${f.detail}`) : ['- none: the goal was reached with no failed action and no stuck point']),
    '',
    '## Milestones',
    ...s.milestones.map((m) => `- ${m.at} ${m.name}`),
  ];
  return lines.filter((l) => l !== null).join('\n') + '\n';
}

function toHtml(s) {
  const sev = { high: '#ff6b6b', medium: '#ffb454', low: '#9aa0a6', info: '#6cb6ff' };
  const row = (f) => `<li><span class="sev" style="background:${sev[f.severity]}">${f.severity}</span><b>${esc(f.title)}</b><time>${clock(f.t)} · step ${f.step}</time><p>${esc(f.detail)}</p></li>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Playtest report · ${esc(s.verdict)}</title><style>
body{margin:0;background:#0b0b0c;color:#ececf1;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{max-width:860px;margin:0 auto;padding:40px 24px}h1{font-size:34px;margin:0 0 4px;letter-spacing:-.02em}
.v{color:${s.verdict === 'PASS' ? '#3fd68a' : '#ff6b6b'}}.sub{color:#9aa0a6;margin:0 0 28px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:28px}.card{background:#151518;border:1px solid #26262b;border-radius:12px;padding:14px}
.card b{display:block;font-size:22px}.card span{color:#9aa0a6;font-size:13px}h2{font-size:18px;margin:28px 0 10px}
ul{list-style:none;padding:0;margin:0}li{background:#151518;border:1px solid #26262b;border-radius:12px;padding:12px 14px;margin-bottom:8px}
li p{margin:4px 0 0;color:#c9c9cf}time{float:right;color:#9aa0a6;font:12px ui-monospace,Menlo,monospace}
.sev{display:inline-block;color:#0b0b0c;font:700 11px ui-monospace,Menlo,monospace;text-transform:uppercase;border-radius:6px;padding:1px 6px;margin-right:8px}
.say{border-left:3px solid #c58cff}.badge{background:#ff6b6b;color:#000;font-weight:700;padding:2px 8px;border-radius:6px}
</style></head><body><main>
${s.synthetic ? '<p><span class="badge">SYNTHETIC DATA</span></p>' : ''}
<h1>Playtest report: <span class="v">${esc(s.verdict)}</span></h1>
<p class="sub">${esc(s.agent)} · ${esc(s.model)} · ${esc(s.world)} · ${esc(s.run_id || '')}</p>
<div class="grid">
<div class="card"><b>${esc(s.time ?? '—')}</b><span>${esc(s.ending)} (limit ${s.time_limit_s} s)</span></div>
<div class="card"><b>${s.built ? `${s.built.placed}/${s.built.total}` : '—'}</b><span>blocks verified in the world</span></div>
<div class="card"><b>${s.decision_latency_ms !== null ? `${(s.decision_latency_ms / 1000).toFixed(1)} s` : '—'}</b><span>mean model decision</span></div>
<div class="card"><b>${s.findings.filter((f) => f.severity !== 'info').length}</b><span>issues found</span></div>
</div>
<p><b>Goal:</b> ${esc(s.goal)}${s.goal !== s.task ? ` <span style="color:#c58cff">(changed mid-game; started as: ${esc(s.task)})</span>` : ''}</p>
${s.instructions.length ? `<h2>Player instructions</h2><ul>${s.instructions.map((i) => `<li class="say"><b>“${esc(i.text)}”</b><time>${i.at} · ${(i.latency_ms / 1000).toFixed(1)} s</time><p>${i.accepted ? 'Taken' : 'Not taken'}: ${esc(i.reply)}</p></li>`).join('')}</ul>` : ''}
<h2>Findings for the developer</h2><ul>${s.findings.length ? s.findings.map(row).join('') : '<li>None: the goal was reached with no failed action and no stuck point.</li>'}</ul>
<h2>Milestones</h2><ul>${s.milestones.map((m) => `<li><b>${esc(m.name.replaceAll('_', ' '))}</b><time>${m.at}</time></li>`).join('')}</ul>
<p class="sub" style="margin-top:28px">Every line above comes from this run's event log (events.jsonl). Nothing is estimated.</p>
</main></body></html>`;
}
