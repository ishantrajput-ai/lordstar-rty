# Evaluation

Everything below was measured on one laptop (Apple M5, 16 GB) with a **free local model** (`qwen3.5:9b` via Ollama),
Minecraft Java 1.20.4, no cloud API. Raw event logs for the final batches are in [`evidence/seed-2024-final/`](../evidence/seed-2024-final/);
you can re-derive every number with `node eval/summarize.js <dir>` and `node eval/report.js`.

## Task
Reach a **stone pickaxe** from an empty inventory in a survival world. Scored on six milestones, judged from the real
inventory (never from what the agent says): log, planks, crafting table, wooden pickaxe, cobblestone, stone pickaxe.
Time limit 300 s. World seed 2024 (an open oak forest with stone nearby).

## Final result (n = 3 per row, same seed, same model, 1.2–1.9 s decision latency)

| Agent | Reached the stone pickaxe | Mean core milestones | Mean time to finish |
| --- | ---: | ---: | ---: |
| Naive baseline | **0 / 3** | 3.0 / 6 | — |
| **Full Lordstar** | **3 / 3** | 6.0 / 6 | **82 s** (95 s, 60 s, 91 s) |
| Ablation: guard without recipe knowledge (`no-planner`) | 0 / 3 | 3.0 / 6 | — |
| Ablation: recipe plan without the guard (`plan-only`) | 0 / 3 | 3.0 / 6 | — |

Reading: neither half is enough on its own. Recipe knowledge in the prompt is not enough (the model hoards logs and loops),
and verification/vetoes/recovery without recipe knowledge is not enough (it behaves like the baseline). Together they finish.

Naive failures per run (classifier, both modes use the same one): 9 "believed something that wasn't true",
2.3 "busy but not getting anywhere", 1.7 "assumed it worked, nothing changed", 0.3 "forgot it already tried this".

## Every batch we ran (not just the best one)

Harness code improved between batches, so these rows are **not** one pooled experiment; the last row is the final code.

| Batch | Seed | Naive: core six / runs | Harness: core six / runs | Mean decision latency (naive / harness) | Note |
| --- | ---: | ---: | ---: | ---: | --- |
| matrix-v1 | 42 | 0/2 | 2/3 | 1456 / 1477 ms | first fair batch |
| matrix2 | 42 | 0/3 | 2/3 | 1416 / 1830 ms | after hardening skills |
| h3 | 42 | — | 2/3 | — / 1761 ms | harness only, table-carry fix |
| s2024 | 2024 | 0/3 | 2/3 | 1333 / 1559 ms | moved to an open seed (seed 42 is a dense jungle) |
| s2024b | 2024 | 0/3 | 1/3 | 3252 / 4738 ms | **discarded: machine under load, latency tripled** |
| s2024c | 2024 | 0/3 | 2/3 | 1729 / 1331 ms | clean re-run |
| s2024d | 2024 | 0/3 | 2/3 | 1540 / 1504 ms | after collect/place fixes |
| **final** | 2024 | **0/3** | **3/3** | 1489 / 1795 ms | after the redundancy veto; plus ablations |

Across all eight batches the naive baseline reached the stone pickaxe in **0 of 20** runs.

## What the failures taught us (each became a fix)
1. Pathfinder consumed dirt/cobblestone as scaffolding, so crafting materials vanished.
2. Runs started before nearby chunks had loaded, so the first search found nothing.
3. A cold model load timed out and queued retries (one run showed 34 s latency).
4. Seed 42 spawns in a dense jungle where the pathfinder reports "unreachable" constantly. Both agents suffer there.
5. The pathfinder tunnelled through stone to reach trees (200 s lost). Digging is now expensive for it.
6. Verification asks "did it work?", not "was it needed?": the model collected ~23 logs in a row because each call
   succeeded. A redundancy veto (the plan no longer needs that resource) fixed it and moved 2/3 to 3/3.

## Limits and caveats (please read)
- **Small sample:** n = 3 per row, one machine, one world seed. Treat this as strong evidence of a large effect, not as a
  precise rate. We have not tested held-out seeds.
- **Full-system comparison, not a controlled single-factor test.** Both agents share the model, base skills, text game
  state, action schema and goal. The harness additionally gets a recipe plan, verified feedback, vetoes, a stuck ladder
  and a notebook in its prompt/controller; the baseline sees the goal ladder and its last six actions. The ablations above
  are the first step toward isolating pieces.
- **Both agents read structured game state as text, not screenshots.** So this is not a vision claim.
- **Memory:** later harness attempts load the earlier attempt's notebook. Run times were 95 s, 60 s, 91 s, so we do **not**
  claim that it gets faster with practice. The only effect we measured: vetoed proposals per attempt were 4, 0, 2.
- **The world seed was chosen after we saw seed 42 is hard** (disclosed in the table). Seed 42 results are reported too.
- **Decision latency is higher for the harness** (about 1.8 s vs 1.5 s, longer prompts); it still finishes sooner because it
  wastes far fewer actions.
- Milestones count when first held in inventory; `handled` in the logs means the harness detected a failure, not that it recovered.

Independent review of the code and these caveats: [REVIEW_FINDINGS.md](REVIEW_FINDINGS.md).

## What the ablations switch (round 6 note)
- `plan-only`: the recipe plan is in the prompt and the code falls back to the plan step when the model gives no usable
  move; there are no vetoes, no verified feedback, no stuck recovery and no notebook.
- `no-planner`: vetoes, verified feedback, stuck recovery and the notebook are on, but there is no recipe knowledge and no
  plan.
- Both keep the same skills, the same builder and the same verified house state as the full harness. The ablation rows
  compare whole configurations; they do not isolate one component's effect.
- `handled` on a failure means the harness detected it, not that it recovered. "LLM decisions" counts accepted model
  decisions only (not retries, not discarded thought-ahead calls).
