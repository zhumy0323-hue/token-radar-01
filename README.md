# token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/zhumy0323-hue/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/zhumy0323-hue/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Radar: a fitted board of the pre-token protocols most likely to launch a token, scored from the sealed snapshot itself. The value model is a log-log regression on the 78 comparable tokenized protocols (market cap between 5% and 300% of TVL): implied value = TVL × fitted multiple × token odds, with P25–P75 / P10–P90 intervals from the fit's own residuals. A term is kept only when it lowers the error in both blind tests (leave-one-out and walk-forward) — log TVL is the only one that does, so group, age and growth are fitted, reported, and left out of the value. The board carries 196 rows (the 40-protocol watchlist, 140 early protocols below the $50M floor, 16 off-list above it), a six-step farm plan with costs and times per row, and a dashboard that recomputes every implied value in the page so the table can be checked against the board. Walk-forward error ×2.69 (median split) against ×3.45 for the flat 0.25× baseline.

## Run it

```sh
node main.ts
```

The grader mounts the sealed snapshot at `/input/snapshot.json` and reads the board from `/output`. Locally: `mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>`. Node 22, standard library only, no network; two runs on the same snapshot are byte-identical.

---

<sub>Entered on [make.fun](https://make.fun/?ref=c2p81y04&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
