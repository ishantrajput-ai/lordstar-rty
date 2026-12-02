# Bug review of `88eaff7` (2 Dec): what was fixed

The review (`eval/reviews/lordstar-main-bug-review-88eaff7.pdf`, 34 findings) was triaged for the demo: everything that
can change what the demo, the replay or the published numbers show was fixed first, each with a test.

| # | Finding | Status |
|---|---|---|
| 01 | Showcase could send both instructions to the harness | **fixed**: the sender is bound to its run, killed at run end, and each log must hold exactly one instruction |
| 02 | Synthetic comparison could carry the real-data flag | **fixed**: legacy `synthetic` follows the primary task; `synthetic_any_task` flags any fixture, and sets the label |
| 03 | Last fraction of a second could log thousands of phantom steps | **fixed**: the loop stops with < 1 s left |
| 04 | A repeat final evaluation could publish earlier runs | **fixed**: every invocation writes to its own `final-*-<timestamp>` folders |
| 05 | Replay header claimed both agents had the castle goal | **fixed**: the header names the shared starting task; each side shows its own current goal |
| 06 | A look-ahead model call could outlive the budget | **fixed**: bounded by the time left, and abandoned at the deadline |
| 09 | A cancelled placement could still spend the block | **fixed**: rechecked after equip and before each placement |
| 12 | House materials credited with no pillar logs | **fixed**: logs for pillars and planks for walls are counted separately (the builder's rule) |
| 15 | "stop building the castle" / "cancel the castle" could rebuild the castle | **fixed**: "stop building X" is a cancel; a cancel with nothing instead goes back to the task's goal |
| 16 | A short collection counted as fully effective | **fixed**: fewer than asked with an error is `partial` |
| 17 | Successful repeats labelled a memory loop | **fixed**: a loop needs three identical moves that all changed nothing |
| 21 | A naive run could pass as completed with no milestones | **fixed**: naive instructions must be `accepted: false` |
| 25 | Replay could pick the wrong task or show one run on both sides | **fixed**: a missing side stays empty and says so |
| 26 | A changed goal kept the old goal's scoreboard | **fixed**: block count reset on a goal change; the ladder dims unless the new goal is the task's own |
| 28 | The closing camera never stepped back | **fixed**: the camera may walk for 10 s after `run_end` |
| 33 | A misspelled variant wasted the baseline batch | **fixed**: rejected at parse time |
| 34 | The CLI accepted settings that make invalid logs | **fixed**: seed, time limit, run index and run id are validated |
| 07, 08, 10, 11, 13, 14, 18, 19, 20, 22, 23, 24, 27, 29, 30, 31, 32 | timing edge cases, planner merging, eval/report details, recorder and launcher recovery | **open**: none of them occurred in today's live runs; listed here so nobody mistakes them for fixed |
