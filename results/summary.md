# Lordstar summary

| Metric | Naive | Harness |
| --- | ---: | ---: |
| Runs | 3 | 3 |
| Runs reaching all six core milestones in budget | 0 | 3 |
| Milestones per run | 3 | 6 |
| Core milestones per run | 3 | 6 |
| Time to core six (mean ms, completed only) | — | 82129.67 |
| perception error per run | 9 | 0 |
| memory loop per run | 0.33 | 0 |
| latency stall per run | 0 | 0 |
| no effect action per run | 1.67 | 0.67 |
| no progress per run | 2.33 | 0 |
| Failure events per run | 13.33 | 0.67 |
| Unique flagged steps per run | 12 | 0.67 |
| Handled failures per run | 0 | 0.67 |
| Mean decision latency (ms) | 1489.33 | 1795.16 |
| Bad proposals vetoed (total) | 0 | 6 |
| Stuck detections (total) | 0 | 0 |
| Source of the final move · llm (%) | 100 | 91.89 |
| Source of the final move · reflex (%) | 0 | 0 |
| Source of the final move · curriculum (%) | 0 | 8.11 |

handled = the harness detected it; this does not prove it recovered

## Learning curve

| Mode | Attempt | Milestones | Core milestones | Time to core six (ms) | Data |
| --- | ---: | ---: | ---: | ---: | --- |
| naive | 1 | 3 | 3 | — | Real |
| naive | 2 | 3 | 3 | — | Real |
| naive | 3 | 3 | 3 | — | Real |
| harness | 1 | 6 | 6 | 95204 | Real |
| harness (plan-only) | 1 | 5 | 5 | — | Real |
| harness (no-planner) | 1 | 3 | 3 | — | Real |
| harness | 2 | 6 | 6 | 59869 | Real |
| harness (plan-only) | 2 | 3 | 3 | — | Real |
| harness (no-planner) | 2 | 3 | 3 | — | Real |
| harness | 3 | 6 | 6 | 91316 | Real |
| harness (plan-only) | 3 | 1 | 1 | — | Real |
| harness (no-planner) | 3 | 3 | 3 | — | Real |

## Harness variants

| Variant | Runs | Core six in budget | Late (excluded) | Mean core milestones | Mean time to core (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| full | 3 | 3/3 | 0 | 6 | 82129.67 |
| no-planner | 3 | 0/3 | 0 | 3 | — |
| plan-only | 3 | 0/3 | 0 | 3 | — |
