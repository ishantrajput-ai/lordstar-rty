# Lordstar demo pitch (final, 2 Dec)

**One line:** *A small local model plays Minecraft. Every action it takes can report success while the task goes
nowhere. Lordstar catches that: the model proposes, Lordstar checks the move against the goal, repairs it, and reads the
world back to verify what really changed.*

**Who has this problem:** developers building game-playing agents (and game QA teams running them). A single action
"succeeding" tells them nothing about whether the agent is getting closer to the goal, and the logs look fine.

## Before going on stage (10 minutes)

1. Charger plugged in. Ollama app open. Quit Chrome profiles, Codex, ChatGPT, games.
2. `npm run preflight` → all green.
3. Start the replay page (it serves the final recordings):
   `node dashboard/server.js --runs-dir runs/showcase --port 4000`, then open two browser tabs:
   - Tab A: `http://localhost:4000/?task=pickaxe`
   - Tab B: `http://localhost:4000/?task=house`
   Wait until both videos have loaded (no "Loading video…"), set speed **4×**, press **F** for fullscreen.
4. Optional live run in a terminal, only if time allows: `npm run demo` (stone pickaxe, `/classic`).

Replay keys: **Space** play/pause · drag the timeline to a cue · **1/2/4** speed · **R** restart.

## The script (about 2½ minutes)

The clock in the top-right of the replay page is the run's own clock. Cues below are on that clock.

### 0:00 – 0:15 · Hook (Tab B, cottage, at 3:15)

*Drag the timeline to about 3:15 before you start talking.*

> "Same model, same Minecraft world, same goal: build a cottage. On the left, a free 9-billion-parameter model on this
> laptop, on its own. On the right, the same model with Lordstar. At three minutes, the left one is still looking for
> wood. The right one finished at 3:01: log pillars, plank walls, windows, a stepped roof, a door. Every one of the 79
> blocks was read back from the world."

### 0:15 – 1:00 · The problem (Tab A, pickaxe)

*Switch to Tab A. Drag to about 0:35 and press Space. Let it run at 4×.*

> "Here's the problem we actually kept seeing. The goal is a stone pickaxe. The model on the left crafted a table, but
> never the wooden pickaxe. Now it says: mine stone."

*At about 1:30 the left side shows the stone action finishing. Pause.*

> "The skill reports success. Fifty seconds, and success. But look what it got: dirt. You can't mine stone with your
> hands. Then it does it again: another seventy seconds, success, dirt."

*Drag to about 2:45, play to 2:52, pause.*

> "And then: 'craft a stone pickaxe now that I have the table and stone.' It never had the stone. Every action said OK.
> The task went nowhere. That's the bug a developer can't see in the logs."

### 1:00 – 1:35 · What we built (Tab A, right side)

*Drag back to about 0:20 and play to 0:50.*

> "Same model on the right. At 0:21 it proposes the same move, mine stone. Lordstar checks it against the inventory:
> no wooden pickaxe, so mining stone gives you nothing. Blocked, with the reason, before it costs any time. The model
> picks again: craft the wooden pickaxe. Lordstar carries the table to the stone, and at 0:49 there's the stone pickaxe."

> "The model proposes every move. Lordstar does four things around it: it checks the move before it runs, repairs small
> mistakes instead of rejecting them, asks for the next move while the body is still working, and after every action reads
> the game back to verify what really changed. When the model is stuck, it can take a recovery step itself."

### 1:35 – 2:05 · Proof

> "We measured it. Same model, same skills, same world, three runs each. On its own, the model never made the stone
> pickaxe: zero out of three. With Lordstar: three out of three, about 82 seconds on average. We also tested each half
> alone. The recipe plan without the checks: zero out of three. The checks without the recipe knowledge: zero out of
> three. It takes both. Small sample, one world, and we say so in the repo, with every raw log."

### 2:05 – 2:30 · Close (Tab B, cottage)

*Switch to Tab B. Drag to about 1:28: the left side shows "Believed something untrue".*

> "Same story on a bigger job. Here the model alone asks for 66 planks from 12 logs. Twelve logs make 48. It tries
> again, and again. On the right, Lordstar already planned the whole job: one visit to the crafting table for the door and
> an axe, then all the wood in one trip with the axe, twice as fast."

*Drag to about 3:10 and let the closing shot play.*

> "Lordstar: a small model, on a laptop, offline, that plays like a careful player. Every move checked, every result
> verified in the world. Thank you."

### Optional live finale · "change its mind" (about 3 minutes of play; start it before you begin talking)

*Before the pitch:* `npm run demo` is pickaxe-only; for this moment start a cottage run in a terminal:
`bash server/reset-world.sh 2024` then
`VIEWER_MODE=first node src/run.js --mode harness --task house --seed 2024 --time-limit-s 600 --viewer-port 3007`,
and show the bot's view at `http://localhost:3007`. Once the axe is made (about 35 s), in a second terminal type:

