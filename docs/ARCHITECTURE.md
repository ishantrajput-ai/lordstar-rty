# Architecture

**Thesis:** the model is not the problem — the harness is. A free local 9B model
(`qwen3.5:9b` via Ollama) plus a good harness should beat the same model run naively.

## The five failure modes we target

| # | failure          | harness answer |
|---|------------------|----------------|
| 1 | perception errors | read structured state from the game API, vision only as fallback |
| 2 | no memory         | persistent notebook: facts, lessons, successful skills (survives runs) |
| 3 | latency           | code reflexes for urgent things; LLM only picks high-level goals/skills |
| 4 | unverified actions| every action is checked against a state diff before it counts |
| 5 | no outcome tracking | milestone tracker + stuck detector + live scoreboard |

## Layers

```
Minecraft server (headless, 1.20.4, Java 17)
        │
  Mineflayer bot  ──►  Skills (collect / craft / goto / place / smelt ...)
        │                        ▲
        ▼                        │ typed tool calls
  State extractor ──► Harness brain ──► Ollama (qwen3.5:9b)
        │                (curriculum, verifier, stuck detector, memory)
        ▼
  events.jsonl  ──►  dashboard/  (live compare, failure breakdown, learning curve)
                 └►  eval/       (batch runs, summary tables)
```

## What makes it different
1. **Brain in code, LLM as planner** — reflexes are deterministic code.
2. **Memory across attempts** — lessons, proven skill sequences and resource locations persist in `memory/`
   (idea inspired by the Voyager paper, 2023). We have not shown that this makes later runs faster, and do not claim it.
3. **Measured failure taxonomy** — every failure is classified into the five modes, in both
   naive and harness runs, so the comparison is fair and the numbers are real.
4. **Free and offline** — no API, no wifi risk at the venue.

## How the harness thinks like a good player (Nov 30)
The model proposes the moves; these turn its intent into expert play without a veto and another model call (and the
stuck ladder may take a recovery step itself):
- **Action repair** (`src/harness/verifier.js` `repair`): a right move with a wrong detail is fixed and labelled
  (wood species not held, too-small counts, "chop 30 logs by hand" becomes "chop 5, make an axe first", planks that would
  eat the pillar logs).
- **Intent completion** (`completeIntent`): "craft the axe" when the table is not placed yet runs the plan's own order
  at the table (table, door, sticks, axe) as one macro.
- **Think-ahead** (`src/agents/harness.js`): while the body runs a plan step, the next decision is already asked from the
  predicted outcome (`simulate`); it is used only if the world turned out exactly as predicted.
- **Expert planning** (`src/harness/knowledge.js` `planFor('house')`): one table visit for the door and a wooden axe
  (only when 10+ logs are ahead, where it pays for itself), then all the wood in one trip.
- **Building** (`src/build/`): the cottage blueprint (log pillars, symmetric windows, pyramid roof, door), one wood per
  part, a site chosen and levelled like a builder would (no trunk inside, fewest leaves, ±1 ground dug or filled), every
  block read back from the world, the door hung from outside, then a closing shot from a clear viewpoint.
- **Skills a player would not get wrong** (`src/bot/skills.js`): land before swinging (mid-air digging is 5x slower),
  chop a whole trunk then collect the drops, count wood that reached the bag, skip trees there is no path to, keep the
  crafting grid empty between crafts.

## Ownership
See `AGENTS.md`.
