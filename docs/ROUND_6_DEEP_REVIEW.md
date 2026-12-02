# Lordstar round 6 deep review

Reviewed commit `0907c5f` on `codex/house-task`, which includes the cottage agent and the task-aware evaluator. The requested deliverable is this review. The source, dashboard, eval code, server scripts, and recorded evidence are unchanged by this review commit.

**Fix before re-recording**

Prevent the reset retry from deleting a live world. Verify the actual cottage blueprint before awarding completion. Apply one deadline through the agent, builder, and scorer. Point the live launcher to the live view and make the recording picker reject incomplete or incompatible pairs.

**Severity**

P0 can destroy an active world. P1 can stop a demo, award a wrong result, or present the wrong evidence. P2 can distort a diagnostic, weaken an experiment, or make recovery harder. Findings marked **Reproduced** were exercised with bounded local mocks against the existing code. The other findings are traced through the source.

## Server and stage launch

### 01 · P0 · A failed reset retry can delete a world still in use

The initial reset checks that the old server stopped and port 25565 is free. The retry path discards the return code from `stop.sh`. If Java remains alive after a generation timeout or exception, the next pass deletes `world` and `logs`, truncates `server.out`, and overwrites the PID. The last failed attempt also removes the PID even when shutdown failed. Separately, two launchers using different output folders can both operate on the same world. They have no common lease held from reset through the end of gameplay.

**Suggested fix**

Require successful shutdown and a free port before every deletion. Preserve the PID on shutdown failure. Acquire an exclusive lease for the world and port before reset, hold it through gameplay and cleanup, and use it from demo, showcase, and matrix launchers.

