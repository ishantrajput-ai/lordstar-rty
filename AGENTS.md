# AGENTS.md — rules for every coding agent in this repo

Project: **Lordstar** — a harness that makes a free local 9B model (Ollama `qwen3.5:9b`)
play Minecraft autonomously and reliably. Hackathon demo on 2 Dec 2026, so **working > clever**.
Read `docs/ARCHITECTURE.md` and `docs/EVENTS.md` first.

## Ownership (do not edit the other side's files)

| path                       | owner  |
|----------------------------|--------|
| `src/`, `server/`          | Claude |
| `docs/EVENTS.md`, `docs/ARCHITECTURE.md` | Claude |
| `dashboard/`, `eval/`      | Codex  |
| `fixtures/`                | shared (Codex may extend; keep every run `synthetic: true`) |

Need a contract change? Append a request to `docs/CONTRACT_REQUESTS.md` instead of editing the contract.

## Hard constraints
- **Offline demo:** no CDN, no remote fonts, no network calls at runtime. Vendor everything via npm.
- Node >= 20, ESM (`"type": "module"`), as few dependencies as possible. No build step unless unavoidable.
- The agent talks to Ollama at `http://localhost:11434`. Never call a paid API. Never commit secrets or `.env`.
- Do **not** present fixture data as real results. Fixtures are synthetic and must say so on screen
  (a visible "SYNTHETIC DATA" badge whenever `run_start.synthetic` is true).
- Tests use `node --test` (built in). Every module you add gets at least one test.
- Machine has 16 GB RAM shared with the model: keep processes light.

## Workflow
- Work in your own clone on a branch named `codex/<topic>`; push to `origin`; do not force-push.
- Small commits, clear messages. Run `npm test` before every push.
