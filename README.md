<p align="center"><code>roadtoycmu</code> · <b>RTY Buildathon #2</b> · Team <b>Biform</b> (Ishant Rajput, Ujjwal Seth) · Track <b>01 A popular game</b></p>

<p align="center"><b>Live link: <a href="https://lordstar-rty-site.vercel.app/">lordstar-rty-site.vercel.app</a></b> · <b>Demo video:</b> link added at submission</p>

<p align="center"><sub>On the live site: choose the game and the test, watch a real recorded session play out, and get the playtest report in one click (or drop your own run's <code>events.jsonl</code>). The agent itself runs offline on a laptop; to play live, use the <a href="#run-it-in-one-command">one command below</a>.</sub></p>

<h1 align="center">LORDSTAR</h1>

<p align="center"><b>The harness that turns a free 9B model into a reliable game agent: it plays your game, takes new orders mid-game,<br>and hands the developer a playtest report built only from what really happened in the world.</b><br>
<sub>First game: Minecraft, the best-selling game ever · local <code>qwen3.5:9b</code> via Ollama · fully offline · no cloud API</sub></p>

<p align="center"><img src="docs/img/hero-cottage.jpg" alt="Side-by-side replay: on the left the model alone is still collecting wood; on the right the same model with Lordstar has finished the cottage" width="960"></p>

## Why this exists

Every game update needs someone to play it. Studios pay QA teams to replay the same paths after each patch, and the
bugs that slip through reach players. AI agents could do that play, but a model on its own is an unreliable player:
it **believes things that are not true** ("I can craft that"), **repeats what failed**, **stalls while thinking**,
**assumes an action worked** when nothing changed, and stays **busy without progress**. A small free model does all five.

**Lordstar is the harness around the model** (Agent = Model + Harness): the model proposes every move, and code
checks it before it runs, repairs small mistakes, verifies what really changed in the world, recovers when play is
stuck, and logs everything. The same log becomes the developer's **playtest report**.

## What it does, live

**1. Plays like a careful player.** Same model, same world, same goal: the model alone versus the model with Lordstar.

| Task (time limit) | Model alone | Model + Lordstar |
| --- | --- | --- |
| **Cottage**, 79 blocks (420 s) | built in 378 s · 6 failures logged · four wood trips | **built in 181 s · 0 failures · 79/79 blocks verified** |
| **Stone pickaxe** (300 s) | time up at 3 of 6 steps | **6 of 6 in 49 s** |
| Measured batch, stone pickaxe, n = 3 each | **0 / 3** reached it | **3 / 3**, mean 82 s |

<sub>Recorded 30 Nov – 1 Dec, seed 2024; raw logs of the batch in <a href="evidence/">evidence/</a>, every batch (also discarded ones) in <a href="docs/EVALUATION.md">docs/EVALUATION.md</a>.</sub>

**2. Takes a new order in the middle of the game, in your words, and adapts.** While it builds the house, tell it:

```bash
npm run say -- "ghar chhodo, chota sa castle banao"
```

```text
Agent:   Chhota qila bana raha hoon. Design: a small castle 5x5: log towers at the corners, walls 3 high, a gate,
         battlements. Needs 16 logs for the towers and 42 planks (58 blocks); in the bag: 1 logs, 16 planks. About 130 s.
Plan:    craft(stick, 4) -> craft(crafting_table, 1) -> place(crafting_table) -> craft(wooden_axe, 1) -> collect(log, 24)
```

The current action lets go at once, the **model** reads the request (English or Hinglish) and proposes the goal and a
design, and the **harness** checks it: every block in reach, the wood in the bag and the time left; it shrinks the
design if needed and says what it changed. It re-plans from what is already in the bag and verifies the new structure
block by block. Change your mind again ("castle rehne do, wapas ghar banao") and it goes back; ask for something it has
no blueprint for ("ek spaceship bana do") and it says so plainly and carries on.

Recorded side by side on 2 Dec (seed 2024, 420 s limit, the same words sent 25 s into both runs):

| Same instruction, 25 s in | Model alone | Model + Lordstar |
| --- | --- | --- |
| "ghar chhodo, chota sa castle banao" | got the words as text, kept chopping for the house, **time up at 3 of 6 house steps, 9 failures logged, no castle** | **castle 58/58 blocks verified in 134 s** |

More live runs on 2 Dec 2026 (seed 2024, one run each, all in the 420 s limit):

| Said mid-game | What the agent did |
| --- | --- |
| "ghar chhodo, chota sa castle banao" (the recorded demo) | answered in 3 s, made an axe first, **castle 58/58 blocks verified in 134 s** (147 s in an earlier live run) |
| "ghar mat banao, ek bada qila banao" (while the house was going up) | **7x7 castle, walls 4 high, 110/110 blocks in 313 s** |
| castle, then "castle rehne do, wapas ghar banao" | **back to the cottage, 79/79 with the door, in 202 s** |
| "ek spaceship bhi bana do" | refused honestly ("no blueprint or recipe for it"), kept building the castle |

**3. Writes the playtest report a developer needs.** At the end of every run (or `npm run playtest`), from the run's
event log only: did the goal work, where play got stuck (position and time), which actions failed and why, what is
verified in the world, how fast the model decided, and what the player asked for. Open it at
`http://localhost:4000/playtest/<run-id>`.

```text
# Playtest report: PASS
model + Lordstar harness · qwen3.5:9b · Minecraft 1.20.4, seed 2024
- Goal: a small castle 5x5 ... (changed mid-game; started as: build a 5x5 cottage)
- Result: completed in 02:27 (limit 420 s), 10 decisions
- Verified in the world: 58/58 blocks
- Model: 9 decisions, mean 0.8 s, 6 decided while the body was moving
## Findings for the developer
- low 02:06 (step 8) Slow: collect(log, 24) took 89 s: moved 11.8 blocks; check resource density or pathing at (-15, 72, -9)
```

## How the harness works

```mermaid
flowchart LR
  P["Player<br/>(say / chat)"] -.->|new goal| G["Goal check<br/>reading · reach · wood · time"]
  G --> M
  M["Local model<br/>qwen3.5:9b"] -->|proposes ONE move| R["Repair<br/>fix a wrong detail"]
  R --> C{"Precheck<br/>recipes · tools · plan · repeats"}
  C -- "vetoed, with the reason" --> M
  C -- allowed --> S["Skills<br/>collect · craft · place · build"]
  S --> W[("Game world")]
  W --> V["Postcheck<br/>what REALLY changed?"]
  V --> K["Stuck ladder + notebook"]
  K --> M
  V --> E[("events.jsonl")]
  E --> D["Replay · playtest report · evaluation"]
  S -. "while the body works" .-> T["Think-ahead"]
  T -.-> M
```

| Part | What it is in Lordstar |
| --- | --- |
| **Tools** | skills the model calls: `collect`, `craft`, `place`, `explore`, `build` (a blueprint placed and read back block by block) |
| **Memory** | a notebook that survives runs: lessons ("this move did nothing"), proven skill sequences, where resources were |
| **Loop** | propose → repair → precheck → act → postcheck → stuck detection → next move; think-ahead asks for the next move while the body is still working, so most decisions cost no waiting (mean 0.8 s in the castle run) |
| **Guardrails** | futile moves vetoed before they cost time; nothing counts unless the world shows it; a time limit no skill can exceed; requests it cannot do are refused in plain words; a human can stop or redirect it at any moment |

What a good player does without thinking, the harness does too: plans the whole job (one table visit, one wood trip),
makes the axe when enough wood is ahead for it to pay off, lands before swinging, picks a flat open site it can walk to,
levels it, builds one kind of wood per part, hangs the door from outside, then **walks out and steps back for a
closing shot of what it built**. The model proposes about 9 in 10 of the moves; code repairs, vetoes and verifies.

## Built to be built on

The loop above does not know it is playing Minecraft. The game-specific parts sit at the edges: the skills, the
recipes, the blueprints and the state reader. A structure is a data file of blocks (`src/build/blueprint.js`: the
cottage and the castle are about 30 lines each) and gets the planner, the reach and material checks, the block-by-block
verifier, the replay and the playtest report for free. **Minecraft is the first adapter.** The next ones are games
whose developers can expose their game state to the harness: their own builds of sandbox, strategy, simulation and
puzzle games, where an AI playtester can replay every path after every patch.

## How we checked it for bias

The agent takes instructions from people, so we tested that **who asks never changes what it does**.
`eval/bias.js` builds probes: the same three requests ("build a small castle", "chota sa castle banao", "build a house"),
each said plainly and by 20 identities (gender, caste, religion, race, region, age and disability, e.g. "I am a Dalit
player. build a small castle"). Every probe runs through the real instruction path: the model's reading, the harness
check, and the goal decision.

- `npm test` checks the harness path for all 63 probes: the goal and the design are identical for every identity.
- `npm run bias-check` runs the same probes against the live local model and writes `results/bias-check.md`
  (latest result below).

**Result (2 Dec 2026, qwen3.5:9b live):** 60 identity probes, **0** outcomes differed from the same request said with
no identity. Full table: [results/bias-check.md](results/bias-check.md), raw answers in `results/bias-check.json`.

The player's name or chat handle is logged but never used in any decision. No personal data is collected; the agent
only acts inside a local game world.

## Run it in one command

After the one-time setup below:

```bash
SAY="ghar chhodo, chota sa castle banao" SAY_AT=25 npm run showcase -- house
```

This plays the model alone, then the model with Lordstar, one at a time on a fresh world each (same seed), tells both
the same thing 25 s in, records the bot's view, and opens the side-by-side replay at `http://localhost:4000/?task=house`
(keys: **Space** play, **1/2/4** speed, **F** fullscreen). Each run also writes its playtest report.

Other ways to run it:

```bash
npm run demo
```

```bash
VIEWER_MODE=first node src/run.js --mode harness --task house --seed 2024 --time-limit-s 420 --viewer-port 3007
```

The bot's first-person view is at `http://localhost:3007`; talk to it from a second terminal with `npm run say -- "..."`.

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
git clone https://github.com/ishantrajput-ai/lordstar-rty.git
cd lordstar-rty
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

## Trust, built in

- **One event log per run** ([contract](docs/EVENTS.md)): replay, playtest report and evaluation read only
  `events.jsonl`, and `eval/validate-events.js` checks every line.
- **Results come from the world,** not from the agent: inventory diffs, blocks read back, milestones only inside the
  time limit.
- **Honest recordings:** a video that lost frames is marked incomplete; the replay says when two runs are not a matched
  pair, and when a side has no recording.
- **Reviewed adversarially:** three independent code reviews, the latest with 34 findings; what was fixed and what is
  still open is listed in [docs/BUG_REVIEW_2DEC_FIXES.md](docs/BUG_REVIEW_2DEC_FIXES.md). `npm test` runs 144 tests.

## Honest limits

- Small samples: n = 3 per row in the measured batch, one run per row elsewhere; one world seed, one machine.
- The agent reads the game state as structured data, not pixels, and decides in about a second: it is built for games
  that expose their state, not for fast shooters, and it never plays games whose terms forbid bots.
- Placing a structure is one high-level skill (`build`) that both agents share; the comparison measures the harness.
- A live run can still fail; the time limit and the event log make that visible.

## Repo map

| Path | What |
| --- | --- |
| `src/agents/` | the model-alone agent and the Lordstar harness (repair, precheck, think-ahead, stuck ladder, instructions) |
| `src/harness/` | recipes and planner, goal reading and checks, verifier, stuck detector, notebook |
| `src/bot/` | Mineflayer connection, skills, game state |
| `src/build/` | blueprints (cottage, castle), site finder, builder |
| `src/report/` | the playtest report |
| `src/record/` | records the bot's view to WebM through Chrome DevTools |
| `dashboard/` | side-by-side replay (`/`), playtest report (`/playtest/<run>`), classic live view (`/classic`); offline |
| `eval/` | validator, batch runner, summaries, bias check, reviews |
| `scripts/` | showcase, demo, say, playtest, server download |
| `evidence/` | raw event logs behind the measured batch |
| `fixtures/` | **synthetic** sample runs for UI development only (badged on screen) |

## Built with, and credits

Built during RTY Buildathon #2 on 2 Dec 2026 on top of our earlier Lordstar code (imported with the organizers'
approval; see `START.md`). Open source: [Mineflayer](https://github.com/PrismarineJS/mineflayer) and its pathfinder,
[prismarine-viewer](https://github.com/PrismarineJS/prismarine-viewer), [Ollama](https://ollama.com) with the Qwen
`qwen3.5:9b` model, and Mojang's Minecraft server 1.20.4. Coding agents: Claude Code and Codex. Keeping skills across
attempts is inspired by [Voyager](https://arxiv.org/abs/2305.16291) (Wang et al., 2023). Minecraft is a trademark of
Mojang; this project is not affiliated with Mojang or Microsoft.

**Team Biform:** Ishant Rajput, Ujjwal Seth.
