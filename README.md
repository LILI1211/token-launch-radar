[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/LILI1211/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/LILI1211/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Token Launch Radar

Built for the make.fun bounty "Build the best token launch radar"
(https://make.fun/bounty/token-radar-01, $1,325, deadline 2026-12-14 18:00 CST).

A radar for pre-token protocols: it ranks them by an implied value, shows what a
reader should do to farm each one, and states — honestly, with held-out numbers —
how far its own model can be trusted.

## The model

Implied value follows only from the sealed snapshot's own figures. No protocol
name is special-cased; the same functions score every row.

- **Size curve** — a Huber robust fit of log10(market cap) on log10(TVL) over the
  priced protocols, exchange tokens excluded (they trade on exchange equity, not
  protocol value, and the board never ranks an exchange). The fitted slope is well
  under 1, so value grows sublinearly with TVL: a protocol ten times larger is
  worth roughly three times as much, not ten times. Each category adds the shrunk
  median of its priced protocols' fitted residuals (prior weight 2), clamped to
  ±0.3 log10 units — a factor of 2 either way — so one extreme protocol cannot
  lift a whole category.
- **If it launches** = 10 ^ (curve + category adjustment) at the protocol's TVL.
  P25–P75 shifts the curve by the fitted residuals' 25th/75th percentile.
- **Launch odds** = 0.35 + 0.50 × (0.45 × size + 0.30 × growth + 0.25 × age),
  where size is log10(TVL) scaled from $5M to $2.75B, growth is the 7-day TVL
  change clamped to ±40%, and age is days since first listing scaled to 3 years.
  The odds range is centred near the snapshot's own token share: 416 of its 758
  protocols record a token (55%).
- **Implied value** = if-it-launches × launch odds.

## Validation (held out, printed on the cover)

Priced protocols are split by slug order — every 5th held out as the test set —
and the size curve is fitted on the training set only. The cover reports the
out-of-sample miss factor, the Brier score of the launch odds, and the P25–P75
range coverage. Run the program to see the numbers for this snapshot.

## Farm plans

Each row carries a farm plan generated from the protocol's own category, chains,
TVL and age, with what each step costs and how long it takes, plus a verdict
(FARM / MARGINAL / SKIP) from the economics: expected gross = implied value ×
0.005% farmer share, minus gas for 11 transactions and the yield given up on
locked capital, over the hours the plan takes.

## Run it

Node 22, standard library only, deterministic — two runs write byte-identical
output:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json
```

`main.ts` reads the sealed snapshot, writes the ranked board to
`output/board.json`, the dashboard's data to `output/data.js`, copies
`dashboard/` and `screenshots/` to `output/`, and writes `output/dossier.json`.

## Layout

- `main.ts` — the entry's program
- `lib/model.ts` — the size-curve model, validation, farm plans
- `vendor/makefun-board.ts` — make.fun's dossier library, as shipped in the kit
- `dashboard/` — the static page (index.html, app.css, app.js); no network at render time
- `screenshots/` — the board, a protocol detail view, and the filtered Farm-now view

## License

MIT — see LICENSE.
