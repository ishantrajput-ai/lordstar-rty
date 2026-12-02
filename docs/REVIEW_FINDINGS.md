# Lordstar adversarial review

Reviewed the agent and server at `7b68970`, including the stage commands and the data path into the dashboard and report. Severity is based on demo impact. Scenarios below are code-path reproductions unless marked as a Node mock. The review used no live game fault injection.

## Critical

### 1. A viewer port collision can terminate the agent before the first event

[src/bot/connect.js:37](../src/bot/connect.js#L37) · [src/run.js:23](../src/run.js#L23)

The installed `prismarine-viewer` starts an HTTP listener without an error handler. A busy port causes an asynchronous `EADDRINUSE` on that listener, outside the synchronous `try/catch` around setup. Viewer setup runs before `run_start`, so a process crash can leave an empty log and no score.

**Scenario.** Leave a previous viewer or another local process on 3007 and start the live command printed by the dashboard.

**Suggested fix.** Give the viewer listener an error handler before binding. Publish its URL only after it binds successfully, and continue the bot run with the viewer disabled on conflict. Rehearse the fallback on the stage laptop.

### 2. Reset can delete the world while an old Java server is still using it

[server/reset-world.sh:9](../server/reset-world.sh#L9) · [server/reset-world.sh:20](../server/reset-world.sh#L20) · [server/stop.sh:3](../server/stop.sh#L3)

Reset waits up to 30 polls after sending TERM, then drops the PID and deletes the world even if Java is still alive. The stop script drops the PID immediately. A failed readiness check also leaves its newly started process running. Depending on how the old process exits, the next boot can encounter a busy port or an inconsistent world.

**Scenario.** Reset during a slow save, or run stop followed immediately by reset. A startup timeout followed by another reset exercises the other branch.

**Suggested fix.** Check prerequisites before stopping the server. Verify the recorded process belongs to this instance, confirm its exit before touching world files, retain the PID until cleanup completes, and reap a failed startup.

## High

### 3. The wall-clock deadline permits late work and late completions

[src/agents/naive.js:29](../src/agents/naive.js#L29) · [src/agents/harness.js:91](../src/agents/harness.js#L91) · [src/agents/shared.js:46](../src/agents/shared.js#L46) · [eval/summarize.js:29](../eval/summarize.js#L29)

Both loops check the deadline at step entry. Naive can then wait for a 60-second request. Harness can make up to three 30-second attempts and, for a remembered resource, await an internal navigation call before the skill timer starts. The skill gets at least 500 ms even after time expires, followed by a 250 ms settle and milestone sampling. The summary counts the sixth event regardless of its timestamp relative to the budget.

**Scenario.** Start the final decision just before expiry and deliver a valid stone-pickaxe craft reply just after expiry. The craft can still run and the reported outcome can be a completion. A late harness collection from a remembered location can spend up to 40 seconds on its preliminary walk.

**Suggested fix.** Pass one absolute deadline and cancellation signal through requests, retries, preliminary travel, skills and settlement. Refuse new work after expiry. Apply the same in-budget timestamp rule to both modes and audit legacy runs against it.

### 4. The skill timeout leaves work and timers alive

[src/agents/shared.js:50](../src/agents/shared.js#L50) · [src/bot/skills.js:64](../src/bot/skills.js#L64) · [src/bot/skills.js:124](../src/bot/skills.js#L124) · [src/bot/skills.js:136](../src/bot/skills.js#L136) · [src/bot/skills.js:166](../src/bot/skills.js#L166)

Losing a promise race does not cancel the skill. The timeout only asks the pathfinder to stop. Crafting, equipping, digging, placing and manual controls can still run. Explore can catch a stopped route and try another. The successful side of the race also leaves its timer armed, so timers from earlier steps can fire during the final action.

**Scenario.** Let an inventory transaction or route retry straddle the deadline. State can change after `action_result` or after `run_end` while shutdown is in progress.

**Suggested fix.** Cancel the underlying operations, clear each timer in `finally`, check cancellation before retries and transaction entry, and clear movement controls on every exit. Wait briefly for quiescence before sampling final state.

### 5. Startup failures can leave the dashboard waiting and the report stale

[src/llm/ollama.js:5](../src/llm/ollama.js#L5) · [src/bot/connect.js:9](../src/bot/connect.js#L9) · [src/run.js:20](../src/run.js#L20) · [src/run.js:44](../src/run.js#L44) · [eval/run-matrix.js:55](../eval/run-matrix.js#L55) · [eval/run-matrix.js:109](../eval/run-matrix.js#L109)

The dashboard sees no start while Ollama warms up and Minecraft connects. Warm-up alone can wait four minutes. The catch path then writes an aborted `run_start` without required `synthetic`, which the dashboard and validator reject. Agent exit code zero lets the matrix continue. It validates only after the batch and has no child watchdog, so the previous report can still be on screen after a failed attempt.

**Scenario.** Start with Ollama stopped, the configured model missing, or a server that kicks the bot before spawn. A responsive socket that stalls during warm-up delays the error further.

**Suggested fix.** Preflight both services and show a distinct startup state with a bounded wait. Write contract-valid terminal telemetry for startup faults, propagate an infrastructure outcome to the matrix, validate each child immediately and enforce a watchdog. Publish the new report only after validation and display its batch identity.

### 6. Death, disconnects and kicks have no single terminal path

[src/bot/connect.js:6](../src/bot/connect.js#L6) · [src/bot/connect.js:9](../src/bot/connect.js#L9) · [src/run.js:36](../src/run.js#L36) · [src/bot/state.js:30](../src/bot/state.js#L30)

The kick/error rejection handlers only affect the promise waiting for initial spawn. There is no run-wide stop signal on end, kick or bot error. Death sets a local reason without canceling pending work. The awaited agent's return can overwrite it, and Mineflayer's default respawn can restore health before the next poll. The loops poll health only at turn boundaries. Sampling a disconnected entity can also throw.

**Scenario.** A bot gets kicked, the server exits, or the bot dies while a model request, dig or craft is pending. Depending on timing the loops can wait, report `aborted` or `timeout` instead of `died`, or still score progress from that step.

**Suggested fix.** Latch the first terminal outcome, cancel in-flight work, and finalize the log once. Close a partially connected bot on startup failure. Test death just before a milestone, server exit during crafting and kick during a model call.

### 7. Log creation can overwrite earlier evidence, and a write failure can prevent finalization

[src/config.js:33](../src/config.js#L33) · [src/events.js:6](../src/events.js#L6) · [src/events.js:16](../src/events.js#L16) · [src/run.js:12](../src/run.js#L12) · [src/run.js:49](../src/run.js#L49)

The file is truncated on open. A repeated explicit run ID, or standalone starts for the same mode and index in the same second, can overwrite or interleave logs. Constructor failure is outside the lifecycle handler. If a later write fails because storage is full, the terminal write can fail for the same reason. Event time uses the wall clock, so a clock correction can make events non-monotonic. The logger reads the clock twice for the first event, so crossing a millisecond boundary can produce nonzero `run_start.t` and fail strict validation.

**Scenario.** Repeat a rehearsal with the same `--run-id`. Alternatively, run on a nearly full volume and let the final append fail. Hard process loss can leave only a partial last line or no terminal event.

**Suggested fix.** Create the log exclusively, refuse duplicate IDs and serialize writes. Use a monotonic elapsed clock. Route storage errors through a separate terminal status and make the runner report incomplete logs explicitly.

## Medium

### 8. The comparison changes the policy and the information available to it

[src/agents/naive.js:8](../src/agents/naive.js#L8) · [src/agents/naive.js:41](../src/agents/naive.js#L41) · [src/agents/shared.js:7](../src/agents/shared.js#L7) · [src/agents/harness.js:18](../src/agents/harness.js#L18) · [src/agents/harness.js:77](../src/agents/harness.js#L77) · [src/agents/harness.js:122](../src/agents/harness.js#L122)

Both use the same configured model and warm-up, shared state extractor, base skill code, action schema, milestone predicates and core-six stopping target. Neither gets screenshots. Naive sees the full ladder through furnace and six recent action summaries. Harness sees a current subgoal, up to five planner steps, verified feedback, remembered lessons and banned actions. Its system message asks for shorter thoughts, it can retry and fall back, and its remembered-coordinate travel is an internal action unavailable to the baseline. The timeout budgets also differ.

**Scenario.** With planks and sticks but no table, the harness model is explicitly shown a prerequisite-aware plan. Naive must work out the prerequisites from its state and prior actions.

**Suggested fix.** Describe the result as a full-system comparison with shared base inputs and an intentionally different controller. Run recipe-only, no-memory and no-verifier variants under equal deadline and request budgets before claiming which piece caused the gain.

### 9. Request failures skew measured latency, failure categories and model usage

[src/llm/ollama.js:19](../src/llm/ollama.js#L19) · [src/llm/ollama.js:38](../src/llm/ollama.js#L38) · [src/agents/naive.js:35](../src/agents/naive.js#L35) · [src/agents/harness.js:91](../src/agents/harness.js#L91) · [eval/summarize.js:38](../eval/summarize.js#L38)

Naive records a thrown request as zero milliseconds and skips the shared classifier on invalid output. A fast rejection in harness is charged 30 seconds, then the fallback action goes through the classifier. Repeated immediate refusals can also make Naive retry without backoff and grow its event log. Harness can make multiple requests before logging a single decision, including requests on turns ultimately labeled `curriculum`. The report's decision mix describes the origin of final moves. The summary field `llm_calls` counts LLM-sourced moves.

**Scenario.** Return a refused connection after warm-up or send malformed reply content to both controllers. One mode can show no latency stall while the other is assigned a long stall. A Node mock verified that the timed-out client rejects with `AbortError`.

**Suggested fix.** Log each request's elapsed time and outcome in both modes. Track invalid turns and fallbacks explicitly. Back off or surface an unavailable-model state after repeated transport errors. Report model requests and final move sources as separate quantities.

### 10. The failure taxonomy can overcount loops and miss ineffective actions

[src/classifier.js:42](../src/classifier.js#L42) · [src/classifier.js:54](../src/classifier.js#L54) · [src/agents/shared.js:55](../src/agents/shared.js#L55) · [src/agents/harness.js:124](../src/agents/harness.js#L124) · [src/harness/verifier.js:53](../src/harness/verifier.js#L53)

The classifier keeps three action keys but checks effect only on the newest action. Any inventory delta or a block of net movement can hide an unproductive action, including motion from the extra notebook walk. Statuses such as `unreachable`, `no_space` and `deadline` are outside the perception allowlist. A step can carry multiple flags, and no-progress fires only at multiples of ten executed steps. Post-verification can mark a failed skill as having no effect even when inventory improved.

**Scenario.** Collect successfully twice, then repeat the same request with no pickup. A Node mock emitted `memory_loop` on the third attempt. A separate mock gave the verifier gained cobblestone with an error return and got `no_effect`. An unrelated pickup can also make a targeted craft look productive to the classifier.

**Suggested fix.** Store outcomes with the repeated actions, verify intended changes, observe the pre-navigation and action phases separately, and publish a count of unique flagged steps alongside event counts. Include invalid turns in the definition of elapsed steps. Treat failed calls with observed effects as partial outcomes.

### 11. A handled flag or a stuck event is not proof of recovery

[src/agents/naive.js:53](../src/agents/naive.js#L53) · [src/agents/harness.js:131](../src/agents/harness.js#L131) · [src/agents/harness.js:151](../src/agents/harness.js#L151) · [src/harness/stuck.js:31](../src/harness/stuck.js#L31) · [eval/summarize.js:34](../eval/summarize.js#L34)

The harness passes `handled: true` before it runs the postcheck or chooses a recovery. Naive always passes false. A stuck event records the selected rung and can appear on the final step before it runs. The first rung only actually bans a move for the repeated-action signal. Precheck counts are rejected proposals and can include several proposals during one turn.

**Scenario.** Hit a stuck signal on the last step before timeout. The report counts a stuck event even though the queued recovery never runs. Some harness failures will say handled when there was no useful response.

**Suggested fix.** Record detection, recovery started and recovery outcome separately, and define handled from the outcome. Describe historical stuck events as detections or scheduled recoveries. Label blocks as proposals vetoed.

### 12. Some precheck blocks may reject feasible actions

[src/agents/harness.js:65](../src/agents/harness.js#L65) · [src/agents/harness.js:136](../src/agents/harness.js#L136) · [src/bot/state.js:19](../src/bot/state.js#L19) · [src/bot/skills.js:99](../src/bot/skills.js#L99) · [src/harness/verifier.js:15](../src/harness/verifier.js#L15)

The precheck uses a 16-block table scan or the cached player position after any effective placement. The craft skill can find and approach a table within 32 blocks. The cache can also treat a dirt placement as evidence of a nearby table. Postcheck accepts any increase of the target item for collection or crafting, even below the requested count.

**Scenario.** Propose a wood pickaxe with ingredients and an accessible table 20 blocks away that has not been cached. Precheck can veto a craft the shared skill could attempt. Conversely, place an unrelated block and then propose a table-only recipe with no table in reach.

**Suggested fix.** Use the same recipe and reachability checks for validation and execution. Cache the actual table block and position, verify the requested quantity or placement, and avoid inferring time saved from veto counts.

### 13. Tracker totals can disagree with event-derived completions

[src/run.js:25](../src/run.js#L25) · [src/run.js:49](../src/run.js#L49) · [src/classifier.js:24](../src/classifier.js#L24) · [src/agents/shared.js:71](../src/agents/shared.js#L71) · [eval/summarize.js:29](../eval/summarize.js#L29) · [eval/summarize.js:84](../eval/summarize.js#L84)

The initial inventory seeds the tracker without emitting its milestones. The loop stops based on tracker possession at any sampled turn, while the report measures completion from six logged events. Events are timestamped after action and settle. The validator currently accepts a completed end event with six reported milestones and zero milestone events, so this disagreement can survive validation. On an ordinary empty-inventory reset, both modes use the same clock and metric. Completion measures possession, so gifts or another player's drops can also advance it.

**Scenario.** Rejoin a reused world with a stone pickaxe or another core item already in inventory. A Node mock seeded all six items, and the tracker reported complete while event-derived core progress was zero. A reused open server also permits a player to hand over items during the run.

**Suggested fix.** Require a clean initial inventory for scored trials, or log initial milestones at time zero and mark the run ineligible for fresh-start comparisons. Validate terminal totals against milestone events and define how received items are scored. Use an isolated server during trials.

### 14. Memory provenance and same-seed reproducibility are weaker than they look

[src/agents/harness.js:45](../src/agents/harness.js#L45) · [src/agents/harness.js:142](../src/agents/harness.js#L142) · [src/harness/memory.js:13](../src/harness/memory.js#L13) · [src/harness/memory.js:26](../src/harness/memory.js#L26) · [src/run.js:25](../src/run.js#L25) · [eval/run-matrix.js:45](../eval/run-matrix.js#L45) · [src/bot/skills.js:166](../src/bot/skills.js#L166)

A run that reaches harness initialization with index 1 really resets the notebook. Its later attempts use a shared default directory, so an attempt after a failed startup, a manual run at index 2, or an interleaved evaluation can load unrelated memory. In-place rewrites can leave a torn file, which loads as an empty notebook without surfacing the loss. The current producer logs no evaluation or previous notebook IDs. Stored skills have no replay consumer in the reviewed controller. Terrain seed also does not seed the model or escape turns. The matrix always runs Naive first, so machine conditions during a batch can correlate with mode.

**Scenario.** Let attempt 1 fail before entering the harness, then start attempt 2 with a notebook left by a different seed. The bot can walk to stale resource coordinates. Two fresh runs can diverge on the same seed as early as a randomized escape turn.

**Suggested fix.** Allocate an isolated notebook per evaluation, reset it before starting any child, write it atomically, validate its metadata, and log which notebook loaded. Measure reuse separately from storage. Repeat both modes across several pre-registered seeds, balance mode order while preserving the harness attempt sequence, and record model and controller randomness where available.

### 15. A clean Mac checkout lacks a complete live rehearsal procedure

[README.md:13](../README.md#L13) · [README.md:28](../README.md#L28) · [README.md:50](../README.md#L50) · [package.json:7](../package.json#L7) · [package-lock.json:1273](../package-lock.json#L1273) · [server/reset-world.sh:15](../server/reset-world.sh#L15) · [server/server.properties.template:12](../server/server.properties.template#L12) · [src/config.js:46](../src/config.js#L46) · [dashboard/server.js:182](../dashboard/server.js#L182)

The quick start generates fixtures but launches the dashboard against `runs/`. The README's screenshot description also disagrees with the baseline. A live setup still needs a matching Minecraft 1.20.4 server jar, an accepted EULA file, the pulled local model and running Ollama. The lockfile pins dependencies requiring Node 22 even though the root advertises Node 20. The viewer's native dependency adds a platform-specific install check. In a folder named `Lordstar Demo`, `src/config.js:5` uses the percent-encoded URL pathname, which misroutes the default environment, logs and notebook. The reset script always uses 25565 while the bot can point elsewhere, and `DASHBOARD_PORT` from the example environment is unused.

**Scenario.** On a fresh Mac, follow the quick start and see no live recordings. A strict Node 20 install can fail. A busy 4000 fails with a listener error. A custom `MC_PORT` or busy 25565 can send the bot to the wrong running server or prevent reset entirely.

**Suggested fix.** Use `fileURLToPath` for the repository path. Add separately tested fixture and real-run checklists, a supported Node version, and cached setup steps for an offline venue. Use one checked endpoint for reset and bot, verify the server instance and seed, and document the dashboard's `--port` escape hatch. Probe 25565, 3007 and 4000 before stage time.

## Still to verify with the game

- Server restart, kick, death and viewer-bind behavior with the actual pinned dependencies and a live client.
- Whether aborting an Ollama request stops generation promptly on this machine, and whether native viewer dependencies load on a clean target Mac.
- Late inventory packets and actual cancellation of crafting, mining and movement at timeout.
- Repeatable fresh spawn and inventory across reset, and how much same-seed variance remains. Collect multiple batches with an isolated notebook and compare against planner-only and memory-off runs.
- A full timed offline rehearsal with the projector, viewer and local model running together. The Node mocks cover control flow and counters. A game rehearsal is needed for latency and reliability.
