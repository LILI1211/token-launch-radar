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
- **Launch odds** = a logistic regression on four features — log10(TVL), no-token
  age in years, 7-day growth clamped to ±40%, and the protocol's category token
  share — fitted to which of the snapshot's 758 protocols record a token (416 do,
  55%). Features are standardised, coefficients carry an L2 penalty (λ = 1), and
  the fit is iteratively reweighted least squares. On the full snapshot the
  intercept is +0.23 and the standardised coefficients are log10(TVL) +0.26,
  age +0.68, growth −0.23, category token share +0.99: age still carries most of
  the signal, and the category's record is the second opinion. The share is
  shrunk toward the global token rate (prior weight 10), so a one-protocol
  category cannot set its own rate, and the share term's contribution to the
  logit is capped at ±0.9 units. The cap is what makes the feature usable at
  all: the raw share would let a category's base rate crush the biggest
  protocols — Risk Curators record a token only 13% of the time, so the $2.75B
  Steakhouse fell to 14% odds with the raw share. With the shrinkage and the
  cap it keeps 38% odds and stays #1 on the board at $55.2M implied.
- **Implied value** = if-it-launches × launch odds.
- **Rank ranges** — each row's # range is the 5th–95th percentile of its rank over 40
  bootstrap replicates (seeded): each replicate resamples the priced protocols,
  refits the size curve, and re-ranks the board with the odds held at the full fit.
  Each detail view also shows what would move that rank: how much its implied value
  moves if its TVL doubles, its odds rise 10 points, the category lift is removed,
  or it ages one more year.

## Validation (held out, printed on the cover)

Protocols are split by slug order — every 5th held out as the test set — and the
size curve and the launch odds are fitted on the training set only. For the sealed
snapshot (train 607, test 151):

- **Miss factor 2.51×** out-of-sample (median factor by which predicted market cap
  misses the real one); **3.46× mean over the five slug-offset splits** — the
  headline split is the luckier one, and both numbers are printed on the cover.
- **Brier score 0.195** for the launch odds, both outcomes on the whole test set;
  **AUC 0.75**; Brier on launchers only 0.164.
- **P25–P75 coverage 52%** (13 of 25 priced test protocols in range);
  **P05–P95 coverage 92%**.

The single Huber size curve was kept because it beat the alternatives held-out:
a quadratic log-log fit, per-category curves, Theil–Sen and trimmed OLS all missed
by more across five splits. The hand-set odds formula of v1 scored Brier 0.239 /
AUC 0.54 on the same split, and the three-feature logistic of v2 scored 0.217 /
0.67; the capped category-share model (v3, radar-logit-4) improves both to 0.195 /
0.75 — the mean over all five splits confirms it (Brier 0.204 vs 0.223, AUC 0.743
vs 0.684) — but the targets of miss ≤2.2× and Brier ≤0.17 were still not reached:
the snapshot's priced set is small (119 protocols) and noisy, and no honest
re-fit of it got there. The share's fitted coefficient is +0.99, so the ±0.9
logit cap is doing real work: without it the biggest protocols in low-rate
categories would be written off, and the board would stop ranking by value.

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
