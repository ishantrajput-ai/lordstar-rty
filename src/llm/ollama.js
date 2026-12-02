/**
 * Loads the model into memory and keeps it there. Without this the first real decision pays a model-load
 * (tens of seconds), times out, and the aborted requests queue up and slow every later call.
 */
export async function warmUp({ host, model }) {
  const t0 = performance.now();
  const res = await fetch(`${host}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(240000),
    body: JSON.stringify({ model, stream: false, think: false, keep_alive: '2h', messages: [{ role: 'user', content: 'ok' }], options: { num_predict: 1 } }),
  });
  if (!res.ok) throw new Error(`ollama warm-up failed: ${res.status}`);
  await res.json();
  return Math.round(performance.now() - t0);
}

/** Minimal Ollama chat client with JSON-schema constrained output and thinking disabled for speed. */
export async function chatJSON({ host, model, messages, schema, maxTokens = 220, temperature = 0.2, timeoutMs = 60000, signal = null }) {
  const t0 = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  signal?.addEventListener('abort', () => ctrl.abort(), { once: true }); // a discarded think-ahead frees the model
  try {
    const res = await fetch(`${host}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        think: false,
        format: schema,
        keep_alive: '2h',
        options: { temperature, num_predict: maxTokens },
      }),
    });
    if (!res.ok) throw new Error(`ollama ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j = await res.json();
    const raw = j.message?.content ?? '';
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      /* leave null; caller treats as an invalid reply */
    }
    return {
      parsed,
      raw,
      latency_ms: Math.round(performance.now() - t0),
      out_tokens: j.eval_count ?? 0,
      prompt_tokens: j.prompt_eval_count ?? 0,
    };
  } finally {
    clearTimeout(timer);
  }
}
