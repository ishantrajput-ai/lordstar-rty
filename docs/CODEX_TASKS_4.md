# Codex round 4 — polish, adversarial review, pitch prep

Setup (terminal):

```bash
cd ~/Lordstar-codex && git fetch origin && git checkout -b codex/review-and-pitch origin/main
```

---

Round 3 is merged and reviewed on real data (40/40 tests). Same rules as `AGENTS.md`. This round is partly **read-only on `src/`**:
you may read everything, you may NOT edit `src/` or `server/`. You own `dashboard/`, `eval/`, and the two new docs below.

## Task A — Small polish (30 min max)
1. Results table shows `Mean milestones 3 / 10`. The demo goal is the **core six**, so show `x / 6 core` as the main number and
   put the four stretch milestones in a muted second line. Apply the same denominator logic in `eval/report.js` / `report.json`.
2. "The problem" view: the cards sit at the top and leave half the screen empty. Make it fill a 1920×1080 projector
   (bigger cards, bigger numbers, a one-line plain explanation under each card, the line
   "Same model. Same skills. Same text state. Same goal." as a visible strip at the bottom).
3. Learning curve: if a run did not finish, draw it as a hollow dot at the 300 s limit with the label "not finished (5/6)"
   instead of omitting it, so the curve is honest about run 1.

## Task B — Adversarial review of the agent (the most valuable task this round)
Act as a hostile reviewer who wants the demo to fail on stage. Read `src/` end to end (`run.js`, `agents/*`, `bot/*`,
`harness/*`, `llm/*`, `classifier.js`, `events.js`, `config.js`) plus `server/*.sh` and `eval/run-matrix.js`.
Write `docs/REVIEW_FINDINGS.md`, findings ranked by severity, each with: file:line, what goes wrong, a concrete
scenario / repro, and a suggested fix (do not apply it). Hunt specifically for:
1. **Stage-failure risks:** hangs (a skill that never resolves, a promise with no timeout), a run that never ends, unhandled
   rejections that kill the process before `run_end` is written, Ollama down or returning garbage, Minecraft server crash or
   bot kicked mid-run, bot death handling, event-log corruption, port conflicts (3007, 4000, 25565).
2. **Fairness between naive and harness:** anything that quietly advantages or disadvantages one mode (different prompts
   leaking different information, warm-up, deadline handling, how milestones/failures are counted, `handled` semantics).
   Judges will ask "is this comparison fair?" — list every asymmetry so we can state it openly.
3. **Measurement validity:** can the classifier or milestone tracker over/under-count? Is `time_to_core` measured the same way
   for both modes? Could memory from an earlier evaluation leak into a harness `run_index: 1`?
4. **Reproducibility:** what in a fresh clone on another Mac (Node/Java/Ollama present) would not work from the README alone?
Also list what you could NOT verify without running the game.

## Task C — Pitch prep (`docs/PITCH.md`)
Read the repo and `results/report.json` (use the real numbers; never invent any) and write:
1. A 3-minute spoken script, timed: problem (30 s) → insight/5 failure modes (45 s) → live demo narration (90 s) → result and
   what's next (15 s). Plain spoken English, short sentences, no jargon dump.
2. A "hard questions" sheet with honest answers — at minimum: "Isn't the planner doing all the work, where is the AI?",
   "Is the comparison fair?", "Isn't a fixed world seed overfitting?", "Why not a bigger model?", "What did you build in the
   4 hours vs before?", "Where does it still fail?", "Why would anyone pay for this?". Answers must be consistent with the
   code and the measured data, and must volunteer the limitations (small n, same seed, text state for both agents).
3. A one-paragraph "what's novel" that does not overclaim (note the Voyager 2023 influence for the skill/notebook idea).

## Definition of done
`npm test` green; `docs/REVIEW_FINDINGS.md` and `docs/PITCH.md` committed; dashboard polish verified with the real data.
Push branch `codex/review-and-pitch` and stop.