`npm run say -- "forget the house, build a small castle"`

> "I just changed my mind. Watch: the model reads it and designs a castle. The harness checks the design against reach,
> the wood in the bag and the time left, and re-plans from what it already has. The axe it made for the house keeps
> chopping." *(Read the agent's reply out loud: design, materials needed vs in the bag, plan.)*

> "About two minutes later: a castle, 58 of 58 blocks checked in the world." *(Live test on 2 Dec: answered in 3 s,
> castle complete 140 s into the run.)*

If it stalls: "the live agent is still on this step", and go back to the recordings. To show a refusal, try
`npm run say -- "build a spaceship"`: it says what it can do and carries on.

### 60-second version (if time is short)

Hook (cottage at 3:15) → the dirt moment (pickaxe left side, 1:30) → the block at 0:21 on the right → "0 of 3 vs 3 of 3,
82 seconds, both halves alone 0 of 3" → cottage closing shot.

### If something goes wrong on stage

- A video does not load: reload the tab; if it still fails, use the other task's tab and the numbers above.
- A live run stalls: say "the live agent is still on this step", and go back to the recorded replay. Never present a
  recording as live.

## Facts you can say (and their sources)

| Claim | Source |
| --- | --- |
| Pickaxe, n = 3 per row, seed 2024: model alone 0/3, Lordstar 3/3 in 82 s mean, plan-only 0/3, no-planner 0/3 | `evidence/seed-2024-final`, `node eval/summarize.js evidence/seed-2024-final` |
| Recorded pickaxe pair: model alone time up at 3/6; Lordstar 6/6 in 49 s | `runs/showcase` (replay page) |
| Recorded cottage pair: model alone built it in 378 s with 6 failures logged; Lordstar in 181 s, 0 failures, 79/79 | `runs/showcase` (replay page) |
| About 92 % of the final moves in the measured batch came from the model | `results/summary.md` ("Source of the final move") |
| 123 automated tests; two independent code reviews with fixes | `npm test`, `docs/REVIEW_FINDINGS.md`, `docs/ROUND_6_FIXES.md` |

Mid-game instructions: say "the model reads it and proposes the goal and the design; the harness checks and fits it". Do
**not** say: "the model makes every decision" (code repairs moves and sometimes takes a recovery step), "it learns /
gets better every run" (not shown), "works for any game" (the core is not game-agnostic yet), "guaranteed" anything.

## Hard questions

**"Isn't the planner doing all the work? Where is the AI?"**
About 92 % of the final moves in the measured batch came from the model; code repaired some, vetoed futile ones, and took
a recovery step when the model stalled. We tested the halves: the recipe plan with the model choosing but no checks
reached the goal 0 of 3 times, the checks without recipe knowledge 0 of 3, both together 3 of 3. The plan is necessary but
not sufficient.

**"You hard-coded the recipes and the house. Isn't this a script?"**
The Minecraft knowledge is data: a recipe table and a blueprint. The checks are generic: is this move possible now, is it
needed for the goal, did it really change the world, are we stuck. A plain script can also solve these fixed goals, and we
say that in the README; our point is making an agent that *chooses its own moves* reliable. Placing the cottage's blocks
is one shared skill (`build`) that both agents get; the model decides when it has the materials and when to build.

**"Is the comparison fair?"**
Same model, same seed, same warm-up, same skills, same text view of the game, same goal, same scoring from the real
inventory and world. Lordstar adds its plan, checks and feedback: that difference is the product. Every run's full log is
in the repo, and the evaluation leaves out aborted runs and flags mixed settings automatically.

**"One world seed. Isn't that overfitting?"**
Yes, it is one seed, and we say so. An earlier seed (a dense jungle) showed the same direction with older code: baseline
0 of 5, harness 2 of 3. Held-out seeds are the next experiment.

**"Does the model alone always fail?"**
No. In the final cottage recording the model alone finished, in 378 s with 6 logged failures, versus 181 s and none with
Lordstar; in an earlier take it ran out of time with no roof. Single runs vary; the measured pickaxe batch is the claim.

**"Why a small model?"**
It runs on a laptop, offline, for free. The point is what the controller adds with the model held fixed; a bigger model
with and without Lordstar is a follow-up.

**"Where does it still fail?"**
Terrain can trap a bot, and a live run can still time out. While verifying fixes yesterday we caught and fixed three such
problems (a mining rule that tunnelled into a pit, a pathfinder that reported success with no path, a table left behind);
they are written up in `docs/ROUND_6_FIXES.md`.

**"Who would pay for this?"**
Teams building game agents and game QA: repeatable, local playthroughs with a log that says exactly which move was wrong
and why. This is a hypothesis; the next test is whether a QA team reproduces a bug faster with it.

## What's next

1. Held-out world seeds, first attempts only, n ≥ 5 per mode.
2. A game-agnostic core: the checks as an interface, Minecraft as the first adapter.
3. A larger model with and without the harness under the same budget.
