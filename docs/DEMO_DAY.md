# Demo day runbook (Wed 2 Dec, 3–7 PM IST)

Goal: one clean live run of Lordstar next to a recorded naive run, with a recorded backup ready.

## The night before
1. Charge the laptop, bring the charger. **Plug in during the demo** (battery saver slows the model).
2. `git pull` then `npm install`, then `npm test` (all green).
3. Pull the model once so it is on disk: `ollama run qwen3.5:9b "hi"`.
4. **Record the backup video** (below) and copy it to a USB stick and your phone.
5. Run `npm run preflight` and fix every red line.

## Before you go on stage (silent mode, 10 minutes ahead)
1. **Quit** Chrome, ChatGPT, Codex, Slack, Zoom, Spotify, Docker (Cmd+Q, not just closing windows).
2. Wi-Fi is not needed. Turn it off if the venue network is noisy; nothing here uses the internet.
3. Run `npm run preflight --latency`. Want: all green, latency under 2.5 s. Amber memory = quit more apps.
4. Open **Terminal only** and the browser tab for the dashboard. Nothing else.

## Live run
```bash
scripts/demo.sh 2024 1 300
```
This resets the world, opens the live dashboard at `localhost:4000/classic`, and starts Lordstar (first-person view embedded).
(`localhost:4000/` is the side-by-side replay of recorded runs; the live view is `/classic`.)
- Press **P** (presenter mode) and **F** (fullscreen). Press **V** to make the bot's view fill the screen if the audience
  should watch the game; press **V** again to return to the scoreboard.
- Left column: pick the best recorded naive run from the dropdown and let it replay at 1x.
- A run takes about 60–100 s when it goes well. The time limit is 300 s.

## If something goes wrong
| Problem | Do this |
| --- | --- |
| Live run is slow or stuck | Say "the live agent is still on this step", keep talking, switch to **view 5** (saved results) at the cue. |
| Run times out (it can: one in three failed in earlier batches) | Say so honestly, show the final-batch numbers in view 5 and the backup video. |
| Dashboard won't load | `pkill -f dashboard/server.js; npm run dashboard` then reload. |
| Viewer shows NO SIGNAL | Port 3007 may be busy: `lsof -i tcp:3007` shows who holds it. Stop it only if it is an old `node src/run.js` of ours, then re-run `scripts/demo.sh`. The run works without the view. |
| Server won't start | `bash server/stop.sh; bash server/reset-world.sh 2024` |
| Model feels slow (>3 s per move) | You still have apps open. Quit them, or play the backup video. |
| Total failure | Play the backup video and walk through view 5 and `docs/EVALUATION.md`. |

## Side-by-side comparison (recorded, one run at a time)
The comparison is recorded so the two agents never share the machine: first the LLM alone, then the LLM with the
Lordstar harness, same seed, a fresh world for each, the bot's own view saved as video.
```bash
npm run showcase -- house      # the cottage: log pillars, windows, pyramid roof, door (420 s limit)
npm run showcase -- pickaxe    # the stone-pickaxe ladder (300 s limit)
```
Then open `http://localhost:4000/?task=house` (or `?task=pickaxe`): both videos play in sync with what each agent
thought, what the harness blocked or repaired, and the milestone ladder. Keys: Space play, 1/2/4 speed, F fullscreen.
Before recording: **on the charger** (`pmset -g batt` must say AC Power; on battery the GPU throttles and decisions
take 5-25 s instead of ~1.5 s), the compare page **closed** (the two videos hold ~270 MB and push the machine into swap),
and games or other heavy apps quit.

## Recording the backup video
1. Silent mode first (above). Run `scripts/demo.sh 2024 1 300`.
2. When the dashboard opens: **P**, **F**, then press **Cmd+Shift+5** and choose "Record Entire Screen" (add the mic to narrate).
3. Record until the run finishes (about 2 minutes). Save two or three takes; keep the best (the one that finished).
4. Also record 20 seconds with **V** pressed, the bot's view full screen, for the opening of the pitch.

## Numbers to say (from the saved report only)
See `docs/PITCH.md`; run `node eval/pitch-numbers.js` before rehearsing. Always say: three runs each, one world seed, preliminary.
