<p align="center"><code>roadtoycmu</code> · <b>RTY Buildathon #2</b> · Team <b>Biform</b> (Ishant Rajput, Ujjwal Seth) · Track <b>01 A popular game</b></p>

<p align="center"><b>Live link:</b> coming soon · <b>Demo video:</b> coming soon</p>

> The core Lordstar code was carried over from our earlier repo ([ishantrajput-ai/lordstar](https://github.com/ishantrajput-ai/lordstar)) into this fresh repo, with the organizers' approval. See `START.md` for the start time.

<h1 align="center">LORDSTAR</h1>

<p align="center"><b>A free 9B model on a laptop plays Minecraft like a careful player.</b><br>
Lordstar is the harness around the model: it checks every move before it runs, verifies what really changed in the world,<br>
fixes small mistakes instead of rejecting them, thinks ahead while the body works, and recovers when stuck.<br>
<sub>Local model (<code>qwen3.5:9b</code> via Ollama) · fully offline · no cloud API · Minecraft 1.20.4</sub></p>

<p align="center"><img src="docs/img/hero-cottage.jpg" alt="Side-by-side replay at 3:15: on the left the model alone is still collecting wood (3 of 6 steps); on the right the same model with Lordstar has finished the cottage in 3:01 (6 of 6, 79 of 79 blocks)" width="960"></p>
<p align="center"><sub>Same model, same world, same goal, recorded one run at a time. At 3:15 the model alone (left) is still looking for wood;<br>with Lordstar (right) the cottage was finished at 3:01: log pillars, plank walls, windows, a stepped roof and a door.</sub></p>

## The problem

Language models are smart, but they play games badly. They believe things that are not true ("I can craft that"),
repeat what already failed, stall while thinking, assume an action worked when nothing changed, and stay busy without
making progress. A small local model does all five. **Lordstar fixes exactly those five failures with code around the
model: the model proposes the moves; Lordstar checks them, repairs small mistakes, and sometimes takes a recovery step
itself.** Built for the *Road to YC Community* Buildathon, Harness for Video Games track.

<p align="center"><img src="docs/img/naive-mistake.jpg" alt="At 1:28 the model alone has just tried to craft 66 planks from 12 logs: the replay stamps 'Believed something untrue'. The harness side is already chopping with an axe." width="960"></p>
<p align="center"><sub>The model alone asks for 66 planks from 12 logs (12 logs make 48). Nothing stops it, so it tries again, and again.<br>On the right, the harness has already planned the job, made an axe, and is chopping all the wood in one trip.</sub></p>

## Results

**Recorded side-by-side runs** (`npm run showcase`, seed 2024, one run each, 30 Nov – 1 Dec 2026). Demos, not statistics:

| Task (time limit) | Model alone | Model + Lordstar |
| --- | --- | --- |
| **Cottage** (420 s) | built in 378 s · 6 failures logged · four separate wood trips | **built in 181 s · 0 failures · 79/79 blocks verified** |
| **Stone pickaxe** (300 s) | time up at 3 of 6 steps | **6 of 6 in 49 s** |

**Measured batch** (stone pickaxe, seed 2024, n = 3 per row, interleaved, 30 Nov 2026; raw logs in [`evidence/`](evidence/)):

| Agent | Reached the stone pickaxe | Mean time to finish |
| --- | ---: | ---: |
| Model alone (naive loop) | **0 / 3** | n/a |
| **Model + full Lordstar** | **3 / 3** | **82 s** |
| Ablation: guard without recipe knowledge (`no-planner`) | 0 / 3 | n/a |
| Ablation: recipe plan without the guard (`plan-only`) | 0 / 3 | n/a |

Neither half is enough alone; together they finish. One earlier take of the cottage ended with the model alone out of
time (walls up, no roof, no door); single runs vary. Every batch we ran, including discarded ones, is listed in
[docs/EVALUATION.md](docs/EVALUATION.md). Re-derive the table: `node eval/summarize.js evidence/seed-2024-final`.

<p align="center"><img src="docs/img/compare-pickaxe.jpg" alt="Stone pickaxe replay at 0:51: the harness finished all six steps in 0:49; the model alone is at 3 of 6" width="960"></p>

## The cottage, built block by block

A 5x5 cottage designed the way a player builds a nice starter house: **log pillars** at the corners, **plank walls** with
three **mirror-symmetric windows**, a **stepped pyramid roof**, and a **door** hung from outside. 79 blocks. Every block is
read back from the world with its exact material (logs for pillars, planks for walls and roof, a whole two-part door,
open windows); nothing counts because the agent says so.

<p align="center">
<img src="docs/img/build-1-pillars.jpg" alt="First-person: a log pillar rises with the first plank walls next to it" width="300">
<img src="docs/img/build-2-walls.jpg" alt="First-person from inside: the walls stand, the window opening is visible" width="300">
<img src="docs/img/build-3-roof.jpg" alt="First-person from inside: the roof closes over the room" width="300">
</p>
<p align="center"><sub>Pillars first · walls with the window left open · the roof closes, edge inward, so every block has support.</sub></p>

<p align="center"><img src="docs/img/cottage.jpg" alt="The finished cottage from outside: log pillars, plank walls, a door and a side window, with the stepped roof" width="860"></p>
<p align="center"><sub>The closing shot: after the door is hung, the bot walks to a viewpoint with a clear line of sight to the whole house.</sub></p>

## Change its mind mid-game

While the agent plays, tell it something new, from a second terminal or the in-game chat:

```bash
npm run say -- "forget the house, build a small castle"
```

```text
Agent:   Building a small castle with towers and battlements. Design: a small castle 5x5: log towers at the corners,
         walls 3 high, a gate, battlements. Needs 16 logs for the towers and 42 planks (58 blocks);
         in the bag: 5 logs, 1 planks. About 130 s.
Plan:    collect(log, 22) -> craft(planks, 44) -> build(castle)
```

The current action lets go at its next move, the **model** reads the request and proposes the goal and a design (size,
wall height, towers, battlements), and the **harness** checks it: every block must be in reach from the middle, and the job
must fit the wood in the bag and the time left; if not, it shrinks the design and says what it changed and why. Then it
re-plans from what is already in the bag (the axe made for the house keeps chopping) and verifies the castle block by
block. In a live test on 2 Dec it answered in 3 s and finished the castle, 58 of 58 blocks, 140 s into the run. Requests
it cannot do ("build a spaceship") are refused plainly, and it carries on with the current goal. Each instruction is
logged as an `instruction` event ([contract](docs/EVENTS.md)).

## How it thinks

```mermaid
flowchart LR
  M["Local model<br/>qwen3.5:9b"] -->|proposes ONE move| R["Repair<br/>fix a wrong detail"]
  R --> P{"Precheck<br/>recipes · tools · plan · repeats"}
  P -- "vetoed, with the reason" --> M
  P -- allowed --> S["Skill<br/>collect · craft · place · build"]
  S --> W[("Minecraft 1.20.4")]
  W --> V["Postcheck<br/>what REALLY changed?"]
  V --> K["Stuck ladder + notebook"]
  K --> M
  V --> E[("events.jsonl")]
  E --> D["Live view · replay · evaluation"]
  S -. "while the body works" .-> T["Think-ahead:<br/>next move from the predicted outcome"]
  T -.-> M
```

| A model alone... | Lordstar |
| --- | --- |
| believes something untrue ("I can craft that") | checks every proposal against recipes, tools and the real inventory **before** it costs game time |
| forgets what it tried | bans repeated no-op moves; a notebook keeps lessons and where resources were |
| stalls while thinking | asks for the next move while the current one runs, so most decisions arrive with no wait; never waits past the time limit |
| assumes it worked | compares the inventory and the world before and after every action |
| stays busy without progress | milestone tracker, stuck detector and an escalating recovery ladder |

And what a good player does without thinking about it:

- **Plans the whole job.** For the cottage: one visit to the crafting table makes the door and a wooden axe, then one
  trip gets all the wood. The axe is made only when 10+ logs are ahead, where its 2x chopping speed pays for itself.
- **Fixes a move instead of rejecting it.** A wrong wood type, a too-small count, "chop 30 logs by hand" (made 5, then
  the axe), or a craft that skipped its sub-steps is repaired or completed and labelled on screen.
- **Carries the table to the stone,** chops a whole trunk before picking up, lands before swinging (mid-air digging is
  5x slower), and keeps one spare log in case a recipe needs planks of one wood.
- **Builds like a builder.** It picks a site it can actually walk to at its own level, levels a bump or a dip, cuts
  overhanging leaves, uses one kind of wood per part (two woods in the bag give a two-tone house), and never lets the
  pathfinder dig through its own walls.

The model proposes the moves (about 92 % of the final moves in the measured batch came from it); code repairs them,
vetoes futile ones, finishes multi-step intents, takes a recovery step when the model stalls or is stuck, and verifies
everything. Both agents get the same skills, the same text game state and the same goal, so the comparison measures the
harness. Design notes: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Trust, built in

- **One event log per run** ([contract](docs/EVENTS.md)): the live view, the replay and the evaluation read only
  `events.jsonl`, and `eval/validate-events.js` checks every line.
- **Results come from the world,** not from the agent: inventory diffs, blocks read back, milestones counted only inside
  the time budget.
- **Recordings are honest:** a video that lost frames is marked incomplete and never offered for replay; the replay says
  "Not a matched pair" when the two runs differ in seed, model or time limit.
- **Reviewed adversarially:** two independent code reviews and their fixes are in [docs/REVIEW_FINDINGS.md](docs/REVIEW_FINDINGS.md)
  and [docs/ROUND_6_FIXES.md](docs/ROUND_6_FIXES.md). 123 tests run with `npm test`.

---

## Setup (about 15 minutes, once)

Tested on **macOS, Apple Silicon, 16 GB RAM**. Linux should work; on Windows use WSL2 (the scripts are bash).

### 1. Prerequisites

| Tool | Version | Get it |
| --- | --- | --- |
| Node.js | **22** or newer | <https://nodejs.org> (LTS installer) |
| Java | 17 or newer | <https://adoptium.net> (Temurin) |
| Ollama | recent | <https://ollama.com/download>, then open the app once |
| Google Chrome | recent | only for recording videos (`--record`) |

Check: `node -v` (22+), `java -version` (17+), `ollama --version`.
Hardware: 16 GB RAM recommended (the model uses about 8 GB, Minecraft about 1 GB) and about 10 GB of free disk.

### 2. Code and model

```bash
git clone https://github.com/ishantrajput-ai/lordstar.git
cd lordstar
npm install
ollama pull qwen3.5:9b
```

### 3. Minecraft server (official, verified)

```bash
npm run get-server
```

Downloads Mojang's official 1.20.4 server, checks its SHA-1 and asks you to accept the
[Minecraft EULA](https://aka.ms/MinecraftEULA). No Minecraft account or game client is needed: the bot joins directly.

### 4. Check the machine

```bash
npm run preflight
```

A green/red checklist: Node, Java, Ollama and the model, ports, server files, disk, memory. Before a recorded or live run,
plug in the charger (on battery the GPU slows down) and quit the heavy apps the checklist names.

## Run it

**Watch the comparison (recorded side by side).** Runs the model alone, then the model with Lordstar, one at a time on a
fresh world each, records the bot's view, and opens the replay page:

```bash
npm run showcase -- house
```

```bash
npm run showcase -- pickaxe
```

Then `http://localhost:4000/?task=house` (or `?task=pickaxe`): both videos in sync with each agent's thoughts, what the
harness blocked or repaired, and the six-step ladder. Keys: **Space** play, **1/2/4** speed, **R** restart, **F** fullscreen.

**Live demo (harness only, stone pickaxe).**

```bash
npm run demo
```

Resets the world to seed 2024, opens the live dashboard at `http://localhost:4000/classic` with the bot's first-person
view, and starts Lordstar. Keys: **1-5** views, **P** presenter mode, **V** bot's view full screen, **F** fullscreen.

**One agent by hand** (any task, either mode):

```bash
bash server/reset-world.sh 2024
```

```bash
VIEWER_MODE=first node src/run.js --mode harness --task house --seed 2024 --time-limit-s 420 --viewer-port 3007
```

Use `--mode naive` for the model alone, `--task pickaxe` for the ladder, `--record` to save the bot's view as video.
The bot's view is at `http://localhost:3007`. Stop everything: `pkill -f dashboard/server.js; bash server/stop.sh`.
Only one launcher owns the world at a time (a lease in `server/.lease`): a second reset while a run is going is refused.

## Reproduce the measurements

```bash
node eval/run-matrix.js --naive 3 --harness 3 --seed 2024 --interleave --out-dir mine
```

```bash
node eval/run-matrix.js --naive 0 --harness 3 --seed 2024 --variant plan-only --out-dir mine-plan-only --results-dir results/mine-plan-only
```

Add `--task house` for the cottage (420 s limit). Each batch validates every run as it finishes and publishes
`results/report.md` only if all of them are valid; aborted runs are infrastructure failures, never results. Close heavy
apps first: a batch whose mean decision latency is far above 2 s was measured on a loaded machine. What the ablations
switch is described in [docs/EVALUATION.md](docs/EVALUATION.md).

## Configuration

Copy `.env.example` to `.env` to change `OLLAMA_HOST`, `OLLAMA_MODEL`, `MC_HOST`, `MC_PORT`, `MC_VERSION` or
`DASHBOARD_PORT`. On an 8 GB machine you can try `OLLAMA_MODEL=qwen3.5:4b`; it has not been benchmarked.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `Ollama is not running` | Open the Ollama app; `ollama list` should show `qwen3.5:9b` |
| Moves take 3 to 5 s instead of about 1.5 s | Plug in the charger, quit heavy apps, close the replay page, rerun `npm run preflight` |
| `the world is leased to another Lordstar launcher` | Another demo, showcase or batch is running; wait for it or stop it |
| `port 25565 is held by another process` | Another Minecraft server is running; stop it (or `bash server/stop.sh` for ours) |
| The bot's view shows nothing | Port 3007 was busy; the run goes on without video. `lsof -i tcp:3007` shows who holds it |
| A recording is missing from the replay page | Its video was incomplete; record that run again |
| `server.jar missing` or EULA error | `npm run get-server` and accept the EULA |
| npm warns that `canvas` install scripts are not approved | Harmless if `node -e "import('canvas')"` prints no error; else `npm install-scripts approve canvas && npm rebuild canvas` |

## Repo map

| Path | What |
| --- | --- |
| `src/agents/` | the naive agent and the Lordstar harness (repair, precheck, think-ahead, stuck ladder) |
| `src/harness/` | recipe knowledge and planner, verifier, stuck detector, notebook |
| `src/bot/` | Mineflayer connection, skills (collect, craft, place, explore, build), game state |
| `src/build/` | the cottage blueprint, site finder and builder |
| `src/record/` | records the bot's view to WebM through Chrome DevTools (no ffmpeg) |
| `server/` | headless Minecraft server scripts and the world lease |
| `dashboard/` | live view (`/classic`) and the side-by-side replay (`/`), offline, no CDN |
| `eval/` | validator, batch runner, summaries, reports, preflight |
| `scripts/` | showcase, demo, server download, smoke tests |
| `evidence/` | raw event logs behind the measured batch |
| `docs/` | architecture, event contract, evaluation, reviews, pitch, demo-day runbook |
| `fixtures/` | **synthetic** sample runs for UI development only (always badged on screen) |

## Honest limits

- Small samples: n = 3 per row for the measured pickaxe batch, n = 1 per side for the recorded runs; one world seed, one
  machine. Single runs vary (an earlier cottage take had the model alone run out of time).
- Both agents read structured game state as text, not pixels: this is not a vision claim.
- The model proposes what to gather, craft and build and in which order; placing the cottage's blocks is one high-level
  skill (`build`) that both agents share. A hand-written script could also solve these fixed goals; the point is a
  reliable *model-driven* agent whose checks carry over.
- We do not claim the agent gets faster with practice. A live run can still fail; the time limit and the event log make
  that visible, never hidden.

## Credits

[Mineflayer](https://github.com/PrismarineJS/mineflayer) and its pathfinder, [prismarine-viewer](https://github.com/PrismarineJS/prismarine-viewer),
[Ollama](https://ollama.com) and the Qwen model, Mojang's Minecraft server. Keeping skills across attempts is inspired by
[Voyager](https://arxiv.org/abs/2305.16291) (Wang et al., 2023). Minecraft is a trademark of Mojang; this project is not
affiliated with Mojang or Microsoft.
