# Lordstar demo report

**Model** qwen3.5:9b · **World seed** 2024 · **Time limit** 300 s

n = 3 runs each

| Naive | Lordstar |
| --- | --- |
| Core six reached · 0/3 | Core six reached · 3/3 |
| Mean milestones · 3 / 6 core<br>0 / 4 stretch | Mean milestones · 6 / 6 core<br>0 / 4 stretch |
| Mean time to core six · — | Mean time to core six · 82.13 s |
| Failure events per run · 13.33 | Failure events per run · 0.67 |
| Unique flagged steps per run · 12 | Unique flagged steps per run · 0.67 |
| Bad proposals vetoed per run · 0 | Bad proposals vetoed per run · 2 |

Mean time to core six uses only runs that reached all six within the time limit.

## Naive failure modes per run

- perception error · 9
- memory loop · 0.33
- latency stall · 0
- no effect action · 1.67
- no progress · 2.33

## Additional metrics

| Naive | Lordstar |
| --- | --- |
| Mean decision latency · 1489.33 ms | Mean decision latency · 1795.16 ms |
| Bad proposals vetoed (total) · 0 | Bad proposals vetoed (total) · 6 |
| Stuck detections · 0 | Stuck detections · 0 |
| Source of the final move (LLM / reflex / curriculum) · 100% / 0% / 0% | Source of the final move (LLM / reflex / curriculum) · 91.89% / 0% / 8.11% |

## Ablation table

| Mode | Sample | Core six reached | Mean core milestones | Mean time to core six |
| --- | ---: | ---: | ---: | ---: |
| Naive | n = 3 | 0/3 | 3 / 6 core | — |
| Full Lordstar | n = 3 | 3/3 | 6 / 6 core | 82.13 s |
| no-planner | n = 3 | 0/3 | 3 / 6 core | — |
| plan-only | n = 3 | 0/3 | 3 / 6 core | — |