[Reset retry](../server/reset-world.sh#L17-L45) · [Stop failure](../server/stop.sh#L13-L23) · [Matrix loop](../eval/run-matrix.js#L139-L156) · [Showcase loop](../scripts/showcase.sh#L18-L24)

### 02 · P1 · The live launcher opens the recorded view

`scripts/demo.sh` opens `/` and starts an agent without `--record`. The root page only plays recordings. The live viewer and P, F, and V controls in the runbook are for `/classic`. The default live demo can therefore show a stale replay or an empty picker while the agent is playing. Showcase also opens `/` without the requested task and treats any listener on its dashboard port as a reusable server.

**Suggested fix**

Open `/classic` for the current live pickaxe demo. Open `/?task=house` or `/?task=pickaxe` for showcase. Verify through a bounded readiness check that the listener is a Lordstar dashboard serving the intended run directory. Update the runbook and printed URLs together.

[Live launcher](../scripts/demo.sh#L37-L48) · [Showcase launcher](../scripts/showcase.sh#L26-L31) · [Dashboard routes](../dashboard/server.js#L12-L17) · [Runbook](DEMO_DAY.md#L18-L26)

### 03 · P2 · Process ownership checks can stop the wrong process

`stop.sh` accepts a stale PID if the command line contains `server.jar`, which can also be true of another checkout's Java process. The runbook also suggests killing whichever process has the viewer port. Reusing an occupied port and stopping a process both need an ownership check.

**Suggested fix**

Store and verify the PID, process start identity, and the expected server directory and executable. Have the runbook stop only the process the launcher started.

[Stop script](../server/stop.sh#L5-L23) · [Recovery instructions](DEMO_DAY.md#L28-L35)

### 04 · P2 · Preflight and watchdog can disagree with the actual launch

Preflight marks Node 20 green. The locked Mineflayer and Minecraft protocol packages declare Node 22 or newer. Preflight also checks fixed ports while the launchers read `DASHBOARD_PORT`, and the Ollama readiness probes accept any HTTP status that reaches curl without a transport error. The matrix gives a child the gameplay limit plus 180 seconds from spawn. Warm-up alone can take up to 240 seconds before the gameplay clock starts. That reduces the usable playing time even when a slow warm-up succeeds.

**Suggested fix**

Align the supported Node version with the lockfile, use the launcher's resolved ports and endpoints in preflight, and check HTTP success and model availability. Separate startup and gameplay watchdogs so startup time is bounded and every accepted run gets its planned budget.

[Preflight](../eval/preflight.js#L200-L220) · [Locked Minecraft dependencies](../package-lock.json#L1292-L1329) · [HTTP probe](../scripts/demo.sh#L18-L29) · [Matrix watchdog](../eval/run-matrix.js#L109-L118) · [Warm-up timeout](../src/llm/ollama.js#L7-L13) · [Run clock](../src/run.js#L41-L74)

### 05 · P2 · A viewer port check can still race its actual bind

The runner probes the viewer port and closes the probe before importing and starting the viewer. Another listener can acquire the port in that interval. The installed viewer binds asynchronously, so an ordinary surrounding try/catch does not contain an unhandled server bind error. A viewer startup failure should leave gameplay and logging available.

**Suggested fix**

Handle errors from the real HTTP listener and report readiness only after it starts listening. Disable video on bind failure and continue gameplay. Exercise this path with a local bind-error test.

[Port probe](../src/bot/connect.js#L5-L9) · [Viewer startup](../src/bot/connect.js#L45-L61)

## Cottage construction and agent lifecycle

### 06 · P1 · The house verifier can award 79/79 to the wrong structure

**Reproduced.** A fake world with plank pillars, log walls and roof, stone filling all three windows, and air above the lower door block returned `{placed:79,total:79,complete:true}`. The verifier accepts either wood type in every shell slot, counts the lower door block alone, and leaves openings and interior out of the check. The classifier can emit `house_door` from that completion result. Existing footage needs inspection or a readback audit before making a stronger claim about the exact structure.

**Suggested fix**

Use one blueprint verification function for placement progress and milestones. Check the material class of each occupied slot, both matching door halves and their block states, and the required empty openings. Reserve final completion for a full-world readback that passes all predicates.

[Builder readback](../src/build/builder.js#L186-L216) · [Blueprint slots](../src/build/blueprint.js#L161-L178) · [Skill result](../src/bot/skills.js#L516-L532) · [Milestone emission](../src/classifier.js#L19-L29)

### 07 · P1 · Site leveling can spend the cottage's planned inventory

**Reproduced.** A site with one fill block passed site selection. Starting with the exact 12 logs, 66 planks and a door, the builder spent an oak plank leveling the site and stopped at 77/79 with `missing_ingredients`. The material milestone and planner count the shell but the accepted site can require extra fill.

**Suggested fix**

Calculate required fill by candidate site before committing to it. Reserve separate fill blocks or choose a site that fits the current stock. Reuse that budget in planning, the material milestone, and the builder.

[Site limits and candidates](../src/build/builder.js#L32-L33) · [Site checks](../src/build/builder.js#L79-L88) · [Fill material](../src/build/builder.js#L159-L177) · [Material milestone](../src/classifier.js#L25-L29) · [House planning](../src/harness/knowledge.js#L140-L148)

### 08 · P1 · The action deadline does not stop world changes

**Reproduced.** With an existing shell, one door, and a deadline already expired by one second, the builder still placed the door and returned 79/79. Outside the builder, a decision can start near the cutoff and wait up to an entire inference timeout. The shared action wrapper starts the skill before checking remaining time, grants at least 500 ms, then settles and reads milestones. Its timeout races the skill promise without cancelling the skill itself. Leveling, clearing, setup, and hanging the door can run outside the placement loop's budget. The episode can say completed or proceed to the camera outro while late world mutations occur.

**Suggested fix**

Use one monotonic deadline and cancellation signal for inference, macro operations, and skills. Check before each world-changing operation, including both sides of any await that precedes a placement. Quiesce or time out cleanup before writing `run_end` and entering the outro. Keep late observations diagnostic only.

[Naive loop](../src/agents/naive.js#L31-L57) · [Harness decisions](../src/agents/harness.js#L132-L152) · [Shared action timeout](../src/agents/shared.js#L60-L94) · [Build and hang door](../src/build/builder.js#L270-L336) · [Outro](../src/run.js#L83-L93)

### 09 · P1 · A site the builder accepts can permanently block its own door

**Reproduced.** A leaf in the upper door slot was accepted as clearable during site selection. The builder cleared its room and windows and later checked or cleared the lower door cell, leaving the upper leaf in place. A mock placement API that requires both door cells free stopped at 78/79. Site selection also treats some leaf-obstructed exit spots as suitable, while the final door placement requires an actually free standing spot.

**Suggested fix**

Use the same two-block clearance and standability predicates in site selection and door placement. Clear both door cells and verify there is a walkable exit before committing to the shell.

[Site checks](../src/build/builder.js#L72-L112) · [Clearing and door placement](../src/build/builder.js#L282-L336)

### 10 · P1 · Death and disconnect can disappear from the result

A death listener sets `reason = 'died'`, then the awaited agent loop assigns its own result to the same variable. Mineflayer can auto-respawn, and checks at the top of a loop can miss the dead state while a skill or inference is pending. The `kicked` handler rejects the connect promise, which has already resolved on spawn. A kicked bot can keep the agent waiting or return a timeout, obscuring why the attempt ended.

**Suggested fix**

Latch the first terminal event after spawn, cancel inference and actions on death, kick, and disconnect, and write the terminal cause once. Distinguish an ordinary in-game death from infrastructure loss in the final log and matrix policy.

[Run outcome assignment](../src/run.js#L68-L85) · [Connection lifecycle](../src/bot/connect.js#L13-L33) · [Loop health check](../src/agents/naive.js#L31-L33)

### 11 · P2 · Skill success and verifier intent can lose the requested state change

**Reproduced.** A log was broken but never made it into the inventory. Collect returned success with an empty bag. A mock occluded nearest log was retried four times after failed digs because fallback approach only checked distance and the failure never blacklisted the target. In a separate pure check, a request to place a crafting table with only logs expanded to craft planks and craft the table, then stopped without placing it. Crafting itself treats some timeouts waiting for inventory to settle as successful.

**Suggested fix**

Require measured inventory deltas for resource success, distinguish partial changes, and recheck visibility after approaching. Blacklist a persistent failure for a bounded time. Keep completion of the requested placement explicit, and give inventory settlement failure its own outcome.

[Collect and approach](../src/bot/skills.js#L67-L163) · [Craft settlement](../src/bot/skills.js#L274-L317) · [Verifier placement expansion](../src/harness/verifier.js#L139-L151)

### 12 · P2 · Look-ahead accepts a changed state when the plan string matches

**Reproduced.** Simulating collection predicted four oak logs. Replacing them with four spruce logs still produced the same next house plan key, so the look-ahead gate accepted the speculative result. The original model prompt includes inventory, position, nearby blocks, lessons and bans. Comparing the plan and table-nearby flag cannot establish that the facts supplied to the model still hold.

**Suggested fix**

Fingerprint the relevant prediction inputs and compare them to a canonical actual observation before using a speculative reply. Start by restricting speculation to deterministic steps whose postconditions are verified.

[Speculation acceptance](../src/agents/harness.js#L95-L103) · [Speculative prompt](../src/agents/harness.js#L194-L208) · [Simulated state](../src/harness/knowledge.js#L181-L207)

### 13 · P2 · Manual notebook provenance can name a different parent from the one used

The runner reads `last_run_id` before warm-up. The harness opens the notebook again after warm-up and connection. Manual runs use a common memory directory by default and write it on every step without atomic replacement. Another run can replace or partially write the notebook between the two reads. A learning curve can identify the wrong parent, and a manual cottage attempt can pick up pickaxe or other-seed notes. The matrix already isolates the batch directory.

**Suggested fix**

Load one immutable starting snapshot and record the parent from that same snapshot. Scope manual memory by task and evaluation, and atomically replace notebook files. Treat a mismatched parent as new context in the learning view.

[Provenance read](../src/run.js#L23-L34) · [Second load](../src/agents/harness.js#L48-L55) · [Notebook writes](../src/harness/memory.js#L18-L28) · [Default manual memory](../src/config.js#L25-L29) · [Matrix isolation](../eval/run-matrix.js#L57-L69)

### 14 · P2 · Successful build steps can look stalled in live telemetry

The builder recomputes readback progress after each placement, but the skill supplies no progress callback. `built` and milestones are emitted only when the monolithic build action returns. This both delays the visible wall and roof timestamps and pays for repeated readback scans whose result is discarded.

**Suggested fix**

Publish rate-limited verified progress and first-observed milestone times during the operation. Skip unnecessary intermediate scans when progress has no consumer. Preserve a full final verification.

[Progress hook](../src/build/builder.js#L258-L265) · [Placement loop](../src/build/builder.js#L298-L315) · [Skill call](../src/bot/skills.js#L498-L512) · [Log emission](../src/agents/shared.js#L77-L94)

### 15 · P2 · Cottage progress can combine observations from different sites

An unloaded chunk is counted as absent blocks. An unreachable build may then clear its saved origin if that readback says zero, even if the old partial structure still exists. Stage milestones already credited by the tracker remain set. Candidate selection has a related availability problem. It tries only the top four geometric sites with synchronous path searches before reporting failure. A bounded fake pathfinder with only the fifth site reachable returned no site.

**Suggested fix**

Distinguish unloaded from absent, and revalidate the saved origin when it becomes visible. Bind cottage completion and phase credit to one site. Expand candidate search incrementally under a shared time budget, and distinguish a path failure from a lack of building space.

[Site ranking and path search](../src/build/builder.js#L95-L152) · [Missing readback](../src/build/builder.js#L186-L187) · [Origin reset](../src/bot/skills.js#L498-L532) · [Milestone retention](../src/classifier.js#L42-L48)

## Recorder and replay integrity

### 16 · P1 · Recorder failures can kill the run or leave Chrome behind

**Reproduced.** A `CHROME_PATH` that existed but was a directory raised an unhandled child-process `error`. Node exited with code 1 before the caller's promise rejection handler ran. The recorder also schedules drain work every second even when a drain can take longer. Append errors can escape the interval's async callback. Cleanup follows successful drain, so the runner's 15-second timeout can let it exit without killing Chrome. Reconnecting to a fresh CDP target can also clear the lost flag without showing that it resumed the original recording.

**Suggested fix**

Handle child spawn errors before waiting for CDP, bound every CDP readiness operation, and use a single in-flight drain. Guarantee Chrome and temporary-profile cleanup in a bounded finalizer. Mark footage incomplete unless the original recording was drained and finalized.

[Spawn and CDP startup](../src/record/recorder.js#L114-L154) · [Drain, reconnect, stop](../src/record/recorder.js#L161-L205) · [Runner fallback and finalization](../src/run.js#L46-L53) · [Recording metadata](../src/run.js#L91-L105)

### 17 · P1 · A broken recording can empty the picker, while missing video can get listed

The catalog parses the first and last log lines without isolating per-run errors. A torn line or concurrent deletion can turn the whole endpoint into an empty array. Other entries are listed even if the log lacks a terminal event, the media file is absent or empty, or metadata says the recording is incomplete. Showcase only checks the runner exit status. The runner exits zero on an aborted attempt, and missing recordings can also leave gameplay exit zero. The script can print “Done” without a playable pair.

**Suggested fix**

Validate each recording's metadata, terminal event and media file independently. Surface incomplete clips as unavailable and keep valid clips visible. Have showcase check both intended recording IDs and publish success only when both are ready to play.

[Catalog and catch](../dashboard/server.js#L126-L146) · [Catalog endpoint](../dashboard/server.js#L177-L179) · [Showcase completion](../scripts/showcase.sh#L18-L31) · [Recorder status and exit](../src/run.js#L91-L105)

### 18 · P1 · The comparison can claim the same setup for an unmatched pair

**Reproduced.** Default selection paired a seed-42 full run with a newer seed-7 naive run even though the seed-42 naive run was available. Selection primarily filters by task and can fall back across tasks if a side is missing. Manual pickers expose all records, and the API omits model, so the client cannot enforce the claim of a shared world, model and goal. The current local cottage and pickaxe defaults match on task, seed and model. The mock demonstrates what can happen when more runs are added.

**Suggested fix**

Select, or require explicit override for, a pair matched on task, seed, model and budget. Keep mode and full-harness variant visible. Show each side's metadata and disable the matched comparison claim when a compatible recording is missing.

[Pair selection](../dashboard/public/watch-model.js#L99-L105) · [Picker and fallback](../dashboard/public/watch.js#L168-L194) · [Catalog metadata](../dashboard/server.js#L131-L146) · [Comparison copy](../dashboard/public/watch.html#L12-L18)

### 19 · P1 · Rapid selection can pair one clip with another run's events

**Reproduced.** The newer video was installed while the overlay used a quote from the older pending event request. The code protects the final video assignment by run ID, but commits the event array before the guard. A second mock showed the global synthetic badge disappearing when a real right side finished loading after a synthetic left side.

**Suggested fix**

Use a generation or abort controller per side and publish metadata, events and media as one selection. Derive the synthetic label from both committed sides and mark a side while any synthetic recording is displayed.

[Selection and badge state](../dashboard/public/watch.js#L45-L59) · [Concurrent initial load](../dashboard/public/watch.js#L192-L219)

### 20 · P1 · Replay can declare victory where the evaluator records failure

**Reproduced.** A timeout with just one rung, `house_door` at 420001 ms for a 420-second run, passed the replay victory predicate. Replay credits late milestone events and uses the task's last rung as the finish test. Other terminal states are all rendered “Time up,” including death and abort. Its “mistakes” totals also compare naive failure events with harness detections, pre-action vetoes and repairs, which answer different questions.

**Suggested fix**

Use the evaluator's unique in-budget six-rung policy for replay. Keep terminal status and measured score visible separately, and label event counts by what they actually represent.

[Replay milestone and event counting](../dashboard/public/watch-model.js#L62-L85) · [Replay finish and labels](../dashboard/public/watch.js#L118-L130) · [Evaluator credit](../eval/summarize.js#L35-L41)

### 21 · P2 · Replay retains large videos and loses media synchronization

Both clips are fetched as whole blobs. Replaced object URLs are never revoked, and an HTTP error can turn into a blob the player tries to decode. The shared event clock advances through buffering. Seeking uses estimated event or tail offsets without enforcing the playable range. Both logs are scanned each animation frame even when paused. The current local cottage clips total 348,167,886 bytes (about 332 MiB) before decoder buffers. On the server, an asynchronous file read failure after `stat` has no stream error handler.

**Suggested fix**

Use same-origin range playback directly, surface media errors, and synchronize event time to playable media. Release replaced media, use indexed event lookup, and close streams on read error or client disconnect.

[Video loading](../dashboard/public/watch.js#L45-L59) · [Seeking](../dashboard/public/watch.js#L73-L85) · [Render clock](../dashboard/public/watch.js#L134-L149) · [Replay scan](../dashboard/public/watch-model.js#L37-L85) · [HTTP video stream](../dashboard/server.js#L148-L168)

## Measurement and explainability

### 22 · P1 · Standalone reporting can change the sample through aborted, duplicated or unmatched runs

The matrix rejects an aborted attempt. Standalone summary accepts a schema-valid abort and counts it in the denominator. An early-aborted house attempt is an especially misleading example because the fallback header drops `task`, so the run defaults to pickaxe. Recursive summary accepts every matching log path, including copied logs with the same run ID. The dashboard collapses those same IDs, selecting the first occurrence for SSE and the last for recording lookup. Finally, runs with different seeds, budgets, models or evaluation IDs can be averaged into one same-task mode row. The story marks settings “Mixed,” but its preliminary rule only checks row sizes.

**Suggested fix**

Share a scored-run eligibility policy between matrix, summary and dashboard. Preserve task metadata on every startup outcome. Use a stable composite run identity with duplicate detection. Group or pair by comparable settings and disclose excluded and unmatched runs with counts.

[Matrix eligibility](../eval/run-matrix.js#L158-L173) · [Standalone aggregation](../eval/summarize.js#L176-L191) · [CLI discovery](../eval/summarize.js#L228-L234) · [Aborted header](../src/run.js#L78-L85) · [Dashboard identity](../dashboard/server.js#L92-L107) · [Replay identity](../dashboard/server.js#L126-L129) · [Story mixed settings and preliminary rule](../eval/report.js#L38-L52) · [Story sample status](../eval/report.js#L81-L91)

### 23 · P1 · Report publication can leave the pitch and dashboard on different batches

The matrix writes summary files first and report files second, using direct overwrites. The dashboard reads `summary.json` and the pitch reads `report.json`. An interruption or write failure between output files can show fresh dashboard numbers alongside old pitch numbers, and a reader racing a write can get invalid JSON. The final-eval wrapper also logs each subrun status but returns the status of its trailing echo pipeline. It can print “ALL DONE” after a failed matrix. When all subruns succeed, each one overwrites the same result directory, leaving the final no-planner report in place of a single combined comparison.

**Suggested fix**

Build one validated report generation in a temporary location and publish it with one atomic pointer or manifest. Have all result readers use that generation. Make final-eval forward failures and publish its three subruns as one intentional comparison only after validation.

[Matrix publication](../eval/run-matrix.js#L181-L187) · [Summary writes](../eval/summarize.js#L220-L224) · [Report writes](../eval/report.js#L181-L188) · [Story reader](../dashboard/server.js#L209-L214) · [Pitch reader](../eval/pitch-numbers.js#L47-L54) · [Final evaluation wrapper](../scripts/final-eval.sh#L24-L36)

### 24 · P2 · The ablations measure component bundles

Plan-only still has deterministic fallback, auto-table pickup, and hidden postchecks affecting its next action. No-planner still receives verified house state and the shared high-level builder. A gap between these configurations is evidence about those compositions. It cannot be assigned solely to the planner, verification, memory, or language-model skill.

**Suggested fix**

Document the exact switches and remaining common controls in the report. If a causal attribution matters, define and test toggles that isolate the named component. Keep current evidence described as a system or configuration comparison.

[Variant flags](../src/agents/harness.js#L50-L64) · [Reflexes](../src/agents/harness.js#L112-L131) · [Fallback](../src/agents/harness.js#L182-L190) · [Postcheck and table control](../src/agents/harness.js#L220-L231) · [House state](../src/bot/skills.js#L516-L532)

### 25 · P2 · “Handled failures” and “LLM calls” do not measure recovery and requests

The shared failure record sets `handled` from whether the guard is enabled. A guarded run can count a failure as handled without recovering. The summary counts accepted decisions tagged `llm` as calls, omitting retries and discarded speculative inference. A failed naive inference logs 0 ms, while the harness can record 30000 ms for an immediate connection error. A repaired macro's first action can be attributed to the LLM even when the executed action was generated by code. These fields are unsafe as-is for comparing inference latency, model contribution, or actual recoveries.

**Suggested fix**

Log each inference request and its wall time, outcome and speculative status. Record model intent, executed action and recovery outcome separately. Keep exposed wait and model processing as distinct latency measures.

[Naive inference failure](../src/agents/naive.js#L39-L53) · [Harness failure and repair](../src/agents/harness.js#L138-L190) · [Failure attribution](../src/agents/harness.js#L220-L231) · [Shared failure log](../src/agents/shared.js#L90-L94) · [Summary counters](../eval/summarize.js#L44-L57)

## Verification scope

- All four existing local showcase event logs passed the validator on the review base. The mixed summary and report produced separate Stone pickaxe and Cottage tables, with n = 1 per mode for each task. These checks verify the event schema and task separation. The builder mocks show how a structurally wrong cottage could also produce a valid log.
- All 108 tests passed with `npm test`.
- Local mocks exercised house material and door readback, site leveling, expired-deadline placement, upper-door clearance, collection, look-ahead, recorder startup, replay pairing, overlay selection, synthetic labeling, and replay victory.
- No Minecraft world was reset or edited. No real agent, Ollama inference, or browser load test was run for the review. The destructive and process-race paths were established by tracing code and were left untriggered.
